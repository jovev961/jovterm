'use strict';
// Prints medians for groups of benchmark reports: node scripts/performance-summary.cjs a-1.json,a-2.json b-1.json,b-2.json
const fs = require('node:fs');
const median = values => {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : NaN;
};
const metrics = {
  'startup ms': r => r.startup.mainEntryToFirstTerminalTextMs,
  'input median ms': r => median(r.inputLatencyMs),
  'one pane MiB': r => r.onePane.privateMiB,
  'four panes MiB': r => r.fourPanes.privateMiB,
  'eight panes MiB': r => r.eightPanes.privateMiB,
  'one pane idle CPU %': r => r.onePane.cpuPctOfOneCore,
  'minimized CPU %': r => r.minimized.cpuPctOfOneCore,
  'burst ms': r => r.burst.result.elapsedMs,
  'burst frame gap ms': r => r.burst.result.largestFrameGapMs,
  'burst messages': r => r.burst.ipc['term:data'],
  'churn growth MiB': r => r.churn.privateDeltaMiB,
  'restore ms': r => r.workspace.result.restoreMs,
  '30 switches ms': r => r.workspace.result.switchBatchToFrameMs,
  'settled MiB': r => r.cleanup.privateMiB,
  'surviving shells': r => r.cleanup.survivingClosedShells,
  'idle IPC': r => Object.keys(r.onePane.ipc).length,
  'minimized IPC': r => Object.keys(r.minimized.ipc).length,
};
const groups = process.argv.slice(2).map(list => list.split(',').map(file => JSON.parse(fs.readFileSync(file, 'utf8'))));
for (const [name, read] of Object.entries(metrics)) {
  console.log(name.padEnd(22), groups.map(reports => (median(reports.map(read)) + ' [' + reports.map(read).join(', ') + ']').padEnd(44)).join(''));
}
