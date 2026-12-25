// A scripted container for the harnesses: answers the constant helper of src/main/container-files.js from a tree in
// memory. A string or Buffer is a file, an object a folder, and { link } a link.
const { helper } = require('../src/main/container-files');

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

// The reply to `docker exec <container> sh -c <helper> jovterm <op> …`, as a Buffer; undefined for another command.
function containerReply(tree, args) {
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
  usr: { bin: { env: 'x', node: 'x' } }, var: {},
});

module.exports = { containerReply, sampleTree };
