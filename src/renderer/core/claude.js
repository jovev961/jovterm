'use strict';

// Claude blocks: Claude Code in a terminal block of its own, in a project's folder or a workspace. JovTerm's New
// Claude Session dialog and Dockly on this computer (dockly.js) open them through `openClaude`. The block's
// layout keeps its session id and choices, never the conversation or the first message; main (claude-launch.js)
// checks every value again and resumes the conversation when the block runs again.
const claudeModels = { '': 'Default', opus: 'Opus', sonnet: 'Sonnet', haiku: 'Haiku', fable: 'Fable', opusplan: 'Opus plan mode' };
const claudeEfforts = { '': 'Default', low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max' };
const claudeModes = { manual: 'Ask before acting', acceptEdits: 'Accept edits', plan: 'Plan first', auto: 'Auto' };
const claudeModelPattern = /^[A-Za-z0-9][A-Za-z0-9._\-[\]]{0,59}$/;
const claudeIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// Blocks opened just now start at once, with their first message; restored ones wait for Resume.
const claudeStarts = new WeakMap();

function claudeConfig(value) {
  const source = value?.claude || {};
  const claude = { sessionId: claudeIdPattern.test(source.sessionId) ? source.sessionId : crypto.randomUUID() };
  if (typeof source.model === 'string' && claudeModelPattern.test(source.model)) claude.model = source.model;
  if (Object.hasOwn(claudeEfforts, source.effort) && source.effort) claude.effort = source.effort;
  if (Object.hasOwn(claudeModes, source.mode)) claude.mode = source.mode;
  const config = { name: plainLine(value?.name, 40) || 'Claude', claude };
  if (typeof value?.directory === 'string' && value.directory.length <= 32767 && !/[\x00-\x1f]/.test(value.directory)) config.directory = value.directory;
  return config;
}

function registerClaudeWidget() {
  registerWidget('claude', {
    label: 'Claude Code', short: 'claude', icon: 'claude', terminal: true, contexts: ['local'],
    contextFor: () => executionContext('local'),
    validate: claudeConfig,
    create(environment) {
      const start = claudeStarts.get(environment.record);
      claudeStarts.delete(environment.record);
      return initializeTerminal({ ...environment, waiting: !start, prompt: start?.prompt });
    },
    heading: ({ name }) => [name, 'claude'],
    launch: () => openClaudeDialog(),
  });
}

// The folder a workspace's Claude session starts in: its project's, else that of its focused terminal.
function claudeWorkspaceFolder(item) {
  const project = projects.find(entry => entry.id === item.project);
  if (project) return project.directory;
  const tab = item === space ? active : item.activeTab;
  return tab ? currentDirectory(tab) : undefined;
}

// Where a session may start: saved projects, then open workspaces that are not a project's own.
function claudeTargets() {
  const rows = projects.map(entry => ({ id: 'project:' + entry.id, kind: 'project', name: entry.name, folder: entry.directory, current: entry === currentProject() }));
  for (const item of spaces) {
    if (item.project && projects.some(entry => entry.id === item.project)) continue;
    rows.push({ id: 'workspace:' + item.id, kind: 'workspace', name: item.name, folder: claudeWorkspaceFolder(item) || '', current: item === space });
  }
  return rows;
}

// Opens a Claude block in a new tab of the target's workspace and returns its block id. `target` is an id from
// claudeTargets. Throws when the target is gone or no workspace can be opened.
function openClaude({ target, model, effort, mode, name, prompt } = {}) {
  const [kind, ref] = String(target || '').split(/:(.*)/s);
  let folder;
  if (kind === 'project') {
    const project = projects.find(entry => entry.id === ref);
    if (!project) throw new Error('This project no longer exists.');
    const live = spaces.find(item => item.project === project.id);
    if (live) enterSpace(live, () => {});
    else {
      if (spaces.length >= maxSpaces) throw new Error('Close a workspace before opening another.');
      const layout = workspaces.find(entry => entry.project === project.id);
      if (layout) openSavedSpace(layout);
      else enterSpace(createSpace({ name: project.name, icon: project.icon, color: project.color, project: project.id }), () => {});
      if (currentProject() !== project) throw new Error('The project\'s workspace could not be opened.');
    }
    folder = project.directory;
  } else if (kind === 'workspace') {
    const item = spaces.find(entry => entry.id === ref);
    if (!item) throw new Error('This workspace was closed.');
    folder = claudeWorkspaceFolder(item);
    enterSpace(item, () => {});
  } else throw new Error('Choose a project or workspace.');
  const config = claudeConfig({ name, directory: folder, claude: { model, effort, mode } });
  const record = widgetRecord('claude', config, executionContext('local'));
  claudeStarts.set(record, { prompt: typeof prompt === 'string' ? prompt.slice(0, 2000) : undefined });
  const tab = addTab({}, record, config.name);
  layoutChanged();
  return tab.current.dataset.id;
}

function openClaudeDialog(target) {
  const select = $('claude-target');
  const rows = claudeTargets();
  select.replaceChildren();
  for (const [kind, label] of [['project', 'Projects'], ['workspace', 'Open workspaces']]) {
    const options = rows.filter(row => row.kind === kind);
    if (!options.length) continue;
    const group = document.createElement('optgroup');
    group.label = label;
    for (const row of options) group.append(new Option(row.name + (row.current ? ' (current)' : ''), row.id));
    select.append(group);
  }
  select.value = target || rows.find(row => row.current && row.kind === 'project')?.id || rows.find(row => row.current)?.id || rows[0]?.id || '';
  const showFolder = () => { $('claude-folder').textContent = rows.find(row => row.id === select.value)?.folder || 'Your home folder'; };
  select.onchange = showFolder;
  showFolder();
  $('claude-name').value = '';
  $('claude-prompt').value = '';
  $('claude-status').textContent = '';
  $('claude-dialog').showModal();
  $('claude-prompt').focus();
}

function initClaude() {
  for (const [id, values] of [['claude-model', claudeModels], ['claude-effort', claudeEfforts], ['claude-mode', claudeModes]]) {
    for (const [value, label] of Object.entries(values)) $(id).add(new Option(label, value));
  }
  $('claude-form').onsubmit = event => {
    event.preventDefault();
    try {
      openClaude({
        target: $('claude-target').value, model: $('claude-model').value, effort: $('claude-effort').value, mode: $('claude-mode').value,
        name: $('claude-name').value || undefined, prompt: $('claude-prompt').value.trim() || undefined,
      });
      $('claude-dialog').close();
    } catch (error) {
      $('claude-status').textContent = error.message;
    }
  };
  // Enter sends from the first-message field, as in Claude Code; Shift+Enter starts a new line.
  $('claude-prompt').addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
      event.preventDefault();
      $('claude-form').requestSubmit();
    }
  });
}
