'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const registerSerial = require('../src/main/serial');
const { settingsFor } = registerSerial;

const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');

function fakeChild() {
  const child = new EventEmitter();
  child.stdout = Object.assign(new EventEmitter(), { setEncoding() {} });
  child.stderr = Object.assign(new EventEmitter(), { setEncoding() {} });
  child.written = [];
  child.ended = false;
  child.stdin = Object.assign(new EventEmitter(), {
    write: line => child.written.push(line),
    end: () => { child.ended = true; },
  });
  child.exitCode = null;
  child.kill = () => { child.killed = true; child.exit(null); };
  child.exit = code => {
    if (child.exitCode !== null) return;
    child.exitCode = code ?? 1;
    child.emit('exit', code);
  };
  child.line = text => child.stdout.emit('data', text + '\r\n');
  return child;
}

function service({ list = '', timeout } = {}) {
  const handlers = new Map();
  const sent = [];
  const children = [];
  const helper = { users: 0, acquire() { this.users++; }, release() { this.users--; }, request: async () => list };
  const serial = registerSerial({
    handle: (channel, action) => handlers.set(channel, action),
    send: (...args) => sent.push(args),
    helper,
    timeout,
    spawn: (_file, _args, options) => {
      const child = fakeChild();
      child.env = options.env;
      children.push(child);
      return child;
    },
  });
  return { serial, sent, children, helper, call: async (channel, ...args) => handlers.get(channel)(...args) };
}

test('settingsFor validates ports, rates and framing', () => {
  assert.equal(settingsFor({ port: 'com3', baud: 115200 }), 'COM3,115200,8,None,One,None,1');
  assert.equal(settingsFor({ port: 'COM12', baud: 9600, dataBits: 7, parity: 'Even', stopBits: 2, flow: 'RequestToSend', dtr: false }),
    'COM12,9600,7,Even,Two,RequestToSend,0');
  assert.equal(settingsFor({ port: 'COM1', baud: 300, parity: 'Bogus', stopBits: 3, flow: 'x' }), 'COM1,300,8,None,One,None,1');
  assert.throws(() => settingsFor({ port: '/dev/ttyUSB0', baud: 9600 }), /COM port/);
  assert.throws(() => settingsFor({ port: 'COM1;calc', baud: 9600 }), /COM port/);
  assert.throws(() => settingsFor({ port: 'COM1', baud: 10 }), /baud/);
  assert.throws(() => settingsFor({ port: 'COM1', baud: 9600.5 }), /baud/);
  assert.throws(() => settingsFor({ port: 'COM1', baud: 9600, dataBits: 9 }), /data bits/);
});

test('serial:list parses helper records, keeps COM ports and sorts them by number', async () => {
  const { call, helper } = service({ list: 'COM10\tUSB Serial (COM10)\x1eCOM3\tArduino Uno (COM3)\x1eLPT1\tPrinter\x1eCOM4\t' });
  assert.deepEqual(await call('serial:list'), [
    { port: 'COM3', name: 'Arduino Uno (COM3)' }, { port: 'COM4', name: 'COM4' }, { port: 'COM10', name: 'USB Serial (COM10)' },
  ]);
  assert.equal(helper.users, 0);
});

test('open resolves on OPEN, batches data and reports the end', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { call, children, sent, serial } = service();
  const opened = call('serial:open', id(1), { port: 'COM3', baud: 9600 });
  const child = children[0];
  assert.equal(child.env.JOVTERM_SERIAL, 'COM3,9600,8,None,One,None,1');
  child.line('OPEN');
  assert.equal(await opened, 'COM3');
  child.line('D' + Buffer.from('hel').toString('base64'));
  child.line('D' + Buffer.from('lo').toString('base64'));
  assert.equal(sent.length, 0);
  t.mock.timers.tick(16);
  assert.deepEqual(sent, [['serial:data', id(1), Buffer.from('hello').toString('base64')]]);
  await call('serial:write', id(1), Buffer.from('AT\r').toString('base64'));
  assert.deepEqual(child.written, [Buffer.from('AT\r').toString('base64') + '\n']);
  assert.equal(serial.stats().connections, 1);
  child.line('EThe port is closed.');
  child.exit(4);
  assert.deepEqual(sent.at(-1), ['serial:closed', id(1), 'The port is closed.']);
  assert.equal(serial.stats().connections, 0);
});

test('rejects bad writes, duplicate ports and a ninth connection', async () => {
  const { call, children } = service();
  const first = call('serial:open', id(1), { port: 'COM3', baud: 9600 });
  children[0].line('OPEN');
  await first;
  await call('serial:write', id(1), 'not base64!');
  await call('serial:write', 'nope', 'QQ==');
  assert.deepEqual(children[0].written, []);
  await assert.rejects(call('serial:open', id(2), { port: 'com3', baud: 9600 }), /already open/);
  for (let n = 2; n <= 8; n++) {
    const pending = call('serial:open', id(n), { port: 'COM' + (n + 10), baud: 9600 });
    children.at(-1).line('OPEN');
    await pending;
  }
  await assert.rejects(call('serial:open', id(9), { port: 'COM40', baud: 9600 }), /Close another/);
});

test('an open failure carries the bridge message and frees the port', async () => {
  const { call, children, serial } = service();
  const opened = call('serial:open', id(1), { port: 'COM5', baud: 9600 });
  children[0].line('EException calling "Open" with "0" argument(s): "Access to the port \'COM5\' is denied."');
  children[0].exit(3);
  await assert.rejects(opened, /Could not open COM5\. Access to the port 'COM5' is denied\./);
  assert.equal(serial.stats().connections, 0);
});

test('PowerShell CLIXML on stderr is not shown as the reason', async () => {
  const { call, children } = service();
  const opened = call('serial:open', id(1), { port: 'COM7', baud: 9600 });
  children[0].stderr.emit('data', '#< CLIXML\r\n<Objs Version="1.1.0.1"><Obj S="progress"></Obj></Objs>');
  children[0].exit(3);
  await assert.rejects(opened, /^Error: Could not open COM7\.$/);
});

test('a bridge that never answers is stopped after the timeout', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { call, children, serial } = service({ timeout: 1000 });
  const opened = call('serial:open', id(1), { port: 'COM6', baud: 9600 });
  t.mock.timers.tick(1000);
  assert.equal(children[0].killed, true);
  await assert.rejects(opened, /COM6 did not respond/);
  assert.equal(serial.stats().connections, 0);
});

test('close and stopAll end stdin without a closed event', async () => {
  const { call, children, sent, serial } = service();
  const opened = call('serial:open', id(1), { port: 'COM3', baud: 9600 });
  children[0].line('OPEN');
  await opened;
  const second = call('serial:open', id(2), { port: 'COM4', baud: 9600 });
  children[1].line('OPEN');
  await second;
  await call('serial:close', id(1));
  assert.equal(children[0].ended, true);
  children[0].exit(0);
  serial.stopAll();
  assert.equal(children[1].ended, true);
  children[1].exit(0);
  assert.equal(sent.filter(([channel]) => channel === 'serial:closed').length, 0);
  assert.equal(serial.stats().connections, 0);
});
