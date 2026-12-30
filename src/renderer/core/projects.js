'use strict';

// A project is a saved folder with its own live workspace. Workspaces store only the project id,
// so deleting a project leaves its workspace and shells alone.
const projectOpens = { terminal: 'Terminal', explorer: 'File Explorer', both: 'Terminal & File Explorer' };

function unquotedPath(value) {
  return value.trim().replace(/^"(.*)"$/, '$1');
}

function projectEntry(value) {
  const entry = {
    ...value, id: savedId(value?.id), name: plainLine(value?.name, 48),
    directory: savedFilePath(plainLine(value?.directory, 4096)),
    icon: Object.hasOwn(spaceIcons, value?.icon) ? value.icon : 'folder',
    color: Object.hasOwn(spaceColors, value?.color) ? value.color : 'accent',
    open: Object.hasOwn(projectOpens, value?.open) ? value.open : 'terminal',
  };
  // Versions and variables for its terminals (loadout.js). Without any, the project follows its own files.
  const environment = loadoutConfig(value?.environment);
  if (environment) entry.environment = environment;
  else delete entry.environment;
  return entry.id && entry.name && entry.directory ? entry : null;
}

function currentProject() {
  return projects.find(entry => entry.id === space?.project);
}

function projectExplorer(project) {
  return explorerRecord({ showHidden: true, directory: project.directory });
}

// The first tab of a new project workspace.
function startProject(project, what) {
  if (what === 'explorer') addTab({}, projectExplorer(project), 'Files');
  else {
    addTab({ directory: project.directory });
    if (what === 'both') addWidget(active, projectExplorer(project));
  }
}

function addToProject(project, what) {
  if (what !== 'explorer') addTerminal(active, undefined, { directory: project.directory });
  if (what !== 'terminal') addWidget(active, projectExplorer(project));
}

// `what` is an explicit choice from the project's menu. A plain click uses the project's setting, and
// only restores a workspace that has not been opened since launch, so it does not grow on every start.
function openProject(project, what) {
  const live = spaces.find(item => item.project === project.id);
  if (live) {
    const restoring = Boolean(live.pending);
    enterSpace(live);
    if (what !== 'switch' && (what || !restoring)) addToProject(project, what || project.open);
    return;
  }
  const layout = workspaces.find(entry => entry.project === project.id);
  if (layout) {
    openSavedSpace(layout);
    if (what && what !== 'switch' && currentProject() === project) addToProject(project, what);
    return;
  }
  if (spaces.length >= maxSpaces) return report('Close a workspace before opening another.');
  const created = createSpace({ name: project.name, icon: project.icon, color: project.color, project: project.id });
  enterSpace(created, () => startProject(project, what && what !== 'switch' ? what : project.open));
}

function projectOptions(project, x, y, source) {
  const rows = [];
  if (spaces.some(item => item.project === project.id)) rows.push(actionRow('right', 'Switch to Workspace', () => openProject(project, 'switch')));
  rows.push(
    actionRow('terminal', 'Open Terminal', () => openProject(project, 'terminal')),
    actionRow('folder', 'Open File Explorer', () => openProject(project, 'explorer')),
    actionRow('run', 'Start App…', () => openStartMenu(project, x, y), 'Its own start commands'),
    actionRow('claude', 'New Claude Session…', () => openClaudeDialog('project:' + project.id)),
    ...bookmarks.filter(entry => entry.project === project.id).map(entry => actionRow('link', 'Open ' + entry.name, () => openBookmark(entry), entry.url)),
    ...savedCommands.filter(entry => entry.project === project.id).map(entry => actionRow(entry.icon, 'Run ' + entry.name, () => {
      openProject(project, 'switch');
      if (currentProject() === project) launchCommand(entry);
    })),
    actionRow('loadout', 'Loadout…', () => openLoadout(project), 'Versions and variables'),
    actionRow('edit', 'Edit Project…', () => openProjects(project)),
  );
  showMenu($('project-options'), rows, x, y, source);
}

function renderProjectMenu() {
  const menu = $('project-menu');
  menu.replaceChildren();
  const rows = projects.map(project => {
    const row = document.createElement('div');
    row.className = 'project-row';
    const open = actionRow(project.icon, project.name, () => { menu.hidePopover(); openProject(project); }, project.directory);
    open.dataset.color = project.color;
    open.dataset.tooltip = project.directory;
    if (spaces.some(item => item.project === project.id)) open.dataset.live = '';
    if (project === currentProject()) open.setAttribute('aria-current', 'true');
    const options = iconButton('options', 'Options for ' + project.name, () => {
      const bounds = options.getBoundingClientRect();
      projectOptions(project, bounds.left, bounds.bottom, options);
    });
    row.oncontextmenu = event => { event.preventDefault(); projectOptions(project, event.clientX, event.clientY, options); };
    open.onkeydown = event => {
      if (event.key !== 'ContextMenu' && !(event.shiftKey && event.key === 'F10')) return;
      event.preventDefault();
      options.click();
    };
    row.append(open, options);
    return row;
  });
  group(menu, 'Projects', rows, 'Add a project folder to open it with one click.');
  menu.append(actionRow('plus', projects.length ? 'Add or Edit Projects…' : 'Add Project…', () => { menu.hidePopover(); openProjects(); }));
}

function openProjectMenu() {
  if (!$('project-menu').matches(':popover-open')) $('project-menu').showPopover();
}

let openProjects;
function initProjects() {
  for (const [id, values] of [['project-icon', spaceIcons], ['project-color', spaceColors], ['project-open', projectOpens]]) {
    for (const [value, label] of Object.entries(values)) $(id).add(new Option(label, value));
  }
  const folder = $('project-folder');
  openProjects = bindLibrary({
    prefix: 'project', key: 'projects', values: projects, placeholder: 'New project', detail: entry => entry.directory,
    show(entry) {
      folder.value = entry?.directory || '';
      $('project-icon').value = entry?.icon || 'folder';
      $('project-color').value = entry?.color || 'accent';
      $('project-open').value = entry?.open || 'terminal';
      $('project-loadout').disabled = !entry?.id;
    },
    read(base) {
      const entry = projectEntry({
        ...base, directory: unquotedPath(folder.value), icon: $('project-icon').value, color: $('project-color').value, open: $('project-open').value,
      });
      if (!entry) invalidField(folder, 'Enter a full folder path, such as D:\\Work\\shop.');
      return entry;
    },
    changed(entry, deleted) {
      if (deleted) {
        for (const [values, key] of [[savedCommands, 'commandBlocks'], [snippets, 'snippets'], [bookmarks, 'bookmarks']]) {
          for (const item of values.filter(value => value.project === entry.id)) saveNamed(values, key, { ...item, project: undefined });
        }
      }
      renderWidgetBar();
    },
  });
  $('project-loadout').onclick = () => {
    const project = projects.find(entry => entry.id === $('project-list').value);
    if (project) openLoadout(project);
  };
  // A name follows from the folder until the user types one.
  folder.onchange = () => {
    if (!$('project-name').value.trim()) $('project-name').value = unquotedPath(folder.value).split(/[\\/]/).filter(Boolean).at(-1)?.slice(0, 48) || '';
  };
  // The native picker also grants File Explorer access to the folder.
  $('project-browse').onclick = async () => {
    const near = projects.at(-1)?.directory.replace(/[\\/]+[^\\/]+[\\/]*$/, pathSeparator);
    try {
      const chosen = await window.jov.fsChooseFolder(unquotedPath(folder.value) || near);
      if (!chosen) return;
      fillField(folder, chosen.directory);
      folder.onchange();
    } catch (error) { report(error); }
  };
}
