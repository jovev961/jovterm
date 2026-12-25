'use strict';

// Saved commands, snippets, and the form pattern shared by the library dialogs. A command block keeps
// a copy of its command in the layout. Permission to run when a workspace reopens is read only from the
// library entry, so a layout can never start a command by itself.
const commandIcons = { run: 'Play', ...spaceIcons, file: 'File', processes: 'Processes' };
const savedLimit = 64;

function savedId(value) {
  return typeof value === 'string' && /^[\w-]{1,80}$/.test(value) ? value : undefined;
}

function plainLine(value, limit) {
  return typeof value === 'string' && value.length <= limit && !/[\x00-\x1f\x7f]/.test(value) ? value.trim() : '';
}

function commandConfig(value) {
  const config = {
    id: savedId(value?.id),
    name: plainLine(value?.name, 48) || 'Command',
    icon: Object.hasOwn(commandIcons, value?.icon) ? value.icon : 'run',
    command: plainLine(value?.command, 2000),
    profile: Object.hasOwn(profileNames, value?.profile) ? value.profile : defaultShellProfile,
  };
  const directory = plainLine(value?.directory, 32767);
  if (directory) config.directory = directory;
  // A command on an SSH profile runs in the host's login shell; profile and folder then do not apply.
  const remote = sshRemote(value?.remote);
  if (remote) config.remote = remote;
  // A command in a Docker container on this PC, on one of its Docker contexts or on the SSH host: `docker exec`
  // with the container's shell.
  const container = commandContainer(value?.container, remote);
  if (container) config.container = container;
  return config;
}

// The container a saved command runs in: a container name or id, one of the listed shells and, never together
// with an SSH host, the Docker context whose engine has it.
function commandContainer(value, remote) {
  const id = typeof value?.id === 'string' ? value.id.trim() : '';
  if (!/^[a-z0-9][a-z0-9_.-]{0,127}$/i.test(id) || !containerShells.includes(value?.shell)) return undefined;
  return { id, name: id, shell: value.shell, ...(!remote && dockerContextName(value.context) ? { context: value.context } : {}) };
}

function commandContext(config) {
  if (config.container) {
    const engine = config.remote?.host || config.container.context;
    return executionContext('container', ((engine ? engine + '/' : '') + config.container.id).slice(0, 255));
  }
  return config.remote ? executionContext('ssh', config.remote.host) : executionContext('local');
}

// Entries keep fields this version does not know, so a later version can read them back.
function commandEntry(value) {
  const entry = { ...value, ...commandConfig(value), autorun: value?.autorun === true, project: savedId(value?.project) };
  if (!entry.remote || !sshRemote(value?.remote)) delete entry.remote;
  if (!commandContainer(value?.container)) delete entry.container;
  return entry.id && entry.command ? entry : null;
}

function snippetText(value) {
  if (typeof value !== 'string' || value.length > 8000) return '';
  const text = value.replace(/\r\n?/g, '\n').replace(/\n+$/, '');
  return text.trim() && !/[\x00-\x08\x0b-\x1f\x7f]/.test(text) ? text : '';
}

function snippetEntry(value) {
  const entry = { ...value, id: savedId(value?.id), name: plainLine(value?.name, 48), text: snippetText(value?.text), project: savedId(value?.project) };
  return entry.id && entry.name && entry.text ? entry : null;
}

// Without bracketed paste a shell runs every pasted line and treats tabs as completion.
function insertsSafely(text, bracketedPaste) {
  return bracketedPaste || !/[\n\t]/.test(text);
}

// Items linked to the current project come first. Items linked to another project stay out of the way.
function linkedEntries(values, project = currentProject()) {
  return [...values.filter(entry => project && entry.project === project.id), ...values.filter(entry => !entry.project)];
}

function launchCommand(entry) {
  const directory = entry.remote || entry.container ? undefined : entry.directory || projects.find(item => item.id === entry.project)?.directory || currentDirectory(active, entry.profile);
  const config = commandConfig({ ...entry, directory });
  const record = widgetRecord('command', config, commandContext(config));
  addWidget(active, record, undefined, undefined, { run: true });
}

function registerCommandWidget() {
  registerWidget('command', {
    label: 'Command Block', short: 'command', icon: 'run', terminal: true, contexts: ['local', 'ssh', 'container'],
    contextFor: commandContext,
    // Restoring picks up later edits to the saved command. Deleted commands keep the stored copy. The host and
    // the container stay the ones the block was opened on, which its saved context names; new blocks take the
    // library's.
    validate: value => {
      const saved = savedCommands.find(entry => entry.id === value?.id);
      return commandConfig({ ...value, ...saved, remote: value?.remote, container: value?.container });
    },
    create(environment) {
      const { id, command } = environment.record.config;
      if (!command) throw new Error('This block has no command to run.');
      const run = environment.initialData?.run === true || savedCommands.some(entry => entry.id === id && entry.autorun);
      return initializeTerminal({ ...environment, waiting: !run });
    },
    heading: ({ name, icon: symbol, container }) => [container ? name + ' · ' + container.name : name, symbol],
    launch: () => openCommands(),
  });
}

function useSnippet(entry, run) {
  const session = activeSession();
  if (session?.state !== 'running') return report('Focus a running terminal, then choose the snippet again.');
  if (!run && !insertsSafely(entry.text, session.term.modes.bracketedPasteMode)) {
    return report('This shell would run each line as it is inserted. Press ' + shortcutLabel('Ctrl+Enter') + ' to run the snippet instead.');
  }
  session.term.paste(entry.text);
  if (run) session.term.input('\r');
  session.term.focus();
}

function invalidField(control, message) {
  control.setCustomValidity(message);
  control.reportValidity();
  control.addEventListener('input', () => control.setCustomValidity(''), { once: true });
}

// Values chosen in a native picker clear earlier validation messages like typed ones.
function fillField(control, value) {
  control.value = value;
  control.dispatchEvent(new Event('input'));
}

// A library dialog pairs a list of saved entries with a form, like the SSH profile dialog.
function bindLibrary({ prefix, key, values, placeholder, detail, show, read, changed }) {
  const list = $(prefix + '-list');
  const name = $(prefix + '-name');
  const status = $(prefix + '-status');
  const select = entry => {
    list.value = entry?.id || '';
    $(prefix + '-delete').disabled = !entry?.id;
    status.textContent = '';
    name.value = entry?.name || '';
    show(entry);
  };
  list.onchange = () => select(values.find(entry => entry.id === list.value));
  $(prefix + '-new').onclick = () => { select(); name.focus(); };
  $(prefix + '-form').onsubmit = event => {
    event.preventDefault();
    for (const control of event.target.elements) control.setCustomValidity('');
    const existing = values.find(entry => entry.id === list.value);
    if (!name.value.trim()) return invalidField(name, 'Enter a name.');
    if (!existing && values.length >= savedLimit) return invalidField(name, 'Delete an entry first. You can save up to ' + savedLimit + '.');
    const entry = read({ ...existing, id: existing?.id || crypto.randomUUID(), name: name.value });
    if (!entry) return;
    try { saveNamed(values, key, entry); }
    catch (error) { return invalidField(name, 'Could not save. ' + error.message); }
    fillList(list, values, placeholder, detail);
    select(entry);
    status.textContent = 'Saved.';
    changed(entry);
  };
  $(prefix + '-delete').onclick = async () => {
    const entry = values.find(item => item.id === list.value);
    const kind = { commandBlocks: 'delete-command', snippets: 'delete-snippet', projects: 'delete-project', bookmarks: 'delete-bookmark' }[key];
    if (!entry || !await window.jov.confirm(kind, entry.name).catch(report) || !values.includes(entry)) return;
    list.value = entry.id;
    deleteNamed(values, key, list);
    changed(entry, true);
  };
  return entry => {
    fillList(list, values, placeholder, detail);
    select(entry);
    $(prefix + '-dialog').showModal();
    if (!entry) name.focus();
  };
}

function fillProjects(select, value) {
  fillList(select, projects, 'Any project');
  select.value = projects.some(item => item.id === value) ? value : '';
}

let openCommands;
let openSnippets;
// The entry's own host copy, kept when its SSH profile has since been deleted.
let commandHostKept;
// Docker contexts other than the CLI's current one, which is This PC. Run on lists them as `context:<name>`.
let commandContexts = [];
const contextChoice = 'context:';
const chosenContext = () => {
  const { value } = $('saved-command-host');
  return value.startsWith(contextChoice) ? value.slice(contextChoice.length) : undefined;
};

// Read once each time the dialog opens: the CLI lists its own settings, without reaching any engine.
async function readCommandContexts() {
  commandContexts = [];
  try {
    const rows = await window.jov.dockerContexts();
    commandContexts = rows.filter(row => row.name !== 'default' && !row.current).map(row => row.name);
  } catch {}
  addCommandContexts(chosenContext());
}

// Adds the contexts to Run on and leaves the choice as it is. `kept` is one to list even when the CLI does not.
function addCommandContexts(kept) {
  const select = $('saved-command-host');
  const { value } = select;
  const names = [...new Set([...commandContexts, ...(kept ? [kept] : [])])];
  select.querySelector('optgroup')?.remove();
  if (names.length) {
    const group = document.createElement('optgroup');
    group.label = 'Docker contexts';
    group.append(...names.map(name => new Option(name, contextChoice + name)));
    select.append(group);
  }
  select.value = value;
}

function fillCommandHosts(remote, context) {
  const select = $('saved-command-host');
  select.replaceChildren(new Option('This PC', ''));
  for (const profile of sshProfiles) {
    const choice = sshRemote(profile);
    if (choice) select.add(new Option(choice.name + ' (' + (choice.user ? choice.user + '@' : '') + choice.host + ')', choice.id));
  }
  commandHostKept = remote;
  if (remote && ![...select.options].some(option => option.value === remote.id)) select.add(new Option(remote.name + ' (saved copy)', remote.id));
  addCommandContexts(context);
  select.value = context ? contextChoice + context : remote?.id || '';
  showCommandHost();
}

// Shell and folder apply only on This PC; a host runs the command in the user's login shell there, and a
// container in the shell chosen for it.
function showCommandHost() {
  const away = Boolean($('saved-command-host').value) || Boolean($('saved-command-container').value.trim());
  $('saved-command-shell-row').hidden = away;
  $('saved-command-folder-row').hidden = away;
  $('saved-command-container-shell').disabled = !$('saved-command-container').value.trim();
  // A context reaches only an engine, so there is no host to run on without a container.
  $('saved-command-container').placeholder = chosenContext() ? 'Container on this context' : 'None: run on the host itself';
}

// Running containers on this PC or the chosen Docker context as suggestions, read when the field is first
// used. On an SSH host the name is typed, so the dialog never opens a connection.
let commandContainersRead = false;
async function suggestCommandContainers() {
  const list = $('saved-command-containers');
  const host = $('saved-command-host').value;
  const engine = chosenContext();
  if (host && !engine) return list.replaceChildren();
  if (commandContainersRead) return;
  commandContainersRead = true;
  list.replaceChildren();
  try {
    const rows = await window.jov.dockerContainers(engine ? { context: engine } : null);
    if ($('saved-command-host').value !== host) return;
    list.replaceChildren(...rows.filter(row => row.state === 'running' && row.name).slice(0, 200).map(row => new Option(row.image, row.name)));
  } catch {
    if ($('saved-command-host').value === host) commandContainersRead = false;
  }
}

function initCommands() {
  for (const [value, label] of Object.entries(commandIcons)) $('saved-command-icon').add(new Option(label, value));
  for (const [value, label] of Object.entries(profileNames)) $('saved-command-profile').add(new Option(label, value));
  const openLibrary = bindLibrary({
    prefix: 'saved-command', key: 'commandBlocks', values: savedCommands, placeholder: 'New command', detail: entry => entry.command,
    show(entry) {
      $('saved-command-text').value = entry?.command || '';
      $('saved-command-container').value = entry?.container?.id || '';
      $('saved-command-container-shell').value = entry?.container?.shell || 'sh';
      commandContainersRead = false;
      fillCommandHosts(entry?.remote, entry?.container?.context);
      $('saved-command-profile').value = entry?.profile || settings.profile;
      $('saved-command-folder').value = entry?.directory || '';
      $('saved-command-icon').value = entry?.icon || 'run';
      $('saved-command-bar').checked = !entry || !settings.widgetHidden.includes('command:' + entry.id);
      $('saved-command-autorun').checked = entry?.autorun === true;
      fillProjects($('saved-command-project'), entry?.project);
    },
    read(base) {
      const folder = $('saved-command-folder');
      const directory = unquotedPath(folder.value);
      if (directory && !/^(?:[a-z]:[\\/]|\\\\|\/)/i.test(directory)) {
        invalidField(folder, 'Enter a full path, or leave this empty.');
        return null;
      }
      const host = $('saved-command-host');
      const remote = sshRemote(sshProfiles.find(profile => profile.id === host.value)) ||
        (host.value && commandHostKept?.id === host.value ? commandHostKept : undefined);
      const field = $('saved-command-container');
      const engine = chosenContext();
      if (engine && !field.value.trim()) {
        invalidField(field, 'Enter the container to run in. A Docker context runs commands only in containers.');
        return null;
      }
      const container = field.value.trim() ? commandContainer({ id: field.value, shell: $('saved-command-container-shell').value, context: engine }, remote) : undefined;
      if (field.value.trim() && !container) {
        invalidField(field, 'Enter a container name of letters, digits, dots, dashes or underscores.');
        return null;
      }
      const entry = commandEntry({
        ...base, directory, command: $('saved-command-text').value, profile: $('saved-command-profile').value, icon: $('saved-command-icon').value,
        autorun: $('saved-command-autorun').checked, project: $('saved-command-project').value, remote, container,
      });
      if (entry && !container) delete entry.container;
      if (!entry) invalidField($('saved-command-text'), 'Enter a one-line command.');
      else if (!directory) delete entry.directory;
      return entry;
    },
    changed(entry, deleted) {
      const key = 'command:' + entry.id;
      if (deleted) settings.widgetOrder = settings.widgetOrder.filter(item => item !== key);
      hideWidgetType(key, !deleted && !$('saved-command-bar').checked);
    },
  });
  openCommands = entry => {
    readCommandContexts();
    openLibrary(entry);
  };
  $('saved-command-host').onchange = () => {
    commandContainersRead = false;
    showCommandHost();
    if (document.activeElement === $('saved-command-container')) suggestCommandContainers();
  };
  for (const shell of containerShells) $('saved-command-container-shell').add(new Option(shell, shell));
  $('saved-command-container').oninput = () => showCommandHost();
  $('saved-command-container').onfocus = () => suggestCommandContainers();
  $('saved-command-browse').onclick = async () => {
    try {
      const directory = await window.jov.pickFolder(unquotedPath($('saved-command-folder').value) || currentDirectory());
      if (directory) fillField($('saved-command-folder'), directory);
    } catch (error) { report(error); }
  };
  openSnippets = bindLibrary({
    prefix: 'snippet', key: 'snippets', values: snippets, placeholder: 'New snippet', detail: entry => entry.text.split('\n')[0],
    show(entry) {
      $('snippet-text').value = entry?.text || '';
      fillProjects($('snippet-project'), entry?.project);
    },
    read(base) {
      const entry = snippetEntry({ ...base, text: $('snippet-text').value, project: $('snippet-project').value });
      if (!entry) invalidField($('snippet-text'), 'Enter text without control characters.');
      return entry;
    },
    changed() {},
  });
}
