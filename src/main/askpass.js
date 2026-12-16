'use strict';
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { posixQuote } = require('./util');

const helperPath = path.join(__dirname, 'askpass-helper.js');
const promptTimeout = 120000;

// The script OpenSSH runs as SSH_ASKPASS outside Windows. It passes the prompt on in the environment, so the
// helper never has to recover it from a command line, and runs the app executable as Node with the helper.
function askpassScript(executable, helper = helperPath) {
  return '#!/bin/sh\n' +
    '# JovTerm SSH_ASKPASS: hands the prompt to JovTerm, which asks in a dialog.\n' +
    'JOVTERM_ASKPASS_PROMPT=$1\n' +
    'ELECTRON_RUN_AS_NODE=1\n' +
    'export JOVTERM_ASKPASS_PROMPT ELECTRON_RUN_AS_NODE\n' +
    'exec ' + posixQuote(executable) + ' ' + posixQuote(helper) + '\n';
}

// One listener serves every SSH_ASKPASS launch: a named pipe on Windows, and elsewhere a Unix socket in a
// private folder (mode 700) beside the askpass script. Each ssh process gets its own token, so a prompt is
// answered only for the connection that asked, and a token is forgotten when its connection ends.
// `onPrompt(owner, text)` resolves to the answer, or null to cancel.
function createAskpass({ onPrompt, executable = process.execPath, platform = process.platform, temporary = os.tmpdir() }) {
  const owners = new Map();
  const windows = platform === 'win32';
  let pipe = windows ? '\\\\.\\pipe\\jovterm-askpass-' + randomUUID() : null;
  let folder;
  let script;
  let server;
  let listening;

  // Created on first use, so nothing is written until an ssh process needs it.
  function preparePosix() {
    folder = fs.mkdtempSync(path.join(temporary, 'jovterm-askpass-'));
    fs.chmodSync(folder, 0o700);
    pipe = path.join(folder, 'socket');
    script = path.join(folder, 'askpass.sh');
    fs.writeFileSync(script, askpassScript(executable), { mode: 0o700, flag: 'wx' });
  }

  function listen() {
    if (listening) return listening;
    server = net.createServer(socket => {
      let data = '';
      socket.setEncoding('utf8');
      const timer = setTimeout(() => socket.destroy(), promptTimeout + 5000);
      socket.on('data', async chunk => {
        data += chunk;
        if (data.length > 8192) return socket.destroy();
        if (!data.includes('\n')) return;
        socket.pause();
        let answer = null;
        try {
          const request = JSON.parse(data.slice(0, data.indexOf('\n')));
          const owner = typeof request.token === 'string' ? owners.get(request.token) : undefined;
          if (owner && typeof request.prompt === 'string') {
            let expire;
            answer = await Promise.race([
              onPrompt(owner, request.prompt.slice(0, 4096)),
              new Promise(resolve => { expire = setTimeout(resolve, promptTimeout, null); }),
            ]).finally(() => clearTimeout(expire));
          }
        } catch {
          answer = null;
        }
        if (!socket.destroyed) socket.end(JSON.stringify({ answer: typeof answer === 'string' ? answer : null }) + '\n');
      });
      socket.on('close', () => clearTimeout(timer));
      socket.on('error', () => {});
    });
    listening = new Promise((resolve, reject) => {
      if (!windows) preparePosix();
      server.once('error', reject);
      server.listen(pipe, resolve);
    });
    listening.catch(() => stop());
    return listening;
  }

  // Returns the environment for one ssh process and a release function.
  async function environment(owner) {
    await listen();
    const token = randomUUID();
    owners.set(token, owner);
    const shared = { SSH_ASKPASS_REQUIRE: 'force', DISPLAY: process.env.DISPLAY || 'jovterm:0', JOVTERM_ASKPASS_TOKEN: token };
    const env = windows ? {
      ...process.env, ...shared,
      SSH_ASKPASS: executable,
      ELECTRON_RUN_AS_NODE: '1',
      // NODE_OPTIONS reads backslashes inside quotes as escapes; Windows accepts forward slashes.
      NODE_OPTIONS: '--require "' + helperPath.replace(/\\/g, '/') + '"',
      JOVTERM_ASKPASS_PIPE: pipe,
    } : {
      ...process.env, ...shared,
      SSH_ASKPASS: script,
      JOVTERM_ASKPASS_SOCKET: pipe,
    };
    return { env, release: () => owners.delete(token) };
  }

  function stop() {
    owners.clear();
    server?.close();
    server = undefined;
    listening = undefined;
    if (folder) {
      try { fs.rmSync(folder, { recursive: true, force: true }); } catch {}
      folder = script = pipe = undefined;
    }
  }

  return { environment, stop, get pipe() { return pipe; } };
}

module.exports = { createAskpass, askpassScript, helperPath };
