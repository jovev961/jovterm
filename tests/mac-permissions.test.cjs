'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const registerMacPermissions = require('../src/main/mac-permissions');

function setup(options = {}) {
  const channels = {};
  const calls = [];
  const granted = { screen: false, accessibility: false };
  registerMacPermissions({
    handle: (name, action) => { channels[name] = action; },
    confirm: async (...args) => { calls.push(['confirm', ...args]); return options.accept !== false; },
    systemPreferences: {
      getMediaAccessStatus: () => granted.screen ? 'granted' : 'denied',
      isTrustedAccessibilityClient: prompt => { if (prompt) calls.push(['ask', 'accessibility']); return granted.accessibility; },
    },
    desktopCapturer: { getSources: async () => { calls.push(['ask', 'screen']); throw new Error('denied'); } },
    openExternal: async url => { calls.push(['open', url]); },
    run: async args => { calls.push(['tccutil', ...args]); if (options.fail) throw new Error('failed'); },
    packaged: options.packaged !== false,
    platform: options.platform || 'darwin',
  });
  return { channels, calls, granted };
}

test('repair resets only JovTerm\'s own entry, asks again and opens System Settings', async () => {
  for (const [id, service, pane] of [['screen', 'ScreenCapture', 'Privacy_ScreenCapture'], ['accessibility', 'Accessibility', 'Privacy_Accessibility']]) {
    const { channels, calls } = setup();
    assert.deepEqual(await channels['permissions:repair'](id), { screen: false, accessibility: false, repairable: true });
    assert.deepEqual(calls.map(call => call[0]), ['confirm', 'tccutil', 'ask', 'open']);
    assert.deepEqual(calls[1], ['tccutil', 'reset', service, 'dev.jovterm.app']);
    assert.equal(calls[2][1], id);
    assert.ok(calls[3][1].endsWith('?' + pane));
  }
});

test('repair does nothing when declined, already allowed, run from source or given an unknown id', async () => {
  const declined = setup({ accept: false });
  await declined.channels['permissions:repair']('screen');
  assert.deepEqual(declined.calls.map(call => call[0]), ['confirm']);
  const allowed = setup();
  allowed.granted.screen = true;
  await allowed.channels['permissions:repair']('screen');
  assert.deepEqual(allowed.calls, []);
  const source = setup({ packaged: false });
  assert.equal((await source.channels['permissions:repair']('screen')).repairable, false);
  assert.deepEqual(source.calls, []);
  const unknown = setup();
  for (const id of ['camera', '__proto__', undefined, ['screen']]) {
    await unknown.channels['permissions:repair'](id);
    await unknown.channels['permissions:open'](id);
  }
  assert.deepEqual(unknown.calls, []);
});

test('a failed reset says how to do it by hand', async () => {
  const { channels, calls } = setup({ fail: true });
  await assert.rejects(channels['permissions:repair']('screen'), /minus button/);
  assert.equal(calls.some(call => call[0] === 'ask'), false);
});

test('other platforms have no permissions page data and open nothing', async () => {
  for (const platform of ['win32', 'linux']) {
    const { channels, calls } = setup({ platform });
    assert.equal(channels['permissions:status'](), null);
    assert.equal(await channels['permissions:repair']('screen'), null);
    await channels['permissions:open']('screen');
    assert.deepEqual(calls, []);
  }
});
