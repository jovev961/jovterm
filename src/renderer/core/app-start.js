'use strict';

// Start App: a project's own start commands (src/main/app-starts.js) in a menu that shows each command. The chosen
// one runs as a command block in a tab of its own in the project's workspace, with the project's versions; nothing
// starts by itself, also not when the workspace opens again.

// The block that already runs this command, or ran it, in any open workspace.
function startedPane({ command, directory }) {
  for (const item of spaces) {
    for (const tab of item === space ? tabs : item.tabs) {
      for (const pane of tab.page.querySelectorAll('.pane')) {
        const record = workspaceWidgets.get(pane)?.record;
        if (record?.type === 'command' && record.config.command === command && record.config.directory === directory) return pane;
      }
    }
  }
  return undefined;
}

function startApp(project, start) {
  const open = startedPane(start);
  if (open) {
    revealPane(open);
    const again = open.querySelector('.pane-restart');
    if (again && !again.hidden) again.click();
    return;
  }
  openProject(project, 'switch');
  if (currentProject() !== project) return;
  const config = commandConfig({ ...start, profile: settings.profile });
  addTab({ directory: start.directory, widget: widgetRecord('command', config, commandContext(config)) }, undefined, config.name);
}

async function openStartMenu(project, x, y) {
  let starts;
  try { starts = await window.jov.projectStarts(project.directory, settings.profile === 'wsl'); }
  catch (error) { return report(error); }
  const rows = starts.map(start => actionRow('run', start.name, () => startApp(project, start), start.command));
  if (!rows.length) report('No start command was found in ' + project.name + '. You can save one.', true);
  rows.push(actionRow('plus', rows.length ? 'Save Another Command…' : 'Save a Start Command…', () => openCommands({ project: project.id, directory: project.directory })));
  // The rows say it all; a tooltip on the first one would cover the second.
  for (const row of rows) delete row.dataset.tooltip;
  showMenu($('project-options'), rows, x, y);
}

// For the palette and the shortcut: the project of the focused terminal, else of the workspace.
function startCurrentApp(project = projectAt(activeSession()?.directory) || currentProject()) {
  if (!project) {
    report('Open a project first. Its folder says how its apps start.', true);
    return openProjectMenu();
  }
  return openStartMenu(project, Math.max(4, frontWindow.innerWidth / 2 - 160), 90);
}
