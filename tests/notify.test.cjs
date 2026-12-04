'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { notificationText } = require('../src/main/notify');

test('notification text is cleaned, collapsed and bounded', () => {
  assert.deepEqual(notificationText('Work · Build', 'npm test\nfinished\x1b[31m'), { title: 'Work · Build', body: 'npm test finished [31m' });
  assert.equal(notificationText('x'.repeat(200), '').title.length, 80);
  assert.equal(notificationText('t', 'y'.repeat(500)).body.length, 240);
  assert.equal(notificationText('  ', 'body').title, 'JovTerm');
  assert.equal(notificationText(1, 'body'), null);
  assert.equal(notificationText('title', {}), null);
});
