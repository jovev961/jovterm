'use strict';

// The Git block's Log view: filters, a virtualized commit list with the graph (git-graph.js), and a
// details pane with the commit's message, its changed files and a read-only diff. Commit actions run
// through the Git service and refresh the block. Nothing is read until the view is first shown.

const gitLogRow = 24;
const gitLogPage = 500;
const gitLogLimit = 10000;
const gitLogLane = 12;
const gitLogDates = [['', 'Any date'], ['1', 'Last 24 hours'], ['7', 'Last 7 days'], ['30', 'Last 30 days'], ['365', 'Last year']];
const gitFileStates = { A: 'added', D: 'deleted', R: 'renamed', C: 'added', M: 'modified', T: 'modified', U: 'conflict' };
const gitResetModes = [
  ['mixed', 'Mixed', 'Keeps your files; changes since the commit become unstaged.'],
  ['soft', 'Soft', 'Keeps your files and stages the changes since the commit.'],
  ['keep', 'Keep', 'Updates files that differ, and stops if that would lose local changes.'],
  ['hard', 'Hard', 'Discards uncommitted changes to tracked files and resets them to the commit.'],
];

// A commit's changed files and a read-only diff of the chosen one, shared by the Log and Stashes
// views. `set` takes groups of files, each read against its own side (`against` of
// git:revision-versions); `describe(file, versions, source)` names both sides of the diff and says
// whether the file can be opened. Replies for an older choice are dropped.
function gitCommitFiles({ pane, id, api, root, config, layoutChanged, live, describe, onBack, onOpen }) {
  const list = uiElement('div', 'git-log-files');
  list.tabIndex = 0;
  list.setAttribute('role', 'listbox');
  list.setAttribute('aria-label', 'Changed files');
  const diffView = gitDiffView({ config, onOpenFile: () => open(), onStep: direction => step(direction), onChange: () => layoutChanged() });
  diffView.element.classList.add('git-log-diff');
  let source;
  let entries = [];
  let index = -1;
  let ticket = 0;

  // `prefer` names the file to select first (the followed file in a history, for instance).
  function set(next, empty, prefer) {
    const kept = source?.hash === next.hash ? entries[index] : undefined;
    source = next;
    entries = [];
    const nodes = [];
    const labelled = next.groups.filter(group => group.files.length).length > 1;
    for (const group of next.groups) {
      if (labelled && group.files.length) nodes.push(uiElement('div', 'git-log-file-group', group.label));
      for (const file of group.files.slice(0, 2000)) {
        const position = entries.length;
        entries.push({ ...file, against: group.against });
        const node = uiElement('div', 'git-log-file');
        const state = gitFileStates[file.status] || 'modified';
        node.dataset.state = group.state || state;
        node.dataset.index = position;
        node.id = pane.dataset.id + '-' + id + '-file-' + position;
        node.setAttribute('role', 'option');
        const slash = file.path.lastIndexOf('/');
        const name = file.path.slice(slash + 1);
        node.append(fileIcon({ name }), uiElement('span', 'git-name', name), uiElement('span', 'git-folder', file.orig ? 'from ' + file.orig : slash < 0 ? '' : file.path.slice(0, slash)));
        const stateName = gitStateNames[group.state || state];
        node.title = file.path + ' · ' + stateName;
        node.setAttribute('aria-label', file.path + ', ' + stateName);
        node.onclick = () => { list.focus(); choose(position, true); };
        node.ondblclick = () => open();
        nodes.push(node);
      }
    }
    if (!entries.length) nodes.push(uiElement('p', 'git-log-empty', empty));
    list.replaceChildren(...nodes);
    let found = kept ? entries.findIndex(entry => entry.path === kept.path && entry.against === kept.against) : -1;
    if (found < 0 && prefer) found = entries.findIndex(entry => entry.path === prefer || entry.orig === prefer);
    choose(found >= 0 ? found : entries.length ? 0 : -1, found >= 0);
  }

  function clear() {
    source = undefined;
    entries = [];
    index = -1;
    ticket++;
    list.replaceChildren();
    list.removeAttribute('aria-activedescendant');
    diffView.clear({ title: '' });
  }

  function choose(next, reveal) {
    index = next;
    let current;
    for (const node of list.querySelectorAll('.git-log-file')) {
      const on = Number(node.dataset.index) === index;
      node.classList.toggle('selected', on);
      node.setAttribute('aria-selected', String(on));
      if (on) current = node;
    }
    if (current) {
      list.setAttribute('aria-activedescendant', current.id);
      if (reveal) current.scrollIntoView({ block: 'nearest' });
    } else list.removeAttribute('aria-activedescendant');
    load();
  }

  function step(direction) {
    const next = index + direction;
    if (source && next >= 0 && next < entries.length) choose(next, true);
  }

  async function load() {
    const mine = ++ticket;
    const file = entries[index];
    if (!file) { diffView.clear({ symbol: 'file', title: 'Select a file', detail: entries.length ? 'Choose a file to see its changes.' : '' }); return; }
    diffView.clear({ symbol: 'refresh', tone: 'loading', title: 'Comparing…', detail: file.path });
    try {
      const versions = await api.gitRevisionVersions(root(), { hash: source.hash, path: file.path, orig: file.orig, against: file.against });
      if (mine !== ticket || !live()) return;
      if (versions.binary) { diffView.clear({ symbol: 'file', title: 'Binary file', detail: file.path + ' changed, but it is not text.' }); return; }
      if (versions.tooLarge) { diffView.clear({ symbol: 'file', title: 'Too large to compare', detail: 'Files over 2 MiB are not compared here.' }); return; }
      const name = file.path.slice(file.path.lastIndexOf('/') + 1);
      diffView.show({ path: file.path, name, base: versions.base ?? '', work: versions.work ?? '', ...describe(file, versions, source) });
    } catch (error) {
      if (mine !== ticket || !live()) return;
      diffView.clear({ symbol: 'warning', tone: 'error', title: 'Could not compare this file', detail: errorText(error) });
    }
  }

  function open() {
    const file = entries[index];
    if (file) onOpen?.(file);
  }

  list.onkeydown = event => {
    if (blockShortcut(event, 'git')) return;
    const key = event.key;
    if (key === 'ArrowDown') step(1);
    else if (key === 'ArrowUp') step(-1);
    else if (key === 'Enter') diffView.focus();
    else if (key === 'Escape' || key === 'ArrowLeft') onBack();
    else return;
    event.preventDefault();
  };

  return {
    list, diffView, set, clear, step, open,
    focus() { list.focus(); if (index < 0 && entries.length) choose(0, true); },
    get file() { return entries[index]; },
    resume() { diffView.resume(); },
    suspend() { ticket++; diffView.suspend(); },
  };
}

function gitLogView(host) {
  const { pane, config, api } = host;
  const element = uiElement('div', 'git-log');
  element.hidden = true;

  // Filters: text or hash, branch, author, date and path.
  const filters = uiElement('div', 'git-log-filters');
  const field = (name, label, placeholder, width) => {
    const input = uiElement('input', 'git-log-filter');
    input.type = 'search';
    input.name = name;
    input.placeholder = placeholder;
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.setAttribute('aria-label', label);
    if (width) input.style.flexBasis = width;
    input.addEventListener('input', () => queueLoad());
    input.addEventListener('keydown', event => {
      if (event.key === 'Enter') { event.preventDefault(); clearTimeout(loadTimer); load(true); }
      else if (event.key === 'ArrowDown') { event.preventDefault(); viewport.focus(); choose(Math.max(0, selected), true); }
    });
    return input;
  };
  const search = field('log-text', 'Search commit messages or a hash', 'Text or hash', '');
  search.classList.add('git-log-search');
  const scope = uiSelect('Branch', [['HEAD', 'Current branch'], ['all', 'All branches']], 'HEAD', () => { syncFollow(); load(true); });
  scope.classList.add('git-log-scope');
  const author = field('log-author', 'Author', 'Author', '');
  const dates = uiSelect('Date', gitLogDates, '', () => load(true));
  const pathFilter = field('log-path', 'Path inside the repository', 'Path', '');
  // File history: with one file and one branch, the list can follow the file across renames.
  const followButton = toolButton('history', 'Follow renames', () => {
    follow = !follow;
    syncFollow();
    load(true);
  }, false);
  followButton.classList.add('git-log-follow');
  pathFilter.addEventListener('input', () => syncFollow());
  filters.append(search, scope, author, dates, pathFilter, followButton);

  // Forms (New Branch, New Tag, Reset) open in a panel under the filters.
  const formPanel = uiElement('div', 'widget-panel git-log-form');
  formPanel.hidden = true;
  formPanel.setAttribute('role', 'group');
  formPanel.addEventListener('keydown', event => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    event.stopPropagation();
    closeForm(true);
  });

  const body = uiElement('div', 'git-log-main');
  const listColumn = uiElement('div', 'git-log-list');
  const viewport = uiElement('div', 'file-scroll git-log-scroll');
  viewport.tabIndex = 0;
  viewport.setAttribute('role', 'listbox');
  viewport.setAttribute('aria-label', 'Commits');
  const canvas = uiElement('div', 'file-canvas');
  viewport.append(canvas);
  const hover = glideHover(viewport, canvas, gitLogRow, () => commits.length);
  const listState = widgetState();
  listColumn.append(viewport, listState.element);

  const divider = uiElement('div', 'git-split');
  divider.tabIndex = 0;
  divider.setAttribute('role', 'separator');
  divider.setAttribute('aria-label', 'Resize commits and details');
  divider.setAttribute('aria-valuemin', '25');
  divider.setAttribute('aria-valuemax', '80');

  const details = uiElement('div', 'git-log-details');
  const info = uiElement('div', 'git-log-info');
  info.tabIndex = 0;
  info.setAttribute('aria-label', 'Commit details');
  const filesHead = uiElement('div', 'git-log-files-head');
  const detailState = widgetState();
  // The Log's diff keeps its own viewer choices, saved with the block.
  const changed = gitCommitFiles({
    pane, id: 'log', api, root: () => host.root(), config: config.logDiff, layoutChanged: () => host.layoutChanged(),
    live: () => !disposed && visible,
    onBack: () => viewport.focus(),
    onOpen: file => openFile(file),
    describe: (file, versions) => {
      const local = file.against === 'local';
      const parent = detail.parents[0]?.slice(0, 7);
      const before = file.orig || file.path;
      return {
        openable: local && versions.exists.work,
        baseLabel: local ? (versions.exists.base ? detail.short + ' · ' + before : 'Not in ' + detail.short) : versions.exists.base ? parent + ' · ' + before : 'New file · ' + file.path,
        workLabel: local ? (versions.exists.work ? 'Your version' : 'Deleted') : versions.exists.work ? detail.short + ' · ' + file.path : 'Deleted',
      };
    },
  });
  const files = changed.list;
  const diffView = changed.diffView;
  details.append(info, filesHead, files, detailState.element, diffView.element);
  body.append(listColumn, divider, details);
  element.append(filters, formPanel, body);

  const observer = new ResizeObserver(() => { arrange(); draw(); });
  const dateFormat = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
  const timeFormat = new Intl.DateTimeFormat(undefined, { hour: '2-digit', minute: '2-digit' });
  const fullDate = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });
  let commits = [];
  let graph = [];
  let graphState = gitGraphStart();
  let graphOn = true;
  let more = false;
  let loading = false;
  let ticket = 0;
  let loadTimer;
  let selected = -1;
  let selectedHash;
  let detail;
  let detailTicket = 0;
  let detailTimer;
  let against = 'parent';
  let refs;
  let visible = false;
  let disposed = false;
  let loaded = false;
  let stale = true;
  let signature = '';
  let stacked = false;
  let problem = '';
  let follow = false;
  // The details show a commit or branch chosen from outside the list (Show Diff with Working Tree,
  // Annotate); a reload keeps them until a row is chosen.
  let pinned = false;
  let compareName = '';
  let focusPath = '';
  syncFollow();

  function request() {
    const days = Number(dates.value);
    const since = days ? new Date(Date.now() - days * 86400000).toISOString().slice(0, 10) : '';
    const path = pathFilter.value.trim().replace(/^[\\/]+/, '');
    return { scope: scope.value, text: search.value.trim(), author: author.value.trim(), since, path, follow: following(path) };
  }

  function following(path) { return follow && Boolean(path) && scope.value !== 'all'; }

  function syncFollow() {
    const path = pathFilter.value.trim();
    followButton.hidden = !path || scope.value === 'all';
    followButton.setAttribute('aria-pressed', String(following(path)));
  }

  function queueLoad() {
    clearTimeout(loadTimer);
    loadTimer = setTimeout(() => load(true), 250);
  }

  // Loads the first page again (reset) or the next one. Replies from older requests are dropped.
  async function load(reset) {
    if (!visible || !host.root()) return;
    if (!reset && (loading || !more || commits.length >= gitLogLimit)) return;
    clearTimeout(loadTimer);
    const current = request();
    const mine = reset ? ++ticket : ticket;
    loading = true;
    if (reset && !commits.length) listState.show({ symbol: 'refresh', tone: 'loading', title: 'Reading history…' });
    try {
      const page = await api.gitLog(host.root(), { ...current, count: gitLogPage, skip: reset ? 0 : commits.length });
      if (mine !== ticket || disposed || !visible) return;
      problem = '';
      if (reset) {
        commits = [];
        graph = [];
        graphState = gitGraphStart();
        graphOn = !current.text && !current.author && !current.since && !current.follow;
        element.classList.toggle('no-graph', !graphOn);
      }
      const seen = new Set(commits.map(commit => commit.hash));
      const fresh = page.commits.filter(commit => !seen.has(commit.hash)).slice(0, gitLogLimit - commits.length);
      commits = commits.concat(fresh);
      if (graphOn) graph = graph.concat(gitGraphAppend(graphState, fresh));
      more = page.more && commits.length < gitLogLimit;
      loaded = true;
      stale = false;
      canvas.style.height = commits.length * gitLogRow + 'px';
      hover.refresh();
      if (reset) {
        const keep = compareName ? -1 : commits.findIndex(commit => commit.hash === selectedHash);
        if (keep >= 0) pinned = false;
        selected = keep >= 0 ? keep : pinned ? -1 : commits.length ? 0 : -1;
        // The kept selection stays in view; otherwise the list starts at the top.
        const top = Math.max(0, selected) * gitLogRow;
        if (keep < 0) viewport.scrollTop = 0;
        else if (top < viewport.scrollTop || top + gitLogRow > viewport.scrollTop + viewport.clientHeight) viewport.scrollTop = Math.max(0, top - viewport.clientHeight / 2);
      }
      if (!commits.length) {
        const filtered = Object.entries(current).some(([key, value]) => key !== 'follow' && value && value !== 'HEAD');
        listState.show(filtered
          ? { symbol: 'search', title: 'No matching commits', detail: 'Change or clear the filters.', actions: [button('Clear Filters', () => clearFilters())] }
          : { symbol: 'branch', title: 'No commits yet', detail: 'Commits appear here once you make the first one.' });
      } else listState.hide();
      announce();
      draw();
      if (reset && !pinned) queueDetails(true);
    } catch (error) {
      if (mine !== ticket || disposed) return;
      problem = errorText(error);
      commits = [];
      graph = [];
      canvas.style.height = '0px';
      hover.refresh();
      canvas.replaceChildren();
      listState.show({ symbol: 'warning', tone: 'error', title: 'Could not read history', detail: problem, actions: [button('Try Again', () => load(true))] });
      showDetailState({ symbol: 'branch', title: 'No commit selected' });
    } finally {
      if (mine === ticket) loading = false;
    }
  }

  function announce() {
    const count = commits.length;
    viewport.setAttribute('aria-label', count ? 'Commits (' + count + (more ? '+' : '') + ')' : 'No commits');
    if (commits.length >= gitLogLimit) host.status('Showing the first ' + gitLogLimit.toLocaleString() + ' commits. Use the filters to narrow the history.', 'info');
    else host.status(count + (more ? '+' : '') + (count === 1 ? ' commit' : ' commits'), 'quiet');
  }

  function clearFilters() {
    search.value = author.value = pathFilter.value = '';
    scope.value = 'HEAD';
    dates.value = '';
    follow = false;
    syncFollow();
    load(true);
  }

  // Branch choices for the filter and names for the New Branch and New Tag checks.
  async function loadRefs() {
    try {
      const next = await api.gitBranches(host.root());
      if (disposed) return;
      refs = next;
      const chosen = scope.value;
      const options = [['HEAD', 'Current branch'], ['all', 'All branches'],
        ...next.local.map(branch => [branch.name, branch.name]), ...next.remote.map(branch => [branch.name, branch.name])];
      scope.replaceChildren(...options.slice(0, 400).map(([value, text]) => new Option(text, value)));
      scope.value = options.some(([value]) => value === chosen) ? chosen : 'HEAD';
      if (scope.value !== chosen) load(true);
    } catch {}
  }

  function arrange() {
    const next = element.clientWidth > 0 && element.clientWidth < 640;
    if (next !== stacked) {
      stacked = next;
      body.classList.toggle('stacked', stacked);
      divider.setAttribute('aria-orientation', stacked ? 'horizontal' : 'vertical');
    }
    listColumn.style.flexBasis = config.logSplit + '%';
    divider.setAttribute('aria-valuenow', String(config.logSplit));
  }

  function resize(value) {
    config.logSplit = Math.max(25, Math.min(80, Math.round(value)));
    arrange();
    draw();
    host.layoutChanged();
  }

  function formatDate(time) {
    const date = new Date(time);
    const now = new Date();
    if (date.toDateString() === now.toDateString()) return 'Today ' + timeFormat.format(date);
    return dateFormat.format(date);
  }

  function refChips(list) {
    const chips = [];
    for (const ref of list) {
      if (ref.kind === 'head') continue;
      const chip = uiElement('span', 'git-ref', ref.name);
      chip.dataset.kind = ref.kind;
      if (ref.current) chip.dataset.current = '';
      chip.title = { local: 'Branch ', remote: 'Remote branch ', tag: 'Tag ' }[ref.kind] + ref.name;
      chips.push(chip);
    }
    if (list.some(ref => ref.kind === 'head')) {
      const chip = uiElement('span', 'git-ref', 'HEAD');
      chip.dataset.kind = 'head';
      chip.title = 'Detached HEAD';
      chips.unshift(chip);
    }
    return chips;
  }

  const svgNs = 'http://www.w3.org/2000/svg';
  const laneX = lane => gitLogLane / 2 + 2 + Math.min(lane, gitGraphLaneCap - 1) * gitLogLane;

  function graphCell(row, width) {
    const svg = document.createElementNS(svgNs, 'svg');
    svg.setAttribute('class', 'git-graph');
    svg.setAttribute('width', String(width));
    svg.setAttribute('height', String(gitLogRow));
    svg.setAttribute('aria-hidden', 'true');
    const middle = gitLogRow / 2;
    for (const line of row.lines) {
      if (line.from >= gitGraphLaneCap && line.to >= gitGraphLaneCap) continue;
      const segment = document.createElementNS(svgNs, 'line');
      const top = line.half === 'top';
      segment.setAttribute('x1', String(laneX(line.from)));
      segment.setAttribute('y1', String(top ? 0 : middle));
      segment.setAttribute('x2', String(laneX(line.to)));
      segment.setAttribute('y2', String(top ? middle : gitLogRow));
      segment.setAttribute('class', 'g' + line.color);
      svg.append(segment);
    }
    const dot = document.createElementNS(svgNs, 'circle');
    dot.setAttribute('cx', String(laneX(row.lane)));
    dot.setAttribute('cy', String(middle));
    dot.setAttribute('r', row.merge ? '3' : '3.5');
    dot.setAttribute('class', 'g' + row.color + (row.merge ? ' merge' : ''));
    svg.append(dot);
    return svg;
  }

  function draw() {
    if (!visible || element.hidden) return;
    const start = Math.max(0, Math.floor(viewport.scrollTop / gitLogRow) - 5);
    const end = Math.min(commits.length, start + Math.ceil(viewport.clientHeight / gitLogRow) + 11);
    let lanes = 1;
    if (graphOn) for (let index = start; index < end; index++) lanes = Math.max(lanes, Math.min(graph[index]?.width || 1, gitGraphLaneCap));
    const width = lanes * gitLogLane + 4;
    const fragment = document.createDocumentFragment();
    for (let index = start; index < end; index++) {
      const commit = commits[index];
      const node = uiElement('div', 'file-row git-log-row');
      node.style.top = index * gitLogRow + 'px';
      node.dataset.index = index;
      node.id = pane.dataset.id + '-log-' + index;
      node.setAttribute('role', 'option');
      node.setAttribute('aria-label', commit.subject + ', ' + commit.author + ', ' + fullDate.format(commit.date) + ', ' + commit.short);
      if (graphOn && graph[index]) node.append(graphCell(graph[index], width));
      const subject = uiElement('span', 'git-log-subject');
      subject.append(...refChips(commit.refs), uiElement('span', 'git-log-text', commit.subject));
      subject.title = commit.subject;
      const who = uiElement('span', 'git-log-author', commit.author);
      who.title = commit.author + (commit.email ? ' <' + commit.email + '>' : '');
      const when = uiElement('span', 'git-log-date', formatDate(commit.date));
      when.title = fullDate.format(commit.date);
      node.append(subject, who, when, uiElement('span', 'git-log-hash mono', commit.short));
      node.onclick = () => { viewport.focus(); choose(index); };
      node.oncontextmenu = event => {
        event.preventDefault();
        event.stopPropagation();
        viewport.focus();
        choose(index);
        actions(event.clientX, event.clientY, commit);
      };
      fragment.append(node);
    }
    canvas.replaceChildren(fragment);
    paintSelection();
    // The next page loads as the list nears its end.
    if (more && !loading && end >= commits.length - 100) load(false);
  }

  function paintSelection() {
    let current;
    for (const node of canvas.children) {
      const on = Number(node.dataset.index) === selected;
      node.classList.toggle('selected', on);
      node.setAttribute('aria-selected', String(on));
      if (on) current = node.id;
    }
    if (current) viewport.setAttribute('aria-activedescendant', current);
    else viewport.removeAttribute('aria-activedescendant');
  }

  function choose(index, reveal = false) {
    if (!commits.length) return;
    unpin();
    selected = Math.max(0, Math.min(commits.length - 1, index));
    const top = selected * gitLogRow;
    if (reveal && (top < viewport.scrollTop || top + gitLogRow > viewport.scrollTop + viewport.clientHeight)) {
      viewport.scrollTop = top < viewport.scrollTop ? top : top + gitLogRow - viewport.clientHeight;
      draw();
    } else paintSelection();
    queueDetails();
  }

  function queueDetails(force = false) {
    const commit = commits[selected];
    if (!force && commit?.hash === selectedHash && detail?.against === against) return;
    if (commit?.hash !== selectedHash) against = 'parent';
    selectedHash = commit?.hash;
    clearTimeout(detailTimer);
    detailTimer = setTimeout(() => loadDetails(), force ? 0 : 80);
  }

  function unpin() {
    pinned = false;
    compareName = '';
    focusPath = '';
  }

  function showDetailState(options) {
    detail = undefined;
    info.replaceChildren();
    filesHead.replaceChildren();
    changed.clear();
    info.hidden = filesHead.hidden = files.hidden = true;
    diffView.element.hidden = true;
    detailState.show(options);
  }

  async function loadDetails() {
    const mine = ++detailTicket;
    const hash = selectedHash;
    if (!hash) { showDetailState({ symbol: 'branch', title: 'No commit selected', detail: commits.length ? 'Choose a commit to see its changes.' : '' }); return; }
    if (detail?.hash !== hash) showDetailState({ symbol: 'refresh', tone: 'loading', title: 'Reading commit…' });
    try {
      const next = await api.gitCommitDetails(host.root(), { hash, against });
      if (mine !== detailTicket || disposed || !visible) return;
      detail = next;
      renderDetails();
    } catch (error) {
      if (mine !== detailTicket || disposed) return;
      showDetailState({ symbol: 'warning', tone: 'error', title: 'Could not read this commit', detail: errorText(error) });
    }
  }

  function renderDetails() {
    detailState.hide();
    info.hidden = filesHead.hidden = files.hidden = false;
    diffView.element.hidden = false;
    const [subject, ...rest] = detail.message.split('\n');
    const heading = uiElement('div', 'git-log-title');
    heading.append(...refChips(detail.refs), uiElement('strong', '', subject));
    const message = rest.join('\n').trim();
    const meta = uiElement('div', 'git-log-meta');
    const hash = button(detail.short, () => copy(detail.hash, 'hash'), 'Copy hash ' + detail.hash);
    hash.className = 'git-log-link mono';
    meta.append(hash, uiElement('span', '', detail.author + ' · ' + fullDate.format(detail.date)));
    if (detail.committer !== detail.author || Math.abs(detail.committerDate - detail.date) > 60000) {
      meta.append(uiElement('span', 'git-log-muted', 'Committed by ' + detail.committer + ' · ' + fullDate.format(detail.committerDate)));
    }
    if (detail.parents.length) {
      const parents = uiElement('span', 'git-log-muted', detail.parents.length > 1 ? 'Parents ' : 'Parent ');
      for (const parent of detail.parents) {
        const link = button(parent.slice(0, 7), () => selectHash(parent), 'Select parent ' + parent);
        link.className = 'git-log-link mono';
        parents.append(link, ' ');
      }
      meta.append(parents);
    }
    info.replaceChildren(heading, meta);
    if (message) info.append(uiElement('pre', 'git-log-body', message));
    const count = detail.files.length;
    const summary = against === 'local'
      ? 'Changes between ' + (compareName ? compareName + ' (' + detail.short + ')' : detail.short) + ' and your files · ' + (count === 1 ? '1 file' : count + ' files')
      : (count === 1 ? '1 file changed' : count + ' files changed') + (detail.parents.length > 1 ? ' (against the first parent)' : '');
    filesHead.replaceChildren(uiElement('span', '', summary + (detail.truncated ? ' · list shortened' : '')));
    if (against === 'local') filesHead.append(button('Back to Commit', () => { against = 'parent'; compareName = ''; loadDetails(); }));
    renderFiles();
  }

  function renderFiles() {
    const prefer = focusPath || (detail.hash === commits[selected]?.hash ? commits[selected].file?.path : '') || pathFilter.value.trim().replace(/^[\\/]+/, '');
    changed.set({ hash: detail.hash, groups: [{ against, files: detail.files }] }, against === 'local' ? 'Your files match ' + (compareName || 'this commit') + '.' : 'This commit changes no files.', prefer);
  }

  function openFile(file = changed.file) {
    if (!file || file.against !== 'local' || file.status === 'D') return;
    const root = host.root();
    const name = file.path.slice(file.path.lastIndexOf('/') + 1);
    // Over SSH the root is `ssh://<key><path>`; File Viewer opens the path on that host.
    if (host.sshHost) dispatchWidgetCommand('git', host.tab, 'preview.open', { path: root.slice(gitRemotePrefix(host.sshHost).length).replace(/\/+$/, '') + '/' + file.path, name, remote: host.sshHost });
    else dispatchWidgetCommand('git', host.tab, 'preview.open', { path: root.replace(/[\\/]$/, '') + pathSeparator + file.path.replaceAll('/', pathSeparator), name });
  }

  function selectHash(hash) {
    const index = commits.findIndex(commit => commit.hash === hash);
    if (index >= 0) { choose(index, true); return; }
    // The parent is past the loaded history or hidden by the filters: show it without moving the list.
    unpin();
    pinned = true;
    selectedHash = hash;
    selected = -1;
    against = 'parent';
    paintSelection();
    if (visible && !element.hidden) loadDetails();
  }

  // Working tree against a branch, tag or commit, optionally with one file chosen.
  function compareRef(ref, file = '') {
    unpin();
    pinned = true;
    compareName = ref;
    focusPath = file;
    selectedHash = ref;
    selected = -1;
    against = 'local';
    paintSelection();
    if (visible && !element.hidden) loadDetails();
  }

  function copy(text, what) {
    window.jov.writeClipboard(text);
    host.status('Copied the ' + what + ' ' + text.slice(0, 12) + (text.length > 12 ? '…' : '') + '.', 'info');
  }

  // Commit actions. Each saves pending edits first and reports in the block's status line.
  function actions(x, y, commit) {
    if (!commit || !host.root()) return;
    const menu = [];
    const add = (symbol, label, action) => menu.push(actionRow(symbol, label, action));
    const merge = commit.parents.length > 1;
    const busy = host.busy();
    add('stack', 'Copy Hash', () => copy(commit.hash, 'hash'));
    add('branch', 'Checkout Revision', () => checkout(commit));
    add('plus', 'New Branch…', () => newBranch(commit));
    add('tag', 'New Tag…', () => newTag(commit));
    add('merge', 'Cherry-pick', () => cherryPick(commit));
    add('undo', 'Revert Commit', () => revert(commit));
    add('back', 'Reset Current Branch to Here…', () => reset(commit));
    add('edit', 'Interactively Rebase from Here…', () => host.rebase({ from: commit.hash }));
    const head = commit.hash === host.snapshot()?.oid && Boolean(host.snapshot()?.branch);
    if (head) add('undo', 'Undo Commit…', () => host.undoCommit(commit));
    add('compare', 'Compare with Local', () => compareLocal(commit));
    // Tags on this commit: push to the default remote, or delete here or there.
    for (const ref of commit.refs.filter(item => item.kind === 'tag').slice(0, 5)) {
      add('push', 'Push Tag ' + ref.name, () => host.remote('Pushing ' + ref.name, op => api.gitTagPush(host.root(), op, { name: ref.name, hooks: config.hooks }), result => 'Pushed the tag ' + ref.name + ' to ' + result.remote + '.'));
      add('close', 'Delete Tag ' + ref.name + '…', () => deleteTag(ref.name));
      add('close', 'Delete Tag ' + ref.name + ' on Remote…', () => host.remote('Deleting ' + ref.name, op => api.gitTagDelete(host.root(), op, { name: ref.name, remote: true }), done => (done ? 'Deleted the tag ' + ref.name + ' on the remote.' : '')));
    }
    for (const row of menu) {
      const label = row.textContent;
      if (busy && !/^Copy|^Compare/.test(label)) row.disabled = true;
      if (/^Push Tag|on Remote…$/.test(label) && refs && !refs.remotes?.length) { row.disabled = true; row.title = 'This repository has no remotes.'; }
      if (merge && /^Cherry|^Revert|^Interactively|^Undo/.test(label)) { row.disabled = true; row.title = 'Merge commits cannot be cherry-picked, reverted, rebased or undone here.'; }
      if (/^Undo/.test(label) && !commit.parents.length) { row.disabled = true; row.title = 'The first commit in a repository cannot be undone.'; }
      if (/^Interactively/.test(label) && !host.snapshot()?.branch) { row.disabled = true; row.title = 'Check out a branch first.'; }
      if (/^Interactively/.test(label) && host.sshHost) { row.disabled = true; row.title = 'Interactive rebase is not available over SSH yet.'; }
    }
    showMenu($('widget-menu'), menu, x, y);
  }

  const quote = commit => commit.short + ' “' + (commit.subject.length > 48 ? commit.subject.slice(0, 47) + '…' : commit.subject) + '”';

  async function checkout(commit) {
    if (!await host.saveEdits()) return;
    const result = await host.run(() => api.gitCheckout(host.root(), { kind: 'revision', name: commit.hash, hooks: config.hooks }));
    if (!result || result.result === 'cancelled') return;
    host.status(result.stashConflicts ? 'Checked out ' + commit.short + '. Your local changes conflict with it and are kept in the stash (see Stashes).'
      : 'Checked out ' + commit.short + ' (detached HEAD)' + (result.smart ? ', keeping local changes.' : '.'), result.stashConflicts ? 'error' : undefined);
  }

  async function integrate(commit, verb, call) {
    if (!await host.saveEdits()) return;
    const result = await host.run(() => call(host.root(), { hash: commit.hash, hooks: config.hooks }));
    if (!result) return;
    if (result.result === 'conflicts') host.status(verb + ' of ' + commit.short + ' stopped on conflicts. Resolve them, then Continue or Abort.', 'error');
    else host.status(verb === 'Cherry-pick' ? 'Cherry-picked ' + quote(commit) + '.' : 'Reverted ' + quote(commit) + '.');
  }

  const cherryPick = commit => integrate(commit, 'Cherry-pick', api.gitCherryPick);
  const revert = commit => integrate(commit, 'Revert', api.gitRevert);

  function compareLocal(commit) {
    const index = commits.indexOf(commit);
    if (index >= 0 && index !== selected) choose(index, true);
    unpin();
    against = 'local';
    selectedHash = commit.hash;
    queueDetails(true);
  }

  function openForm(options) {
    closeForm(false);
    const built = gitForm({ ...options, id: pane.dataset.id + '-log-form', onCancel: () => closeForm(true), onDone: () => closeForm(true) });
    formPanel.setAttribute('aria-label', options.title);
    formPanel.replaceChildren(built.element);
    formPanel.hidden = false;
    document.addEventListener('pointerdown', outsideForm, true);
    built.focus();
  }

  const outsideForm = event => { if (!formPanel.contains(event.target)) closeForm(false); };

  function closeForm(focus) {
    if (formPanel.hidden) return;
    formPanel.hidden = true;
    formPanel.replaceChildren();
    document.removeEventListener('pointerdown', outsideForm, true);
    if (focus) viewport.focus();
  }

  async function newBranch(commit) {
    if (!refs) await loadRefs();
    const names = new Set((refs?.local || []).map(branch => branch.name));
    const checkoutSwitch = uiSwitch('Checkout branch', true, () => {});
    openForm({
      title: 'New Branch', detail: 'From ' + quote(commit) + '.', label: 'Name', placeholder: 'feature/name', submit: 'Create', extra: [checkoutSwitch],
      check: value => {
        if (!value) return '';
        if (!gitBranchNameValid(value)) return 'Branch names cannot contain spaces, ~ ^ : ? * [ \\ or "..", start with "-" or end with "/", "." or ".lock".';
        return names.has(value) ? 'A branch named ' + value + ' already exists.' : '';
      },
      action: async name => {
        const switching = checkoutSwitch.input.checked;
        if (switching && !await host.saveEdits()) return false;
        const done = await host.attempt(() => api.gitBranchCreate(host.root(), { name, from: commit.hash, checkout: switching, hooks: config.hooks }));
        if (!done) return false;
        host.status((switching ? 'Created and checked out ' : 'Created ') + name + ' at ' + commit.short + '.');
        refs = undefined;
        return true;
      },
    });
  }

  async function deleteTag(name) {
    const done = await host.run(() => api.gitTagDelete(host.root(), null, { name }));
    if (done) { refs = undefined; host.status('Deleted the tag ' + name + '.'); }
  }

  async function newTag(commit) {
    if (!refs) await loadRefs();
    const tags = new Set(refs?.tags || []);
    const remotes = refs?.remotes || [];
    const push = uiSwitch(remotes.length === 1 ? 'Push to ' + remotes[0] : 'Push to the remote', false, () => {}, remotes.length ? '' : 'This repository has no remotes.');
    push.input.disabled = !remotes.length;
    const message = uiElement('textarea', 'git-log-tag-message mono');
    message.rows = 3;
    message.maxLength = 20000;
    message.placeholder = 'Optional: a message makes an annotated tag';
    message.setAttribute('aria-label', 'Tag message');
    openForm({
      title: 'New Tag', detail: 'On ' + quote(commit) + '.', label: 'Name', placeholder: 'v1.2.0', submit: 'Create Tag', extra: [message, push],
      check: value => {
        if (!value) return '';
        if (!gitBranchNameValid(value)) return 'Tag names cannot contain spaces, ~ ^ : ? * [ \\ or "..", start with "-" or end with "/", "." or ".lock".';
        return tags.has(value) ? 'A tag named ' + value + ' already exists.' : '';
      },
      action: async name => {
        const done = await host.attempt(() => api.gitTagCreate(host.root(), { name, hash: commit.hash, message: message.value }));
        if (!done) return false;
        host.status('Tagged ' + commit.short + ' as ' + name + '.');
        refs = undefined;
        if (push.input.checked) host.remote('Pushing ' + name, op => api.gitTagPush(host.root(), op, { name, hooks: config.hooks }), result => 'Tagged ' + commit.short + ' as ' + name + ' and pushed it to ' + result.remote + '.');
        return true;
      },
    });
  }

  function reset(commit) {
    const snapshot = host.snapshot();
    const target = snapshot?.branch || 'HEAD';
    const hint = uiElement('small', 'git-log-hint');
    const describe = value => { hint.textContent = gitResetModes.find(([mode]) => mode === value)[2]; };
    const mode = uiSelect('Reset mode', gitResetModes.map(([value, label]) => [value, label]), 'mixed', describe);
    describe('mixed');
    const row = uiSetting('Mode', mode);
    openForm({
      title: 'Reset Current Branch', detail: 'Moves ' + target + ' to ' + quote(commit) + '.', submit: 'Reset', extra: [row, hint],
      action: async () => {
        if (!await host.saveEdits()) return false;
        const result = await host.attempt(() => api.gitReset(host.root(), { hash: commit.hash, mode: mode.value }));
        if (!result) return false;
        if (result.result === 'cancelled') return false;
        host.status('Reset ' + (result.branch || 'HEAD') + ' to ' + result.short + ' (' + result.mode + ').');
        return true;
      },
    });
  }

  // Keyboard: arrows, Page keys, Home and End move; Enter goes to the files; Ctrl+C copies the hash.
  viewport.onscroll = () => draw();
  viewport.onkeydown = event => {
    if (blockShortcut(event, 'git')) return;
    const key = event.key;
    const page = Math.max(1, Math.floor(viewport.clientHeight / gitLogRow) - 1);
    if (key === 'ArrowDown') choose(selected + 1, true);
    else if (key === 'ArrowUp') choose(selected - 1, true);
    else if (key === 'PageDown') choose(selected + page, true);
    else if (key === 'PageUp') choose(selected - page, true);
    else if (key === 'Home') choose(0, true);
    else if (key === 'End') choose(commits.length - 1, true);
    else if (key === 'Enter') { if (!files.hidden) changed.focus(); }
    else if (primaryKey(event) && !event.shiftKey && !event.altKey && event.code === 'KeyC' && commits[selected]) copy(commits[selected].hash, 'hash');
    else if (key === 'ContextMenu' || (key === 'F10' && event.shiftKey)) {
      const box = (canvas.querySelector('.selected') || viewport).getBoundingClientRect();
      actions(box.left + 24, Math.min(box.bottom, innerHeight), commits[selected]);
    } else return;
    event.preventDefault();
  };
  // The change and file shortcuts (F7, Alt+Left and Alt+Right, F4) while the details have focus.
  details.addEventListener('keydown', event => {
    const action = blockShortcut(event, 'git');
    const direction = action?.startsWith('git.previous-') ? -1 : 1;
    if (action === 'git.previous-change' || action === 'git.next-change') {
      if (!diffView.step(direction)) changed.step(direction);
    } else if (action === 'git.previous-file' || action === 'git.next-file') changed.step(direction);
    else if (action === 'git.open-file') openFile();
    else return;
    event.preventDefault();
    event.stopPropagation();
  });
  divider.addEventListener('pointerdown', event => {
    if (event.button !== 0) return;
    event.preventDefault();
    divider.setPointerCapture(event.pointerId);
    const box = body.getBoundingClientRect();
    const move = moved => resize(stacked ? (moved.clientY - box.top) / box.height * 100 : (moved.clientX - box.left) / box.width * 100);
    divider.addEventListener('pointermove', move);
    divider.addEventListener('pointerup', () => divider.removeEventListener('pointermove', move), { once: true });
  });
  divider.addEventListener('keydown', event => {
    const back = stacked ? 'ArrowUp' : 'ArrowLeft';
    const forward = stacked ? 'ArrowDown' : 'ArrowRight';
    if (event.key === back || event.key === forward) resize(config.logSplit + (event.key === back ? -2 : 2));
    else if (event.key === 'Home' || event.key === 'End') resize(event.key === 'Home' ? 25 : 80);
    else return;
    event.preventDefault();
  });

  function start() {
    observer.observe(element);
    observer.observe(viewport);
    changed.resume();
    arrange();
  }

  function stop() {
    observer.disconnect();
    changed.suspend();
    hover.clear();
    clearTimeout(loadTimer);
    clearTimeout(detailTimer);
    ticket++;
    detailTicket++;
    loading = false;
    closeForm(false);
  }

  return {
    element,
    // The block calls sync after every status read. History reloads when HEAD, the branch or its
    // upstream moved, or when asked (Refresh, or after an action), and only while the Log shows.
    sync(snapshot, force = false) {
      const next = snapshot ? [snapshot.oid, snapshot.branch, snapshot.upstream, snapshot.ahead, snapshot.behind, snapshot.operation].join('|') : '';
      if (next !== signature || force) { signature = next; stale = true; refs = force ? undefined : refs; }
      if (!visible || element.hidden || !stale) return;
      stale = false;
      if (!refs) loadRefs();
      load(true);
    },
    show() {
      if (!element.hidden) return;
      element.hidden = false;
      if (visible) start();
      if (stale || !loaded) { stale = false; loadRefs(); load(true); if (pinned) loadDetails(); } else { announce(); draw(); if (pinned) loadDetails(); else if (!detail) queueDetails(true); }
    },
    hide() {
      if (element.hidden) return;
      element.hidden = true;
      if (visible) stop();
    },
    resume() {
      visible = true;
      if (!element.hidden) start();
    },
    suspend() {
      if (!visible) return;
      if (!element.hidden) stop();
      visible = false;
      stale = true;
    },
    dispose() {
      if (disposed) return;
      this.suspend();
      disposed = true;
    },
    focus() { (formPanel.hidden ? viewport : formPanel.querySelector('input, select, button') || viewport).focus(); },
    // Show History: one file's commits, following renames unless asked not to.
    showPath(path, { follow: followRenames = true } = {}) {
      closeForm(false);
      search.value = author.value = '';
      dates.value = '';
      if (scope.value === 'all') scope.value = 'HEAD';
      pathFilter.value = path;
      follow = followRenames;
      syncFollow();
      unpin();
      stale = true;
      if (visible && !element.hidden) { stale = false; load(true); }
    },
    select(hash) { selectHash(hash); },
    // The chosen commit, for Git: Interactive Rebase… from the palette.
    get selectedCommit() { return element.hidden ? undefined : commits[selected]; },
    compareRef(ref, file) { compareRef(ref, file); },
    get visible() { return !element.hidden; },
  };
}
