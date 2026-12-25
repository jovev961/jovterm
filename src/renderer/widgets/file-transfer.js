'use strict';

// Transfer Files: File Explorer's selection of several items, what a batch of copies reports, and the view that
// opens this PC and a server side by side. The copies themselves run in file-widgets.js over SFTP leases.

// The selection after a click or key on `path`. `order` holds the selectable paths as listed. Toggle adds or
// removes one item; extend selects from the anchor to `path`; otherwise only `path` is selected.
function pickPaths({ order, picked, anchor, path, toggle = false, extend = false }) {
  if (extend) {
    const to = order.indexOf(path);
    const from = Math.max(0, order.indexOf(anchor));
    if (to < 0) return { picked: new Set(picked), anchor };
    return { picked: new Set(order.slice(Math.min(from, to), Math.max(from, to) + 1)), anchor: order[from] };
  }
  if (toggle) {
    const next = new Set(picked);
    if (!next.delete(path)) next.add(path);
    return { picked: next, anchor: path };
  }
  return { picked: new Set([path]), anchor: path };
}

const itemCount = count => count + (count === 1 ? ' item' : ' items');

// The status line after a batch. One copied item needs none, because the refreshed list shows it.
function transferSummary({ total, done, skipped = 0, failed = 0, links = 0, cancelled = false, move = false, error = '' }) {
  if (total === 1 && !links) return cancelled ? 'The copy was cancelled.' : failed ? error : '';
  const parts = [(cancelled ? 'Stopped. ' : '') + (move ? 'Moved ' : 'Copied ') + (done === total ? itemCount(done) : done + ' of ' + total)];
  if (skipped) parts.push(skipped + ' skipped');
  if (links) parts.push(links + (links === 1 ? ' link left out' : ' links left out'));
  if (failed) parts.push(failed + ' failed: ' + error);
  return parts.join(' · ');
}

// Every open Explorer, so that one can send its selection to the other side of its tab.
const explorerPanes = new Map();

// The first Explorer in the tab that shows another filesystem than `pane` and can take its files: nothing is copied
// into a container, and out of one only to this PC.
function otherExplorer(tab, pane) {
  const own = explorerPanes.get(pane);
  return own && [...tab.page.querySelectorAll('.pane')].map(item => explorerPanes.get(item)).find(item => item && item.context !== own.context && !item.container && !(own.container && item.remote));
}

// A new tab with this PC on the left and the server, connecting at once, on the right. The left side opens the
// folder used there last, or the local terminal's.
function openTransfer(profile) {
  const remote = sshRemote(profile);
  if (!remote) return;
  const directory = savedFilePath(localStorage.getItem('transferFolder') || undefined) || localTerminalDirectory(active);
  const tab = addTab({}, explorerRecord({ directory }), remote.name);
  addWidget(tab, explorerRecord({ remote }), 'horizontal', undefined, { connect: true });
}

if (typeof module !== 'undefined') module.exports = { explorerPanes, otherExplorer, pickPaths, transferSummary };
