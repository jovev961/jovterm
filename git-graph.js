'use strict';

// Commit graph for the Git Log: lane layout from commits in log order (children before parents), each
// with its parent hashes. Layout is incremental, so every page of history continues the same lanes.
// Each row has the commit's lane, its color and the line segments in its upper and lower half, as
// lane positions: a top segment runs from the row's top edge to its middle, a bottom one from the
// middle to the bottom edge. Lanes close up when a line ends, so the graph stays narrow.

const gitGraphColors = 8;
// Lanes past this position are not drawn; the renderer folds them into the edge.
const gitGraphLaneCap = 24;

function gitGraphStart() {
  return { lanes: [], colors: [], next: 0 };
}

function gitGraphAppend(state, commits) {
  const rows = [];
  for (const commit of commits) {
    const { lanes, colors } = state;
    const hash = commit.hash;
    let lane = lanes.indexOf(hash);
    const fresh = lane < 0;
    if (fresh) {
      lane = lanes.length;
      lanes.push(hash);
      colors.push(state.next++ % gitGraphColors);
    }
    const color = colors[lane];
    const lines = [];
    // Upper half: lines waiting for this commit join it; the others pass straight down.
    for (let index = 0; index < lanes.length; index++) {
      if (fresh && index === lane) continue;
      lines.push({ half: 'top', from: index, to: lanes[index] === hash ? lane : index, color: colors[index] });
    }
    // Lower half: the first parent continues this lane, so branches meet at their common commit;
    // further parents join a lane already waiting for them or open a new one.
    const nextLanes = lanes.map(item => (item === hash ? null : item));
    const nextColors = colors.slice();
    const targets = [];
    (commit.parents || []).forEach((parent, position) => {
      let target = position === 0 ? -1 : nextLanes.indexOf(parent);
      if (position === 0) {
        target = lane;
        nextLanes[lane] = parent;
        nextColors[lane] = color;
      } else if (target < 0) {
        target = nextLanes.length;
        nextLanes.push(parent);
        nextColors.push(state.next++ % gitGraphColors);
      }
      if (!targets.includes(target)) targets.push(target);
    });
    const moved = [];
    const compact = [];
    const compactColors = [];
    nextLanes.forEach((item, index) => {
      if (item == null) return;
      moved[index] = compact.length;
      compact.push(item);
      compactColors.push(nextColors[index]);
    });
    for (let index = 0; index < lanes.length; index++) {
      if (lanes[index] !== hash) lines.push({ half: 'bottom', from: index, to: moved[index], color: colors[index] });
    }
    for (const target of targets) {
      lines.push({ half: 'bottom', from: lane, to: moved[target], color: target === lane ? color : nextColors[target] });
    }
    let width = lane + 1;
    for (const line of lines) width = Math.max(width, line.from + 1, line.to + 1);
    state.lanes = compact;
    state.colors = compactColors;
    rows.push({ lane, color, lines, width, merge: (commit.parents || []).length > 1 });
  }
  return rows;
}

if (typeof module === 'object' && module.exports) module.exports = { gitGraphStart, gitGraphAppend, gitGraphColors, gitGraphLaneCap };
