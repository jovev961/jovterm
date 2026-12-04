'use strict';

// Renderer confirmations go through native dialogs with Cancel focused. The renderer names only a kind and
// the item; the main process writes the text, so a page cannot word a dialog of its own.
const kinds = {
  'delete-command': name => ({ title: 'Delete command', message: 'Delete ' + name + '?', detail: 'Blocks already open keep running. The command leaves the library and the widget bar.', action: 'Delete' }),
  'delete-snippet': name => ({ title: 'Delete snippet', message: 'Delete ' + name + '?', action: 'Delete' }),
  'delete-project': name => ({ title: 'Delete project', message: 'Delete ' + name + '?', detail: 'The folder on disk is not touched. Its linked commands and snippets stay in the library.', action: 'Delete' }),
  'delete-workspace': name => ({ title: 'Delete workspace', message: 'Delete ' + name + '?', detail: 'Open workspaces are not closed.', action: 'Delete' }),
  'delete-ssh': name => ({ title: 'Delete SSH profile', message: 'Delete ' + name + '?', detail: 'Open sessions stay connected. Keys and known hosts are not changed.', action: 'Delete' }),
  'close-workspace': (name, count) => ({
    title: 'Close workspace', message: 'Close ' + name + '?',
    detail: count === 1 ? 'Its running terminal will stop.' : 'Its ' + count + ' running terminals will stop.', action: 'Close Workspace',
  }),
  'git-abort': name => ({
    title: 'Abort ' + name, message: 'Abort the ' + name + ' in progress?',
    detail: 'The branch returns to where it was before the ' + name + ' started. Conflict resolutions made so far are discarded.', action: 'Abort',
  }),
  'git-smart-checkout': name => ({
    title: 'Smart Checkout', message: 'Local changes would be overwritten by checking out ' + name + '.',
    detail: 'Smart Checkout stashes your local changes, checks out ' + name + ' and puts the changes back. If they conflict, they stay in the stash.', action: 'Smart Checkout',
  }),
  'git-delete-branch': name => ({ title: 'Delete branch', message: 'Delete the local branch ' + name + '?', action: 'Delete' }),
  'git-delete-unmerged': name => ({
    title: 'Delete unmerged branch', message: name + ' is not fully merged. Delete it anyway?',
    detail: 'Its commits that are on no other branch can only be recovered from the reflog.', action: 'Delete',
  }),
  'git-delete-remote-branch': name => ({
    title: 'Delete remote branch', message: 'Delete ' + name + ' on the remote?', detail: 'Everyone who uses this remote loses the branch.', action: 'Delete',
  }),
  'git-rollback': (name, count) => ({
    title: 'Rollback changes', message: count === 1 ? 'Roll back changes to ' + name + '?' : 'Roll back changes to ' + count + ' files?',
    detail: 'Local changes are replaced with the last commit. Files added since then stay on disk as unversioned files.', action: 'Rollback',
  }),
  'git-delete': (name, count) => ({
    title: 'Delete unversioned files', message: count === 1 ? 'Move ' + name + ' to the Recycle Bin?' : 'Move ' + count + ' unversioned items to the Recycle Bin?',
    action: 'Delete',
  }),
};
const counted = new Set(['close-workspace', 'git-rollback', 'git-delete']);

function confirmation(kind, name, count) {
  if (!Object.hasOwn(kinds, kind) || typeof name !== 'string') return null;
  const label = name.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 120) || 'this item';
  if (counted.has(kind) && (!Number.isSafeInteger(count) || count < 1 || count > 10000)) return null;
  const { title, message, detail, action } = kinds[kind](label, count);
  return { type: 'warning', title, message, detail, buttons: ['Cancel', action], defaultId: 0, cancelId: 0, noLink: true };
}

// Returns the same confirmation for main-process services, such as Git rollback.
function registerConfirm({ handle, dialog, getWindow }) {
  async function ask(kind, name, count) {
    const options = confirmation(kind, name, count);
    if (!options || !getWindow()) return false;
    const { response } = await dialog.showMessageBox(getWindow(), options);
    return response === 1;
  }
  handle('dialog:confirm', ask);
  return ask;
}

module.exports = registerConfirm;
module.exports.confirmation = confirmation;
