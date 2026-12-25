// A scripted container for the harnesses: answers the constant helpers of src/main/container-files.js and
// src/main/container-edit.js from a tree in memory. A string or Buffer is a file, an object a folder, and { link } a link.
const { helper } = require('../src/main/container-files');
const { editHelper } = require('../src/main/container-edit');

const time = 1796800000;
// Strings have a `link` method of their own.
const linkOf = node => (typeof node === 'object' && typeof node?.link === 'string' ? node.link : undefined);

function lookup(tree, target, hops = 0) {
  let node = tree;
  let at = '';
  for (const part of target.split('/').filter(Boolean)) {
    if (!node || typeof node !== 'object' || Buffer.isBuffer(node)) return undefined;
    node = node[part];
    at += '/' + part;
    const link = linkOf(node);
    if (link && hops < 8) node = lookup(tree, link.startsWith('/') ? link : at.replace(/[^/]*$/, '') + link, hops + 1);
  }
  return node;
}

const isFile = node => typeof node === 'string' || Buffer.isBuffer(node);

// Changes the tree as the edit helper changes a container.
function editReply(tree, [op, target, ...rest], input) {
  const at = target.lastIndexOf('/');
  const folder = lookup(tree, target.slice(0, at) || '/');
  const name = target.slice(at + 1);
  if (folder === undefined) return 'missing';
  if (op === 'create') {
    if (name in folder) return 'exists';
    folder[name] = rest[0] === 'folder' ? {} : '';
    return 'done';
  }
  if (!(name in folder)) return 'missing';
  if (op === 'write') {
    const [revision, bytes] = rest;
    if (Buffer.byteLength(folder[name]) + ':' + time + ':81a4' !== revision) return 'changed';
    if (input.length !== Number(bytes)) return 'short';
    folder[name] = Buffer.from(input);
    return 'saved ' + bytes + ' ' + time + ' 81a4 ' + (target.startsWith('/data/') ? 'volume' : 'layer');
  }
  if (op === 'rename') {
    if (rest[0] in folder) return 'exists';
    folder[rest[0]] = folder[name];
  }
  delete folder[name];
  return 'done';
}

// The reply to `docker exec [-i] <container> sh -c <helper> jovterm <op> …`, as a Buffer; undefined for another
// command. `input` is what the command gets on standard input.
function containerReply(tree, args, input) {
  if (args[1] === '-i') args = ['exec', ...args.slice(2)];
  if (args[0] === 'exec' && args[4] === editHelper) return Buffer.from(editReply(tree, args.slice(6), input) + '\n');
  if (args[0] !== 'exec' || args[2] !== 'sh' || args[4] !== helper) return undefined;
  const [op, target, ...rest] = args.slice(6);
  const directory = target || '/srv/app';
  const node = lookup(tree, directory);
  if (node === undefined) return Buffer.from('missing\n');
  if (op === 'inspect') return Buffer.from(isFile(node) ? 'file\n' : 'folder\n');
  if (op === 'read') {
    if (!isFile(node)) return Buffer.from('special\n');
    const data = Buffer.from(node);
    const [whole, front, back] = rest.map(Number);
    const body = data.length <= whole ? data : Buffer.concat([data.subarray(0, front), back ? data.subarray(-back) : Buffer.alloc(0)]);
    return Buffer.concat([Buffer.from('file ' + data.length + ' ' + time + ' 81a4\n'), body]);
  }
  if (isFile(node)) return Buffer.from('notdir\n');
  return Buffer.from(['dir ' + directory, 'parent ' + (directory === '/' ? '' : '41ed ' + time), '41ed 4096 ' + time + ' .',
    ...Object.entries(node).map(([name, item]) => (linkOf(item) ? 'a1ff ' + linkOf(item).length : isFile(item) ? '81a4 ' + Buffer.byteLength(item) : '41ed 4096') + ' ' + time + ' ./' + name)].join('\n') + '\n');
}

const sampleTree = () => ({
  bin: { link: 'usr/bin' }, etc: { hosts: '127.0.0.1\tlocalhost\n172.18.0.3\tweb\n', nginx: { 'nginx.conf': 'worker_processes auto;\nevents { worker_connections 1024; }\nhttp {\n  include /etc/nginx/conf.d/*.conf;\n}\n' } },
  srv: { app: {
    '.env.example': 'PORT=8080\n', 'package.json': '{\n  "name": "shop",\n  "scripts": { "start": "node server.js" }\n}\n', 'server.js': "const http = require('node:http');\n\nhttp.createServer((request, response) => response.end('ok')).listen(8080);\n",
    'README.md': '# Shop\n', 'logo.png': Buffer.from('89504e470d0a1a0a', 'hex'), public: { 'index.html': '<!doctype html>\n<title>Shop</title>\n' }, logs: { 'app.log': 'listening on 8080\n' }, current: { link: '/srv/app/public' },
  } },
  usr: { bin: { env: 'x', node: 'x' } }, var: {}, data: { 'settings.json': '{}\n' },
});

// The tar stream of `docker cp <container>:<path> -`; undefined for another command or a path that is not there.
function containerArchive(tree, args) {
  if (args[0] !== 'cp' || args[2] !== '-') return undefined;
  const target = args[1].slice(args[1].indexOf(':') + 1);
  const parts = [];
  const add = (name, type, data = Buffer.alloc(0), link = '') => {
    const block = Buffer.alloc(512);
    block.write(name, 0, 100);
    block.write('0000644\0', 100);
    block.write(data.length.toString(8).padStart(11, '0') + '\0', 124);
    block.write('        ' + type + link, 148);
    block.write('ustar\x0000', 257, 'latin1');
    block.write(block.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, '0') + '\0 ', 148);
    parts.push(block, data, Buffer.alloc((512 - data.length % 512) % 512));
  };
  const walk = (name, node) => {
    if (linkOf(node)) add(name, '2', undefined, linkOf(node));
    else if (isFile(node)) add(name, '0', Buffer.from(node));
    else {
      add(name + '/', '5');
      for (const [child, value] of Object.entries(node)) walk(name + '/' + child, value);
    }
  };
  const node = lookup(tree, target);
  if (node === undefined) return undefined;
  walk(target.split('/').at(-1), node);
  return Buffer.concat([...parts, Buffer.alloc(1024)]);
}

module.exports = { containerArchive, containerReply, sampleTree };
