'use strict';
const net = require('node:net');
const path = require('node:path');
const { randomUUID } = require('node:crypto');

const helperPath = path.join(__dirname, 'askpass-helper.js');
const promptTimeout = 120000;

// One named pipe serves every SSH_ASKPASS launch. Each ssh process gets its own token, so a prompt is answered
// only for the connection that asked, and a token is forgotten when its connection ends.
// `onPrompt(owner, text)` resolves to the answer, or null to cancel.
function createAskpass({ onPrompt, executable = process.execPath }) {
  const owners = new Map();
  const pipe = '\\\\.\\pipe\\jovterm-askpass-' + randomUUID();
  let server;
  let listening;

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
      server.once('error', reject);
      server.listen(pipe, resolve);
    });
    return listening;
  }

  // Returns the environment for one ssh process and a release function.
  async function environment(owner) {
    await listen();
    const token = randomUUID();
    owners.set(token, owner);
    const env = {
      ...process.env,
      SSH_ASKPASS: executable,
      SSH_ASKPASS_REQUIRE: 'force',
      DISPLAY: process.env.DISPLAY || 'jovterm:0',
      ELECTRON_RUN_AS_NODE: '1',
      // NODE_OPTIONS reads backslashes inside quotes as escapes; Windows accepts forward slashes.
      NODE_OPTIONS: '--require "' + helperPath.replace(/\\/g, '/') + '"',
      JOVTERM_ASKPASS_PIPE: pipe,
      JOVTERM_ASKPASS_TOKEN: token,
    };
    return { env, release: () => owners.delete(token) };
  }

  function stop() {
    owners.clear();
    server?.close();
    server = undefined;
    listening = undefined;
  }

  return { environment, stop, pipe };
}

module.exports = { createAskpass, helperPath };
