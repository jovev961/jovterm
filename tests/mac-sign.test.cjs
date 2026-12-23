'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { chooseIdentity, certificate } = require('../scripts/mac-sign.cjs');

test('Mac builds use the JovTerm certificate, and a release never falls back to ad-hoc', () => {
  const listing = '  1) ' + certificate + ' "JovTerm Signing" (CSSMERR_TP_NOT_TRUSTED)\n     1 identities found';
  const other = '  1) ' + 'A'.repeat(40) + ' "JovTerm Signing"\n     1 identities found';
  assert.equal(chooseIdentity(listing, true), certificate);
  assert.equal(chooseIdentity(other, false), '-');
  assert.throws(() => chooseIdentity(other, true), /not in this Mac/);
});
