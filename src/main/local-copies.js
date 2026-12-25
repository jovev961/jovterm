'use strict';
// The side of a copy that lands on this PC, shared by SFTP downloads and copies out of a container: only granted
// folders, never through links, Replace or Skip for a file that is there, and nothing half done after a failure.
// `budget` ({ entries, bytes, created, cancelled }) belongs to one copy.
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { isLocalPath } = require('./util');

const newBudget = () => ({ entries: 0, bytes: 0, created: [], cancelled: false });

function checkCancel(budget) {
  if (budget.cancelled) throw new Error('The copy was cancelled.');
}

const temporaryName = () => '.jovterm-' + randomUUID() + '.tmp';

// Removes what a copy created, newest first.
async function rollback(created, remove) {
  for (const item of created.reverse()) await remove(item).catch(() => {});
}

// Copies that are still writing or cleaning up. The app waits for them before it quits, so that a copy stopped by
// closing the window leaves nothing behind.
const running = new Set();
async function copiesSettled(limit = 5000) {
  const end = performance.now() + limit;
  while (running.size && performance.now() < end) await new Promise(resolve => setTimeout(resolve, 50));
}

function createLocalCopies({ grants, confirm }) {
  // An item of the same name at the destination: a file may be replaced by a file after a native question,
  // and null means Skip. Folders and links are refused, never merged or followed.
  async function mayReplace(existing, source, name) {
    if (!existing) return false;
    if (!existing.file || !source.file) throw new Error('An item with that name already exists.');
    return await confirm('replace-file', name) ? true : null;
  }

  async function localStat(target) {
    try {
      return await fs.lstat(target);
    } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
  }

  // Runs `copy(written)`, which adds what it creates to the budget. A replacement is written beside the old file
  // and takes its place only when complete. Returns null when the user skips it.
  async function placeLocal(target, source, budget, copy) {
    const existing = await localStat(target);
    const replace = await mayReplace(existing && { file: existing.isFile() }, source, path.basename(target));
    if (replace === null) return null;
    const written = replace ? path.join(path.dirname(target), temporaryName()) : target;
    running.add(budget);
    try {
      checkCancel(budget);
      await copy(written);
      checkCancel(budget);
      if (replace) await fs.rename(written, target);
    } catch (error) {
      await rollback(budget.created, item => fs.unlink(item).catch(() => fs.rmdir(item)));
      throw error;
    } finally { running.delete(budget); }
    return target;
  }

  // A local item or folder the user granted, reached without links, as File Explorer requires.
  async function localTarget(filename) {
    if (!grants || !isLocalPath(filename)) throw new Error('Choose a local path.');
    const original = path.resolve(filename);
    const real = await grants.check(original);
    if (original.toLowerCase() !== real.toLowerCase()) throw new Error('Operations through links are unavailable.');
    return real;
  }

  return { mayReplace, placeLocal, localTarget };
}

module.exports = { createLocalCopies, copiesSettled, newBudget, checkCancel, temporaryName, rollback };
