'use strict';

// Renderer confirmations go through native dialogs with Cancel focused. The renderer names only a kind and
// the item; the main process writes the text, so a page cannot word a dialog of its own.
// Deleted files go to the Recycle Bin on Windows and the Trash elsewhere.
const bin = process.platform === 'win32' ? 'the Recycle Bin' : 'the Trash';
const kinds = {
  'delete-command': name => ({ title: 'Delete command', message: 'Delete ' + name + '?', detail: 'Blocks already open keep running. The command leaves the library and the widget bar.', action: 'Delete' }),
  'delete-snippet': name => ({ title: 'Delete snippet', message: 'Delete ' + name + '?', action: 'Delete' }),
  'delete-bookmark': name => ({ title: 'Delete bookmark', message: 'Delete ' + name + '?', action: 'Delete' }),
  'delete-project': name => ({ title: 'Delete project', message: 'Delete ' + name + '?', detail: 'The folder on disk is not touched. Its linked commands and snippets stay in the library.', action: 'Delete' }),
  'delete-workspace': name => ({ title: 'Delete workspace', message: 'Delete ' + name + '?', detail: 'Open workspaces are not closed.', action: 'Delete' }),
  'delete-background': name => ({ title: 'Delete background', message: 'Delete ' + name + '?', detail: 'Tabs that show it now go back to the default. The file is removed from this PC.', action: 'Delete' }),
  'delete-ssh': name => ({ title: 'Delete SSH profile', message: 'Delete ' + name + '?', detail: 'Open sessions stay connected. Keys and known hosts are not changed.', action: 'Delete' }),
  'close-workspace': (name, count) => ({
    title: 'Close workspace', message: 'Close ' + name + '?',
    detail: count === 1 ? 'Its running terminal will stop.' : 'Its ' + count + ' running terminals will stop.', action: 'Close Workspace',
  }),
  'mac-permission-reset': name => ({
    title: 'Repair permission', message: 'Reset ' + name + ' for JovTerm?',
    detail: 'macOS forgets its saved choice for JovTerm and asks again. Turn JovTerm on in System Settings, then quit and reopen JovTerm.', action: 'Reset',
  }),
  'dockly-link': () => ({
    title: 'Dockly', message: 'Let Dockly show your terminals?',
    detail: 'JovTerm starts a server on this computer only and writes its address and a key to its data folder, where Dockly reads them. ' +
      'Dockly then sees each terminal\'s name, folder and whether a command is running, passed, failed or needs attention, and can bring one to the front. ' +
      'It never sees terminal output and cannot type.',
    action: 'Turn On',
  }),
  'dockly-tail': () => ({
    title: 'Dockly', message: 'Let Dockly read the last lines of a terminal?',
    detail: 'When you open a terminal on the Dockly card, Dockly asks for the last 20 lines it shows and draws them on your paired phones. ' +
      'Anything on screen, such as a token printed by a command, can then be read there. Dockly still cannot type.',
    action: 'Turn On',
  }),
  'dockly-actions': () => ({
    title: 'Dockly', message: 'Let Dockly start Claude sessions and restart terminals?',
    detail: 'A paired phone can then open Claude Code in a new tab of one of your projects or open workspaces, run an exited shell or a finished block again, and open one of your bookmarks on this PC. ' +
      'It chooses only from what JovTerm lists, never a folder or command of its own, and Claude keeps asking before it acts unless the phone picks Accept edits or Plan.',
    action: 'Turn On',
  }),
  'share-enable': () => ({
    title: 'Phone access', message: 'Turn on phone access to shared terminals?',
    detail: 'JovTerm starts a server on this computer and, when Tailscale is running, publishes it to your own tailnet only. ' +
      'A phone must be paired with a code from Settings → Phone, and sees only the terminals you choose to share. ' +
      'A terminal shared as "Can type" accepts keystrokes from your paired phones.',
    action: 'Turn On',
  }),
  'terminal-switch': name => ({
    title: 'Change connection', message: 'Close ' + name + ' and open a shell on the new connection?', detail: 'The running shell and anything it is doing stop.', action: 'Change Connection',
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
  'git-delete-tag': name => ({ title: 'Delete tag', message: 'Delete the local tag ' + name + '?', detail: 'A copy pushed to a remote stays there.', action: 'Delete' }),
  'git-delete-remote-tag': name => ({
    title: 'Delete remote tag', message: 'Delete the tag ' + name + '?', detail: 'Everyone who uses this remote loses the tag. The local tag stays.', action: 'Delete',
  }),
  'git-remove-remote': name => ({
    title: 'Remove remote', message: 'Remove the remote ' + name + '?',
    detail: 'Its remote-tracking branches are deleted and branches that track it lose their upstream. Nothing on the server changes.', action: 'Remove',
  }),
  'git-reset-hard': name => ({
    title: 'Hard reset', message: 'Hard reset ' + name + '?',
    detail: 'Uncommitted changes to tracked files are discarded, and commits after this one leave the branch. They can be recovered only from the reflog.', action: 'Reset',
  }),
  'git-rollback': (name, count) => ({
    title: 'Rollback changes', message: count === 1 ? 'Roll back changes to ' + name + '?' : 'Roll back changes to ' + count + ' files?',
    detail: 'Local changes are replaced with the last commit. Files added since then stay on disk as unversioned files.', action: 'Rollback',
  }),
  'git-delete': (name, count) => ({
    title: 'Delete unversioned files', message: count === 1 ? 'Move ' + name + ' to ' + bin + '?' : 'Move ' + count + ' unversioned items to ' + bin + '?',
    action: 'Delete',
  }),
  'git-accept-yours': (name, count) => ({
    title: 'Accept Yours', message: count === 1 ? 'Resolve ' + name + ' with your version?' : 'Resolve ' + count + ' files with your version?',
    detail: 'The working file is replaced with your side of the conflict and marked resolved. Their changes to it and any edits made since the conflict are discarded.', action: 'Accept Yours',
  }),
  'git-accept-theirs': (name, count) => ({
    title: 'Accept Theirs', message: count === 1 ? 'Resolve ' + name + ' with their version?' : 'Resolve ' + count + ' files with their version?',
    detail: 'The working file is replaced with their side of the conflict and marked resolved. Your changes to it and any edits made since the conflict are discarded.', action: 'Accept Theirs',
  }),
  'git-resolve-markers': (name, count) => ({
    title: 'Mark as resolved', message: count === 1 ? name + ' still has unresolved conflicts. Mark it resolved anyway?' : count + ' conflicts are still unresolved in ' + name + '. Mark it resolved anyway?',
    detail: 'The file is staged as it is, including any conflict markers left in it.', action: 'Mark Resolved',
  }),
  'git-stash-drop': name => ({
    title: 'Drop stash', message: 'Drop ' + name + '?',
    detail: 'Its changes leave the stash list. Until Git cleans up, they can be recovered only by the commit id shown in the Git Console.', action: 'Drop',
  }),
  'git-stash-clear': (name, count) => ({
    title: 'Clear stashes', message: count === 1 ? 'Drop the only stash?' : 'Drop all ' + count + ' stashes?',
    detail: 'Every stashed change leaves the list. Until Git cleans up, they can be recovered only by commit id.', action: 'Clear',
  }),
  'git-undo-pushed': name => ({
    title: 'Undo pushed commit', message: 'Undo ' + name + '?',
    detail: 'This commit is already on the remote. Committing again rewrites published history, and pushing then needs a force push.', action: 'Undo Commit',
  }),
  'git-rebase-discard': name => ({
    title: 'Discard rebase plan', message: 'Discard the changes to the rebase plan for ' + name + '?', detail: 'No commits have been changed.', action: 'Discard',
  }),
  'docker-remove': name => ({
    title: 'Remove container', message: 'Remove the container ' + name + '?',
    detail: 'A running container is stopped first. Its file system changes are lost; named volumes stay.', action: 'Remove',
  }),
  'docker-remove-image': name => ({
    title: 'Remove image', message: 'Remove the image ' + name + '?',
    detail: 'An image with several tags loses only this tag. Docker refuses images that containers still use.', action: 'Remove',
  }),
  'docker-remove-volume': name => ({
    title: 'Remove volume', message: 'Remove the volume ' + name + '?',
    detail: 'Its data is deleted and cannot be recovered. Docker refuses volumes that containers still use.', action: 'Remove',
  }),
  'docker-remove-network': name => ({
    title: 'Remove network', message: 'Remove the network ' + name + '?',
    detail: 'Docker refuses networks that running containers are attached to.', action: 'Remove',
  }),
  'docker-prune-volumes': name => ({
    title: 'Prune volumes', message: 'Remove every unused volume on ' + name + '?',
    detail: 'Volumes no container uses are deleted with their data. This cannot be undone.', action: 'Prune',
  }),
  'docker-prune-networks': name => ({
    title: 'Prune networks', message: 'Remove every unused network on ' + name + '?',
    detail: 'Networks no container is attached to are removed. Docker’s own networks stay.', action: 'Prune',
  }),
  'docker-prune-images': name => ({
    title: 'Prune images', message: 'Remove every dangling image on ' + name + '?',
    detail: 'Untagged images no container uses are deleted. Tagged images stay.', action: 'Prune',
  }),
  'docker-compose-down': name => ({
    title: 'Compose down', message: 'Stop and remove the Compose project ' + name + '?',
    detail: 'Its containers and networks are removed; volumes and images stay. Up starts it again from its compose files.', action: 'Down',
  }),
  'github-merge': name => ({
    title: 'Merge pull request', message: 'Merge ' + name + '?',
    detail: 'The change lands on the base branch on GitHub for everyone. It is refused if the branch moved since the list was read.', action: 'Merge',
  }),
  'github-close-pr': name => ({ title: 'Close pull request', message: 'Close the pull request ' + name + '?', detail: 'It can be reopened later. Its branch is kept.', action: 'Close' }),
  'github-close-issue': name => ({ title: 'Close issue', message: 'Close the issue ' + name + '?', detail: 'It can be reopened later.', action: 'Close' }),
  'github-rerun': name => ({ title: 'Re-run workflow', message: 'Run ' + name + ' again?', detail: 'Every job of the run starts again on GitHub.', action: 'Re-run' }),
  'github-rerun-failed': name => ({ title: 'Re-run failed jobs', message: 'Run the failed jobs of ' + name + ' again?', detail: 'Jobs that passed keep their results.', action: 'Re-run' }),
  'github-cancel-run': name => ({ title: 'Cancel workflow run', message: 'Cancel ' + name + '?', detail: 'Jobs still running stop and the run ends as cancelled.', action: 'Cancel Run' }),
  'github-read-all': name => ({ title: 'Mark all as read', message: 'Mark every notification on ' + name + ' as read?', detail: 'This includes notifications not listed here. It cannot be undone.', action: 'Mark All as Read' }),
  'github-approve': name => ({ title: 'Approve pull request', message: 'Approve ' + name + '?', detail: 'Your approval is visible to everyone and may allow the pull request to merge.', action: 'Approve' }),
  'github-request-changes': name => ({ title: 'Request changes', message: 'Request changes on ' + name + '?', detail: 'The pull request is blocked from merging until you approve it or dismiss the review.', action: 'Request Changes' }),
  'jira-unassign': name => ({ title: 'Unassign work item', message: 'Remove the assignee from ' + name + '?', detail: 'Nobody is assigned until someone takes it again.', action: 'Unassign' }),
  'remote-move': name => ({ title: 'Move item', message: 'Move ' + name + ' on the server?', action: 'Move Item' }),
  'upload-move': name => ({
    title: 'Move to server', message: 'Move ' + name + ' to the server?', detail: 'It is copied to the server, then moved to the Recycle Bin on this PC.', action: 'Move Item',
  }),
  'relay-move': name => ({
    title: 'Move to another server', message: 'Move ' + name + ' to the other server?', detail: 'It is copied through this PC, then permanently deleted from the server it came from. SFTP has no Recycle Bin.', action: 'Move Item',
  }),
  'download-move': name => ({
    title: 'Move to this PC', message: 'Move ' + name + ' to this PC?', detail: 'It is copied to this PC, then permanently deleted from the server. SFTP has no Recycle Bin.', action: 'Move Item',
  }),
  'replace-file': name => ({
    title: 'Replace file', message: 'Replace ' + name + '?', detail: 'A file with this name is already in the destination folder. The old file stays until the new one has copied completely.',
    cancel: 'Skip', action: 'Replace',
  }),
  'remote-delete': name => ({
    title: 'Delete on server', message: 'Permanently delete ' + name + '?',
    detail: 'SFTP has no Recycle Bin. The item and everything inside it are removed from the server.', action: 'Delete',
  }),
  'container-delete': (name, container, full, exact) => ({
    title: 'Delete in container', message: 'Permanently delete “' + exact + '” in ' + container + '?',
    detail: 'There is no Recycle Bin in a container. The item and everything inside it are removed. In a volume it is removed for every container that uses the volume.', action: 'Delete',
  }),
  'browser-clear-data': () => ({
    title: 'Clear browsing data', message: 'Clear cookies, site data and cache for Browser blocks?',
    detail: 'You are signed out of sites opened in Browser blocks. JovTerm\'s own settings and workspaces are not touched.', action: 'Clear Data',
  }),
  // A path named in terminal output, opened with Ctrl+click. `full` is the whole real path.
  'open-file': (name, count, full) => ({
    title: 'Open file', message: 'Open this file in File Viewer?',
    detail: full + '\n\nThe path came from terminal output. JovTerm may read this file from now on, and nothing else in its folder.', action: 'Open',
  }),
  'open-folder': (name, count, full) => ({
    title: 'Open folder', message: 'Open this folder in File Explorer?',
    detail: full + '\n\nThe path came from terminal output. JovTerm may read and change files in this folder from now on, as with a folder chosen with Browse.', action: 'Open Folder',
  }),
  // Asked by the main process only (mainOnly).
  'toolchain-download': (name, { source, size, folder }) => ({
    title: 'Download ' + name, message: 'Download ' + name + '?',
    detail: 'Source: ' + source + '\nSize: ' + Math.max(1, Math.round(size / 1e6)) + ' MB\nFolder: ' + folder +
      '\n\nJovTerm checks its SHA-256 before unpacking. Nothing is installed for the whole computer: only projects that use this version see it.',
    action: 'Download',
  }),
  'toolchain-remove': name => ({
    title: 'Remove ' + name, message: 'Remove the ' + name + ' that JovTerm downloaded?', detail: 'Projects that use it ask for it again. Other versions on this computer are not touched.', action: 'Remove',
  }),
  'git-merge-discard': name => ({
    title: 'Discard merge', message: 'Discard the merge result for ' + name + '?', detail: 'The file stays in conflict and unchanged on disk.', action: 'Discard',
  }),
};
// Their text comes from more than a name, so the page cannot ask them.
const mainOnly = new Set(['toolchain-download', 'toolchain-remove']);
const counted = new Set(['close-workspace', 'git-rollback', 'git-delete', 'git-accept-yours', 'git-accept-theirs', 'git-resolve-markers', 'git-stash-clear']);

// A path as it is: with the spaces around it, and shortened only in the middle, so that the item itself always shows.
// Marks that turn the reading direction could make it look like another one.
function exactPath(name) {
  const shown = name.replace(/[\x00-\x1f\x7f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '�');
  return shown.length <= 700 ? shown : shown.slice(0, 300) + ' … ' + shown.slice(-400);
}

function confirmation(kind, name, count) {
  if (!Object.hasOwn(kinds, kind) || typeof name !== 'string') return null;
  const label = name.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 120) || 'this item';
  if (counted.has(kind) && (!Number.isSafeInteger(count) || count < 1 || count > 10000)) return null;
  const full = name.replace(/[\x00-\x1f\x7f]/g, ' ').trim().slice(0, 1024);
  const { title, message, detail, action, cancel = 'Cancel' } = kinds[kind](label, count, full, exactPath(name));
  return { type: 'warning', title, message, detail, buttons: [cancel, action], defaultId: 0, cancelId: 0, noLink: true };
}

// Returns the same confirmation for main-process services, such as Git rollback.
function registerConfirm({ handle, dialog, getWindow }) {
  async function ask(kind, name, count) {
    const options = confirmation(kind, name, count);
    if (!options || !getWindow()) return false;
    const { response } = await dialog.showMessageBox(getWindow(), options);
    return response === 1;
  }
  handle('dialog:confirm', (kind, name, count) => !mainOnly.has(kind) && ask(kind, name, count));
  return ask;
}

module.exports = registerConfirm;
module.exports.confirmation = confirmation;
