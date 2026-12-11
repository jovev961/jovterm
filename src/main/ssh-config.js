'use strict';

// Reads the host aliases in the user's OpenSSH config for the SSH Hosts block's import. Only main reads the
// file; the renderer gets plain entries. Include and Match are not followed, and wildcard or negated
// patterns are skipped, since they name no single host. Profiles keep the alias as their host, so
// OpenSSH still applies the config's own keys and options when it connects.
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

const maxBytes = 256 * 1024;
const maxHosts = 256;
const aliasPattern = /^[a-z0-9_][a-z0-9_.-]{0,252}$/i;
const userPattern = /^[a-z0-9_.\\-]{1,128}$/i;

// Splits one config line into its keyword and arguments: `Key value`, `Key=value` or `Key = "a b"`.
function splitLine(line) {
  const match = /^\s*([A-Za-z]+)\s*(?:=\s*|\s+)(.*)$/.exec(line);
  if (!match) return;
  const words = [];
  const pattern = /"([^"]*)"|(\S+)/g;
  let part;
  while ((part = pattern.exec(match[2]))) words.push(part[1] ?? part[2]);
  return [match[1].toLowerCase(), words];
}

// Returns {hosts: [{alias, hostName?, user?, port?}], truncated}. As in OpenSSH, the first value of an
// option in a Host block counts.
function parseSshConfig(text) {
  const hosts = new Map();
  let current = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const parsed = splitLine(line);
    if (!parsed) continue;
    const [keyword, words] = parsed;
    if (keyword === 'match') { current = []; continue; }
    if (keyword === 'host') {
      current = [];
      for (const alias of words) {
        if (!aliasPattern.test(alias) || hosts.has(alias.toLowerCase())) continue;
        if (hosts.size >= maxHosts) break;
        const entry = { alias };
        hosts.set(alias.toLowerCase(), entry);
        current.push(entry);
      }
      continue;
    }
    const value = words[0];
    if (value === undefined) continue;
    for (const entry of current) {
      if (keyword === 'hostname' && entry.hostName === undefined && value.length <= 253) entry.hostName = value;
      if (keyword === 'user' && entry.user === undefined && userPattern.test(value)) entry.user = value;
      if (keyword === 'port' && entry.port === undefined && /^\d{1,5}$/.test(value) && +value >= 1 && +value <= 65535) entry.port = +value;
    }
  }
  return [...hosts.values()];
}

async function readSshConfig(file = path.join(os.homedir(), '.ssh', 'config')) {
  let handle;
  try {
    handle = await fs.open(file, 'r');
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return { found: false, path: file, hosts: [], truncated: false };
    throw error;
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) return { found: false, path: file, hosts: [], truncated: false };
    const buffer = Buffer.alloc(Math.min(stat.size, maxBytes));
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    let text = buffer.subarray(0, bytesRead).toString('utf8').replace(/^﻿/, '');
    const truncated = stat.size > maxBytes;
    // A cut file ends mid-line; drop the partial line.
    if (truncated) text = text.slice(0, text.lastIndexOf('\n') + 1);
    return { found: true, path: file, hosts: parseSshConfig(text), truncated };
  } finally {
    await handle.close();
  }
}

function registerSshConfig({ handle }) {
  handle('ssh:config-hosts', () => readSshConfig());
}

module.exports = registerSshConfig;
module.exports.parseSshConfig = parseSshConfig;
module.exports.readSshConfig = readSshConfig;
module.exports.maxBytes = maxBytes;
