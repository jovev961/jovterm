'use strict';
const { randomUUID } = require('node:crypto');

// Classifies an askpass prompt for the renderer. Host-key questions take yes or no; everything else is secret.
function promptKind(text) {
  return /\(yes\/no(\/\[fingerprint\])?\)\?/i.test(text) ? 'confirm' : 'secret';
}

// One broker for every OpenSSH prompt in the window: SFTP connections and Git commands over SSH.
// `ask(owner, text)` shows the prompt (`ssh:prompt`) and resolves to the answer, or null when cancelled.
// An owner is `{key, name, closed?}`; `cancel(owner)` drops its open prompts, `cancel()` drops all.
function createSshPrompts({ handle, send }) {
  const prompts = new Map();

  async function ask(owner, text) {
    if (owner.closed) return null;
    const id = randomUUID();
    return new Promise(resolve => {
      prompts.set(id, { resolve, owner });
      send('ssh:prompt', id, { key: owner.key, name: owner.name, text, kind: promptKind(text) });
    }).finally(() => prompts.delete(id));
  }

  function cancel(owner) {
    for (const [id, entry] of prompts) {
      if (!owner || entry.owner === owner) {
        prompts.delete(id);
        entry.resolve(null);
        send('ssh:prompt-done', id);
      }
    }
  }

  handle('ssh:answer', (id, answer) => {
    const entry = typeof id === 'string' ? prompts.get(id) : undefined;
    if (!entry) return;
    prompts.delete(id);
    entry.resolve(typeof answer === 'string' && answer.length <= 4096 ? answer : null);
  });

  return { ask, cancel, size: () => prompts.size };
}

module.exports = { createSshPrompts, promptKind };
