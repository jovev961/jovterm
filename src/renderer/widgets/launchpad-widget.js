'use strict';

// Launchpad (docs/plans/UI-PLAN.md, slice 10): a new-tab page with the shells of this PC, the saved SSH
// hosts, projects, saved commands and blocks, as tiles. Everything listed is real: nothing is invented
// when a list is empty, and the section is left out. The launchpad gives way to the first block opened in
// its tab (see `place` in renderer.js). It opens only when Settings → Terminal → New tab opens says so,
// or from the palette. It keeps no state, starts nothing and polls nothing.

const launchpadNotes = {
  explorer: 'Folders here or on a host', preview: 'Read or edit a file', monitor: 'CPU, memory, disk and network',
  processes: 'What runs and what it uses', git: 'Changes, commits and branches', docker: 'Containers, images and Compose',
  ssh: 'Saved hosts and their blocks', serial: 'COM ports', network: 'Ports, connections and adapters',
  github: 'Pull requests, issues and runs', jira: 'Boards and work items', browser: 'Web pages beside your work',
  claude: 'Claude Code in a project or workspace',
};

function launchpadRecord() {
  return widgetRecord('launchpad', {}, executionContext('local'));
}

function registerLaunchpadWidget() {
  registerWidget('launchpad', {
    label: 'Launchpad', short: 'start', icon: 'plus', contexts: ['local'], bar: false,
    heading: () => ['New tab', 'plus'],
    validate: () => ({}),
    create: initializeLaunchpad,
    launch: () => addWidget(active, launchpadRecord()),
  });
}

// A new tab, with the launchpad or the default shell as Settings → Terminal → New tab opens says.
function newTab() {
  if (settings.newTab === 'launchpad') return addTab({}, launchpadRecord());
  return addTab();
}

// The sections of tiles, from the libraries as they are now. Each tile is [title, detail, icon, open].
function launchpadSections(tab) {
  const sections = [];
  sections.push(['Shells', 'shell', shownProfiles().map(([profile, name]) => {
    const directory = currentDirectory(tab, profile);
    const detail = [profile === settings.profile ? 'Default shell' : '', directory].filter(Boolean).join(' · ');
    return [name, detail, profile, () => addTerminal(tab, undefined, { profile, directory })];
  })]);
  sections.push(['SSH hosts', 'host', sshProfiles.map(entry =>
    [entry.name, sshAddress(entry), 'remote', () => addTerminal(tab, undefined, { remote: entry, profile: defaultShellProfile })])]);
  sections.push(['Projects', 'project', projects.map(project =>
    [project.name, project.directory, project.icon, () => openProject(project), project.color])]);
  sections.push(['Saved commands', 'command', linkedEntries(savedCommands).map(entry =>
    [entry.name, entry.command, entry.icon, () => launchCommand(entry)])]);
  sections.push(['Bookmarks', 'bookmark', linkedEntries(bookmarks).map(entry =>
    [entry.name, entry.url, 'link', () => openBookmark(entry)])]);
  sections.push(['Blocks', 'block', [...widgetRegistry]
    .filter(([type, definition]) => !['terminal', 'launchpad', 'command'].includes(type) && definition.available?.() !== false)
    .map(([type, definition]) => [definition.label, launchpadNotes[type] || '', definition.icon, () => launchWidget(type)])]);
  return sections.filter(([, , tiles]) => tiles.length);
}

function initializeLaunchpad({ tab, pane, signal }) {
  pane.classList.add('launchpad-block');
  const host = uiElement('div', 'launchpad');
  host.setAttribute('role', 'region');
  host.setAttribute('aria-label', 'New tab');
  pane.append(host);

  function render() {
    const head = uiElement('div', 'launchpad-head');
    const title = uiElement('h2');
    const accent = uiElement('span', 'launchpad-accent');
    accent.textContent = 'something';
    title.append('Start ', accent);
    const note = uiElement('p');
    note.textContent = 'Open a shell, a host, a project or a block here. Keys 1 to 9 open the first nine.';
    head.append(title, note);
    let order = 0;
    const sections = launchpadSections(tab).map(([heading, kind, tiles]) => {
      const section = uiElement('section', 'launchpad-section');
      section.dataset.kind = kind;
      const label = uiElement('h3');
      label.textContent = heading;
      const grid = uiElement('div', 'launchpad-tiles');
      grid.append(...tiles.map(([name, detail, symbol, open, color]) => {
        const tile = button('', () => open(), detail ? name + ' — ' + detail : name);
        tile.className = 'launchpad-tile';
        delete tile.dataset.tooltip;
        tile.style.setProperty('--i', String(order));
        if (color) tile.dataset.color = color;
        const mark = uiElement('span', 'launchpad-icon');
        mark.append(icon(symbol));
        const text = uiElement('span', 'launchpad-text');
        const strong = uiElement('b');
        strong.textContent = name;
        text.append(strong);
        if (detail) {
          const small = uiElement('small');
          small.textContent = detail;
          text.append(small);
        }
        tile.append(mark, text);
        if (order < 9) {
          const key = uiElement('kbd');
          key.textContent = String(order + 1);
          key.setAttribute('aria-hidden', 'true');
          tile.append(key);
          tile.setAttribute('aria-keyshortcuts', String(order + 1));
        }
        order++;
        return tile;
      }));
      section.append(label, grid);
      return section;
    });
    host.replaceChildren(head, ...sections);
  }

  host.addEventListener('keydown', event => {
    if (event.ctrlKey || event.altKey || event.metaKey) return;
    const tiles = [...host.querySelectorAll('.launchpad-tile')];
    if (/^[1-9]$/.test(event.key) && !event.shiftKey) {
      event.preventDefault();
      tiles[Number(event.key) - 1]?.click();
      return;
    }
    const index = tiles.indexOf(document.activeElement);
    if (index < 0) return;
    let next;
    if (event.key === 'ArrowRight') next = tiles[Math.min(tiles.length - 1, index + 1)];
    else if (event.key === 'ArrowLeft') next = tiles[Math.max(0, index - 1)];
    else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') next = nearestCard(tiles, tiles[index], event.key === 'ArrowDown' ? 1 : -1);
    else if (event.key === 'Home') next = tiles[0];
    else if (event.key === 'End') next = tiles.at(-1);
    if (!next) return;
    event.preventDefault();
    next.focus();
  }, { signal });
  // The light under the pointer on a tile is a Signal effect; Off sets nothing.
  host.addEventListener('pointermove', event => {
    if (settings.effects === 'off') return;
    const tile = event.target.closest?.('.launchpad-tile');
    if (!tile) return;
    const box = tile.getBoundingClientRect();
    tile.style.setProperty('--mx', Math.round(event.clientX - box.left) + 'px');
    tile.style.setProperty('--my', Math.round(event.clientY - box.top) + 'px');
  }, { signal });

  render();
  return {
    // Libraries may have changed while the tab was out of sight.
    resume: render,
    focus() {
      (host.contains(document.activeElement) ? document.activeElement : host.querySelector('.launchpad-tile'))?.focus();
    },
    dispose() { host.remove(); },
  };
}
