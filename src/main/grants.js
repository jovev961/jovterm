'use strict';
const path = require('node:path');
const fs = require('node:fs/promises');

const maxRoots = 64;
const maxSessions = 256;

// Tracks the local folders the renderer may read or write.
// Roots come from native pickers and are persisted by the main process.
// Session folders come from directories reported by running local shells and expire with the shell.
class Grants {
  constructor(file) {
    this.file = file;
    this.roots = [];
    this.files = [];
    this.sessions = new Map();
    this.writing = Promise.resolve();
  }

  async load() {
    try {
      const value = JSON.parse(await fs.readFile(this.file, 'utf8'));
      const paths = entries => Array.isArray(entries)
        ? entries.filter(item => typeof item === 'string' && path.isAbsolute(item)).slice(0, maxRoots) : [];
      this.roots = paths(Array.isArray(value) ? value : value?.roots);
      this.files = paths(value?.files);
    } catch {}
  }

  persist() {
    const data = JSON.stringify({ roots: this.roots, files: this.files });
    this.writing = this.writing.then(async () => {
      const temporary = this.file + '.tmp';
      await fs.writeFile(temporary, data);
      await fs.rename(temporary, this.file);
    }).catch(error => console.error('Could not save folder grants', error));
  }

  addRoot(directory) {
    const resolved = path.resolve(directory);
    this.roots = [resolved, ...this.roots.filter(item => item.toLowerCase() !== resolved.toLowerCase())].slice(0, maxRoots);
    this.persist();
    return resolved;
  }

  addFile(filename) {
    const resolved = path.resolve(filename);
    this.files = [resolved, ...this.files.filter(item => item.toLowerCase() !== resolved.toLowerCase())].slice(0, maxRoots);
    this.persist();
    return resolved;
  }

  setSession(id, directory) {
    if (typeof directory !== 'string' || !path.isAbsolute(directory)) return;
    this.sessions.delete(id);
    this.sessions.set(id, path.resolve(directory));
    if (this.sessions.size > maxSessions) this.sessions.delete(this.sessions.keys().next().value);
  }

  removeSession(id) {
    this.sessions.delete(id);
  }

  sessionDirectory(id) {
    return this.sessions.get(id);
  }

  // Returns the granted root that contains the target, or undefined.
  rootFor(target) {
    const resolved = path.resolve(target);
    for (const root of [...this.sessions.values(), ...this.roots]) {
      const relative = path.relative(root, resolved);
      if (relative === '' || (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative))) return root;
    }
    return undefined;
  }

  // Resolves symbolic links before checking so a link cannot escape a granted folder.
  async check(target, allowFile = false) {
    const real = await fs.realpath(target);
    if (!this.rootFor(real) && !(allowFile && this.files.some(item => item.toLowerCase() === real.toLowerCase()))) throw new Error('JovTerm does not have access to this location. Choose the folder with Browse first.');
    return real;
  }
}

module.exports = Grants;
