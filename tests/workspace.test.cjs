'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

// widgets.js is a classic renderer script, so it is evaluated with its few globals supplied.
const context = vm.createContext({ crypto: globalThis.crypto, AbortController, terminalContext: () => ({ kind: 'local' }) });
vm.runInContext(fs.readFileSync(path.join(__dirname, '..', 'src/renderer/core/widgets.js'), 'utf8'), context);
vm.runInContext(`registerWidget('terminal', { contexts: ['local'], validate: value => ({ profile: value?.profile || 'powershell' }) });`, context);
const normalize = entry => JSON.parse(JSON.stringify(context.normalizeWorkspace(entry)));
const leaf = (id, extra) => ({ id, type: 'terminal', version: 1, config: {}, context: { kind: 'local' }, ...extra });

test('legacy layouts migrate to widget records', () => {
  const [tab] = normalize({ layout: [{ title: 'Old', root: { orientation: 'vertical', ratio: 95, first: { profile: 'cmd' }, second: {} } }] });
  assert.equal(tab.root.ratio, 90);
  assert.deepEqual([tab.root.first.type, tab.root.first.config.profile], ['terminal', 'cmd']);
});

test('version 1 layouts keep ids, focus and unknown widgets', () => {
  const unknown = leaf('b', { type: 'future', config: { keep: 1 } });
  const [tab] = normalize({ version: 1, layout: [{ title: 'T', current: 'b', root: { orientation: 'horizontal', ratio: 40, first: leaf('a'), second: unknown } }] });
  assert.equal(tab.current, 'b');
  assert.deepEqual(tab.root.second, unknown);
});

test('invalid layouts are rejected before anything opens', () => {
  for (const entry of [null, {}, { layout: [] }, { version: 99, layout: [{ root: leaf('a') }] },
    { version: 1, layout: [{ root: { orientation: 'diagonal', ratio: 50, first: leaf('a'), second: leaf('b') } }] },
    { version: 1, layout: [{ root: { orientation: 'vertical', ratio: 50, first: leaf('a'), second: leaf('a') } }] }]) {
    assert.throws(() => normalize(entry));
  }
});

test('tab background media survives only as an app copy id or none', () => {
  const id = '0f8fad5b-d9cb-469f-a165-70867728950e.webm';
  const layout = [id, 'none', '../secret.png', 'C:/x.png', 7].map((media, index) => ({ root: leaf('m' + index), media }));
  assert.deepEqual(normalize({ version: 2, layout }).map(tab => tab.media), [id, 'none', undefined, undefined, undefined]);
  assert.equal(context.backgroundMediaId('none', false), undefined);
});
