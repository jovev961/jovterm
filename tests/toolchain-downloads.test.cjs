'use strict';
// Downloading a missing Java or Node, with a scripted network and the system's own tar: what is chosen, what is
// refused, and that a refused, damaged or cancelled download leaves nothing behind.
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { gzipSync } = require('node:zlib');
const { createDownloads, downloadTarget, findBuild, unsafeEntry, tarProgram } = require('../src/main/toolchain-downloads');
const { createToolchains } = require('../src/main/toolchains');

const windows = process.platform === 'win32';
const exe = windows ? '.exe' : '';

// A tar archive from entries: { name, text }, { name, link }, { name, hard }.
function tarball(entries) {
  const blocks = [];
  for (const { name, text = '', link, hard } of entries) {
    const header = Buffer.alloc(512);
    const data = Buffer.from(text);
    header.write(name, 0);
    header.write('0000755\0', 100);
    header.write('0000000\0', 108);
    header.write('0000000\0', 116);
    header.write((link || hard ? 0 : data.length).toString(8).padStart(11, '0') + '\0', 124);
    header.write('00000000000\0', 136);
    header.write('        ', 148);
    header.write(link ? '2' : hard ? '1' : '0', 156);
    header.write(link || hard || '', 157);
    header.write('ustar\0' + '00', 257);
    header.write(header.reduce((sum, byte) => sum + byte, 0).toString(8).padStart(6, '0') + '\0 ', 148);
    blocks.push(header);
    if (!link && !hard) blocks.push(data, Buffer.alloc((512 - data.length % 512) % 512));
  }
  return gzipSync(Buffer.concat([...blocks, Buffer.alloc(1024)]));
}

const target = downloadTarget('linux', 'x64', false);
const nodeFiles = (version, more = []) => [
  { name: `node-v${version}/${windows ? '' : 'bin/'}node${exe}`, text: 'program' },
  { name: `node-v${version}/include/node/node_version.h`, text: version.split('.').map((part, index) => `#define NODE_${['MAJOR', 'MINOR', 'PATCH'][index]}_VERSION ${part}`).join('\n') },
  ...more,
];
const javaFiles = (version, folder = 'jdk-' + version) => [
  { name: folder + '/bin/java' + exe, text: 'program' }, { name: folder + '/bin/javac' + exe, text: 'program' },
  { name: folder + '/release', text: `IMPLEMENTOR="Eclipse Adoptium"\nJAVA_VERSION="${version}"\n` },
];

// The two sites. `change(url, answer)` may alter an answer.
function network({ node = nodeFiles('20.11.1'), java = javaFiles('17.0.9'), change = (url, answer) => answer } = {}) {
  const asked = [];
  const archives = { node: tarball(node), java: tarball(java) };
  const sum = data => crypto.createHash('sha256').update(data).digest('hex');
  const index = [['v27.0.0-alpha.0.5.0', false], ['v25.1.0', false], ['v22.12.0', 'Jod'], ['v22.9.0', false], ['v20.11.1', 'Iron'], ['v20.2.0', false], ['v0.10.1', false]]
    .map(([version, lts]) => ({ version, lts, files: version === 'v0.10.1' ? ['src'] : ['src', 'linux-x64'] }));
  const open = async (url, { method, signal }) => {
    signal.throwIfAborted();
    asked.push(method + ' ' + url);
    const { hostname, pathname } = new URL(url);
    const send = data => ({ status: 200, length: data.length, body: (async function* () { for (let at = 0; at < data.length; at += 200) { await null; yield data.subarray(at, at + 200); } })() });
    let answer = { status: 404 };
    if (hostname === 'api.adoptium.net') {
      const feature = pathname.split('/')[4];
      answer = send(Buffer.from(JSON.stringify(feature === '17' ? [{ version: { openjdk_version: '17.0.9+11' }, binary: { package: { link: 'https://github.com/adoptium/x/jdk.tar.gz', size: archives.java.length, checksum: sum(archives.java) } } }] : [])));
    } else if (hostname === 'github.com') answer = { status: 302, location: 'https://release-assets.githubusercontent.com/jdk?token=1' };
    else if (hostname === 'release-assets.githubusercontent.com') answer = send(archives.java);
    else if (pathname === '/dist/index.json') answer = send(Buffer.from(JSON.stringify(index)));
    else if (pathname.endsWith('/SHASUMS256.txt')) answer = send(Buffer.from('0'.repeat(64) + '  node-v20.11.1.tar.gz\n' + sum(archives.node) + '  ' + pathname.split('/')[2].replace(/^/, 'node-') + '-linux-x64.tar.gz\n'));
    else if (/linux-x64\.tar\.gz$/.test(pathname)) answer = send(archives.node);
    return change(url, answer, archives) || answer;
  };
  return { open, asked };
}

async function setup(t, options = {}, more = {}) {
  const managed = path.join(await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-downloads-')), 'toolchains');
  t.after(() => fs.rm(path.dirname(managed), { recursive: true, force: true }));
  const net = network(options);
  const questions = [];
  const steps = [];
  const toolchains = createToolchains({ managed, environment: () => ({}) });
  const downloads = createDownloads({ managed, open: net.open, toolchains, target, confirm: async (...question) => { questions.push(question); return true; }, progress: step => steps.push(step), ...more });
  return { managed, downloads, toolchains, questions, steps, asked: net.asked, left: () => fs.readdir(managed).catch(() => []) };
}
const signal = new AbortController().signal;

test('the build fits what the project asks for, and never a preview', async () => {
  const { open } = network();
  const node = async text => (await findBuild(open, 'node', text, target, signal)).version;
  assert.equal(await node('20'), '20.11.1');
  assert.equal(await node('v20.2.0'), '20.2.0');
  assert.equal(await node('^22.1'), '22.12.0');
  assert.equal(await node('>=18'), '22.12.0', 'a long-term version when one fits');
  assert.equal(await node('>=24'), '25.1.0');
  assert.equal(await node('lts/*'), '22.12.0');
  assert.equal(await node('latest'), '25.1.0');
  const java = await findBuild(open, 'java', '17.0.2', target, signal);
  assert.equal(java.version, '17.0.9', 'the newest update of the release');
  for (const [tool, text, system] of [['node', '27', target], ['node', '0.10.1', target], ['java', '99', target], ['node', '20', downloadTarget('linux', 'x64', true)], ['node', '20', downloadTarget('freebsd', 'x64', false)], ['java', '17', downloadTarget('linux', 'riscv64', false)]]) {
    await assert.rejects(findBuild(open, tool, text, system, signal), /There is no (Java|Node) .* for this system/, tool + ' ' + text);
  }
  await assert.rejects(findBuild(open, 'node', '18 || 20', target, signal), /cannot tell/);
});

test('each system asks for its own archive', () => {
  assert.deepEqual(downloadTarget('win32', 'x64'), { java: { os: 'windows', arch: 'x64' }, node: { file: 'win-x64-zip', name: 'win-x64', type: '.zip' } });
  assert.deepEqual(downloadTarget('darwin', 'arm64'), { java: { os: 'mac', arch: 'aarch64' }, node: { file: 'osx-arm64-tar', name: 'darwin-arm64', type: '.tar.gz' } });
  assert.deepEqual(downloadTarget('linux', 'arm64', true), { java: { os: 'alpine-linux', arch: 'aarch64' }, node: { file: 'linux-arm64-musl', name: 'linux-arm64-musl', type: '.tar.gz' } });
  assert.equal(tarProgram('win32', { SystemRoot: 'D:\\Win' }), 'D:\\Win\\System32\\tar.exe');
  assert.equal(tarProgram('linux'), 'tar');
});

test('Java and Node are downloaded, checked, found and removed again', async t => {
  const { managed, downloads, toolchains, questions, steps, left } = await setup(t);
  await fs.mkdir(path.join(managed, '.staging-old'), { recursive: true });
  assert.deepEqual(await downloads.download('node', '20'), { key: '20.11.1', version: '20.11.1' });
  assert.deepEqual(await downloads.download('java', '17'), { key: 'temurin-17.0.9', version: '17.0.9' });
  assert.deepEqual((await left()).sort(), ['java-17.0.9', 'node-20.11.1'], 'an old staging folder is gone too');
  assert.deepEqual(questions[1][0], 'toolchain-download');
  assert.equal(questions[1][1], 'Java 17.0.9');
  assert.equal(questions[1][2].folder, path.join(managed, 'java-17.0.9'));
  assert.ok(questions[1][2].size > 0 && /Temurin/.test(questions[1][2].source));
  assert.equal(steps.at(-1).stage, 'unpack');
  assert.ok(steps.some(step => step.stage === 'download' && step.received > 0 && step.received < step.total));
  const [java] = (await toolchains.list('java')).filter(item => item.managed);
  assert.equal(java.key, 'temurin-17.0.9');
  assert.equal(await downloads.remove('java', java.key), true);
  assert.deepEqual(await left(), ['node-20.11.1']);
  await assert.rejects(downloads.remove('java', java.key), /not downloaded by JovTerm/);
  await assert.rejects(downloads.remove('node', '../node-20.11.1'), /not downloaded by JovTerm/);
});

test('a Java bundle for macOS is reduced to its home folder', async t => {
  const { downloads, managed } = await setup(t, { java: [...javaFiles('17.0.9', 'jdk-17/Contents/Home'), { name: 'jdk-17/Contents/Info.plist', text: 'x' }] });
  await downloads.download('java', '17');
  assert.equal(await fs.readFile(path.join(managed, 'java-17.0.9', 'bin', 'java' + exe), 'utf8'), 'program');
});

test('nothing is asked for before the click, and a No leaves nothing', async t => {
  const { downloads, asked, left } = await setup(t, {}, { confirm: async () => false });
  assert.deepEqual(asked, []);
  assert.equal(await downloads.download('node', '20'), null);
  assert.equal(asked.some(line => /^GET .*tar\.gz$/.test(line)), false, 'the archive itself was not read');
  assert.deepEqual(await left(), []);
  for (const [tool, text] of [['maven', '3.9'], ['node', ''], ['node', 7], ['__proto__', '1']]) await assert.rejects(downloads.download(tool, text), /Choose Java or Node/);
});

test('a damaged, oversized, redirected or unsafe download is refused and leaves nothing', async t => {
  const archiveAt = (url, change) => (/linux-x64\.tar\.gz$/.test(url) ? change : undefined);
  const stream = data => ({ status: 200, length: data.length, body: (async function* () { yield data; })() });
  const cases = {
    'another file': [{ change: (url, answer, { node }) => archiveAt(url, stream(Buffer.alloc(node.length, 1))) }, /checksum does not match/],
    'cut short': [{ change: (url, answer, { node }) => archiveAt(url, { ...stream(node.subarray(0, 100)), length: node.length }) }, /checksum does not match/],
    'more than announced': [{ change: (url, answer, { node }) => archiveAt(url, { ...stream(Buffer.concat([node, node])), length: node.length }) }, /larger than announced/],
    'no size': [{ change: (url, answer) => archiveAt(url, { ...answer, length: NaN }) }, /no usable size/],
    'another host': [{ change: url => archiveAt(url, { status: 302, location: 'https://evil.example/node.tar.gz' }) }, /evil\.example/],
    'plain http': [{ change: url => archiveAt(url, { status: 302, location: 'http://nodejs.org/node.tar.gz' }) }, /does not use/],
    'a host with a port': [{ change: url => archiveAt(url, { status: 302, location: 'https://nodejs.org:8443/x' }) }, /does not use/],
    'endless redirects': [{ change: url => archiveAt(url, { status: 302, location: url }) }, /too many times/],
    'a server error': [{ change: url => (url.endsWith('index.json') ? { status: 503 } : undefined) }, /nodejs\.org answered 503/],
    'a file above the folder': [{ node: nodeFiles('20.11.1', [{ name: '../escaped.txt', text: 'x' }]) }, /point outside/],
    'an absolute file': [{ node: nodeFiles('20.11.1', [{ name: '/escaped.txt', text: 'x' }]) }, /point outside/],
    'another version': [{ node: nodeFiles('18.0.0') }, /is not Node 20\.11\.1/],
    'two folders': [{ node: nodeFiles('20.11.1', [{ name: 'other/file', text: 'x' }]) }, /does not look like/],
  };
  for (const [name, [options, message]] of Object.entries(cases)) {
    const { downloads, left, managed } = await setup(t, options);
    await assert.rejects(downloads.download('node', '20'), message, name);
    assert.deepEqual(await left(), [], name);
    assert.deepEqual((await fs.readdir(path.dirname(managed))).filter(item => item !== 'toolchains'), [], name);
  }
});

test('links may stay inside the version, not lead out of it', { skip: windows && 'making links needs a permission on Windows' }, async t => {
  const good = await setup(t, { node: nodeFiles('20.11.1', [{ name: 'node-v20.11.1/lib/npm-cli.js', text: 'x' }, { name: 'node-v20.11.1/bin/npm', link: '../lib/npm-cli.js' }]) });
  assert.ok(await good.downloads.download('node', '20'));
  for (const link of ['../../../outside', '/etc/passwd']) {
    const bad = await setup(t, { node: nodeFiles('20.11.1', [{ name: 'node-v20.11.1/bin/npm', link }]) });
    await assert.rejects(bad.downloads.download('node', '20'), /point outside/, link);
    assert.deepEqual(await bad.left(), []);
  }
});

test('Cancel stops a download, and only one runs at a time', async t => {
  let release;
  const { downloads, left, steps } = await setup(t, {
    change: (url, answer, { node }) => (/linux-x64\.tar\.gz$/.test(url) ? { ...answer, body: (async function* () { yield node.subarray(0, 100); await new Promise(resolve => { release = resolve; }); yield node.subarray(100); })() } : undefined),
  });
  const running = downloads.download('node', '20');
  while (!release) await new Promise(resolve => setTimeout(resolve, 5));
  await assert.rejects(downloads.download('java', '17'), /Another version is downloading/);
  downloads.cancel();
  release();
  assert.equal(await running, null);
  assert.deepEqual(await left(), []);
  assert.ok(steps.length);
  assert.ok(await downloads.download('java', '17'), 'the next one may start');
});

test('a version in use stays', async t => {
  const used = new Set();
  const { downloads, managed, left } = await setup(t, {}, { inUse: home => used.has(home) });
  await downloads.download('node', '20');
  used.add(path.join(managed, 'node-20.11.1'));
  await assert.rejects(downloads.remove('node', '20.11.1'), /A running terminal uses Node 20\.11\.1/);
  assert.deepEqual(await left(), ['node-20.11.1']);
});

test('archive names that leave their folder are recognized on every system', () => {
  for (const name of ['../x', 'a/../../x', '/etc/passwd', 'C:\\x', 'c:x', '\\\\server\\x', 'a\\..\\x', '', 'a\x1b[2J']) assert.equal(unsafeEntry(name), true, name);
  for (const name of ['node-v20/bin/node', 'jdk-17.0.9+11/', 'a/..b/c', './node/x']) assert.equal(unsafeEntry(name), false, name);
});
