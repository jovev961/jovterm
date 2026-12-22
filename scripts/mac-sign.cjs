'use strict';
// electron-builder's mac.sign hook. Signs every macOS build with the same self-signed certificate, so macOS
// keeps the Screen Recording and Accessibility permissions across updates: they are tied to the bundle id and
// this certificate instead of the hash of one build. electron-builder itself accepts only trusted identities,
// so the certificate is chosen here by its fingerprint. The private key lives in the owner's login keychain;
// see "Signing" in docs/plans/MACOS-PLAN.md. Without it a build is ad-hoc signed, unless
// JOVTERM_REQUIRE_SIGNING is set, as it is for releases.
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

const certificate = '35E23330785D0DDA074E1A6E22A0BCD335A67AA0';
const run = promisify(execFile);

function chooseIdentity(listing, required) {
  if (listing.toUpperCase().includes(certificate)) return certificate;
  if (required) throw new Error('The JovTerm signing certificate (' + certificate + ') is not in this Mac\'s keychain. A release signed another way would lose its macOS permissions.');
  return '-';
}

module.exports = async function sign(options) {
  const { stdout } = await run('/usr/bin/security', ['find-identity', '-p', 'codesigning']);
  const identity = chooseIdentity(stdout, Boolean(process.env.JOVTERM_REQUIRE_SIGNING));
  if (identity === '-') console.warn('  • JovTerm signing certificate not found: ad-hoc signed; macOS permissions will not survive an update');
  const { signAsync } = require('@electron/osx-sign');
  await signAsync({ ...options, identity, identityValidation: false });
};
module.exports.chooseIdentity = chooseIdentity;
module.exports.certificate = certificate;
