#!/usr/bin/env node
'use strict';
// A scripted `ssh <host> <command>` for Git over SSH tests and verification. It parses the command string the
// way a POSIX login shell would (single and double quotes, `;`), so quoting mistakes fail here, then runs the
// local git with the host's `/srv` folder mapped to JOVTERM_FAKE_GIT_ROOT. It understands only the three
// commands ssh-exec.js sends: the probe, `exec env … git …` and `exec sh -c <helper> jovterm <op> …`.
// JOVTERM_FAKE_GIT_SHELL=fish answers the probe like a non-POSIX shell; JOVTERM_FAKE_GIT_VERSION sets
// Git's version; JOVTERM_FAKE_GIT_FAIL=255 fails like an unreachable host.
const fs = require('node:fs');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');
const { helper } = require('../src/main/ssh-exec');

const base = process.env.JOVTERM_FAKE_GIT_ROOT;
const prefix = '/srv';
const command = process.argv.at(-1);

function fail(text, code = 1) {
  process.stderr.write(text + '\n');
  process.exit(code);
}

// Words of one simple command list; returns arrays of words split at `;`.
function parse(text) {
  const commands = [[]];
  let word = null;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === "'") {
      const end = text.indexOf("'", index + 1);
      if (end < 0) fail('fake ssh: unterminated quote');
      word = (word ?? '') + text.slice(index + 1, end);
      index = end;
    } else if (char === '"') {
      let value = '';
      for (index++; index < text.length && text[index] !== '"'; index++) {
        if (text[index] === '\\' && /["\\$`]/.test(text[index + 1])) value += text[++index];
        else if (text.startsWith('$HOME', index)) { value += prefix + '/home'; index += 4; } else if (/[$`]/.test(text[index])) fail('fake ssh: unexpected expansion');
        else value += text[index];
      }
      word = (word ?? '') + value;
    } else if (char === '\\') {
      word = (word ?? '') + text[++index];
    } else if (char === ' ' || char === ';') {
      if (word !== null) commands.at(-1).push(word);
      word = null;
      if (char === ';') commands.push([]);
    } else if (/[$`|&<>()*?]/.test(char)) {
      fail('fake ssh: unquoted shell character ' + char);
    } else {
      word = (word ?? '') + char;
    }
  }
  if (word !== null) commands.at(-1).push(word);
  return commands.filter(words => words.length);
}

function local(remote) {
  if (remote === prefix || remote.startsWith(prefix + '/')) return path.join(base, remote.slice(prefix.length));
  return remote;
}

function toRemote(text) {
  const root = base.replaceAll('\\', '/');
  return text.split(root).join(prefix).replace(new RegExp(root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), prefix);
}

// JOVTERM_FAKE_SSH_PASSWORD asks for that password through SSH_ASKPASS before every command, as OpenSSH does
// without a key or agent.
function askpass(prompt) {
  return new Promise(resolve => {
    execFile(process.env.SSH_ASKPASS, [prompt], { env: process.env, windowsHide: true, timeout: 180000 }, (error, stdout) => {
      resolve(error ? null : stdout.replace(/\r?\n$/, ''));
    });
  });
}

async function main() {
  if (process.env.JOVTERM_FAKE_GIT_FAIL) fail('ssh: connect to host box port 22: Connection refused', Number(process.env.JOVTERM_FAKE_GIT_FAIL));
  if (process.env.JOVTERM_FAKE_SSH_PASSWORD && await askpass("deploy@box's password: ") !== process.env.JOVTERM_FAKE_SSH_PASSWORD) {
    fail('deploy@box: Permission denied (publickey,password).', 255);
  }
  run(parse(command)[0]);
}

function run(words) {

if (words[0] === 'printf') {
  // The probe: print the marker exactly as the shell decoded it, the home folder and Git's version.
  if (process.env.JOVTERM_FAKE_GIT_SHELL === 'fish') process.stdout.write(words[2].replaceAll('\\', '') + '\n');
  else process.stdout.write(words[2] + '\n');
  process.stdout.write(words[3] + '\n');
  process.stdout.write('git version ' + (process.env.JOVTERM_FAKE_GIT_VERSION || '2.45.1') + '\n');
} else if (words[0] === 'exec' && words[1] === 'sh') {
  if (words[2] !== '-c' || words[3] !== helper || words[4] !== 'jovterm') fail('fake ssh: unknown helper');
  const [op, ...args] = words.slice(5);
  if (op === 'exists') {
    process.stdout.write(args.map(item => { try { fs.lstatSync(local(item)); return '1'; } catch { return '0'; } }).join(''));
  } else if (op === 'read') {
    const target = local(args[0]);
    let info;
    try { info = fs.lstatSync(target); } catch { process.stdout.write('missing\n'); process.exit(0); }
    if (!info.isFile()) { process.stdout.write('special\n'); process.exit(0); }
    process.stdout.write('file ' + info.size + '\n');
    if (info.size <= Number(args[1])) process.stdout.write(fs.readFileSync(target));
  } else if (op === 'rm') {
    for (const item of [args[0], args[0] + '.lock']) fs.rmSync(local(item), { force: true });
  } else fail('fake ssh: unknown helper operation', 2);
} else if (words[0] === 'exec' && words[1] === 'env') {
  const env = { ...process.env };
  let index = 2;
  for (; index < words.length && words[index] !== 'git'; index++) {
    const [name, ...value] = words[index].split('=');
    env[name] = local(value.join('='));
  }
  const args = words.slice(index + 1).map((arg, position, all) => (all[position - 1] === '-C' ? local(arg) : arg));
  const translate = args.includes('rev-parse');
  const child = spawn('git', args, { env, windowsHide: true, stdio: ['inherit', translate ? 'pipe' : 'inherit', 'inherit'] });
  let output = '';
  child.stdout?.setEncoding('utf8');
  child.stdout?.on('data', chunk => { output += chunk; });
  child.on('close', code => {
    if (translate) process.stdout.write(toRemote(output));
    process.exit(code ?? 1);
  });
} else {
  fail('fake ssh: unexpected command ' + command, 127);
}
}

main();
