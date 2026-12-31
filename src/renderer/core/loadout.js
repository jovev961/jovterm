'use strict';

// Loadout: the Java, Node, Maven and Gradle versions and the variables a project's terminals start with. The sheet
// sets them, a chip in the terminal's header names them. src/main/toolchains.js reads the project's files, finds the
// installed versions and decides what a terminal gets; here a version is only a key. The look is the draft in
// docs/drafts/environments/.
const loadoutTools = { java: 'Java', node: 'Node', maven: 'Maven', gradle: 'Gradle' };
const loadoutHomes = { java: 'JAVA_HOME', maven: 'MAVEN_HOME', gradle: 'GRADLE_HOME' };
const loadoutOrder = Object.keys(loadoutTools);
const loadoutVariableLimit = 64;
const loadoutReserved = /^(?:PATH|JAVA_HOME|MAVEN_HOME|GRADLE_HOME|TERM|COLORTERM|TERM_PROGRAM|PROMPT|ZDOTDIR|ENV|JOVTERM_.*)$/i;

// What is wrong with one variable, or nothing. `seen` holds the names before it, in capitals.
function loadoutVariableError(name, value, seen = new Set()) {
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(name)) return 'Use letters, digits and _ in a variable name.';
  if (loadoutReserved.test(name)) return name + ' is set by JovTerm.';
  if (seen.has(name.toUpperCase())) return name + ' is there twice.';
  if (typeof value !== 'string' || value.length > 4096 || /[\x00-\x1f\x7f]/.test(value)) return 'The value of ' + name + ' has to be one line of up to 4096 characters.';
  return '';
}

// A project's saved environment, or nothing when it only follows its files.
function loadoutConfig(value) {
  const tools = {};
  for (const tool of loadoutOrder) {
    const key = value?.tools?.[tool];
    if (typeof key === 'string' && /^[a-z0-9][a-z0-9.+_-]{0,63}$/.test(key)) tools[tool] = key;
  }
  const variables = [];
  const seen = new Set();
  let total = 0;
  for (const entry of Array.isArray(value?.variables) ? value.variables.slice(0, loadoutVariableLimit) : []) {
    if (typeof entry?.name !== 'string' || loadoutVariableError(entry.name, entry.value, seen) || (total += entry.name.length + entry.value.length) > 16384) continue;
    seen.add(entry.name.toUpperCase());
    variables.push({ name: entry.name, value: entry.value });
  }
  return Object.keys(tools).length || variables.length ? { tools, variables } : undefined;
}

// What one tool comes to in the sheet, for the choices made so far. `report` is the tool's part of what main found.
function loadoutState(tool, report, choice) {
  const { installed, wanted, hint } = report;
  const plainVersion = key => key.replace(/^[a-z-]+-(?=\d)/, '').replace(/-jre$/, '');
  const set = (item, source) => ({ kind: 'set', short: item.short, full: item.version, item, key: item.key, source });
  if (choice === 'system') return { kind: 'system', short: 'System', full: 'Not changed', source: 'Your choice', key: 'system' };
  if (choice) {
    const item = installed.find(entry => entry.key === choice) || installed.find(entry => plainVersion(entry.key) === plainVersion(choice));
    if (item) return set(item, 'Your choice');
    const version = plainVersion(choice);
    return { kind: 'missing', short: version.split('.').slice(0, tool === 'java' || tool === 'node' ? 1 : 2).join('.'), full: 'Not installed', source: 'You chose ' + version, key: 'missing' };
  }
  if (!wanted) return { kind: 'system', short: 'System', full: 'Not changed', source: hint ? hint.source + ' builds for ' + hint.short : 'No version in this project', key: 'system' };
  if (wanted.wrapper) return { kind: 'wrapper', item: installed.find(entry => entry.key === wanted.key), short: wanted.short, full: wanted.text || 'Its own version', source: wanted.key ? 'Uses its wrapper' : 'Its wrapper, not downloaded yet', key: 'wrapper' };
  const item = installed.find(entry => entry.key === wanted.key);
  const asks = wanted.source + ' asks for ' + wanted.text;
  if (!item) return { kind: 'missing', short: wanted.short, full: 'Not installed', source: asks, key: 'missing' };
  const exact = !/^\d+(\.\d+)*$/.test(wanted.text.replace(/^v/, '')) || (item.version + '.').startsWith(wanted.text.replace(/^v/, '') + '.');
  return set(item, exact ? 'From ' + wanted.source : asks);
}

// The versions on a tool's dial, from the system's own through the oldest to the newest.
function loadoutChoices(tool, report, choice) {
  const state = loadoutState(tool, report, choice);
  const list = [];
  if (report.wanted?.wrapper) list.push({ key: 'wrapper', big: report.wanted.short, small: 'wrapper', wanted: true, sort: -1 });
  for (const item of report.installed) {
    list.push({ key: item.key, big: tool === 'java' || tool === 'node' ? item.short : item.version, wanted: item.key === report.wanted?.key, sort: parseInt(item.version, 10),
      small: tool === 'java' ? item.from + ' ' + item.version + (item.jre ? ' JRE' : '') : tool === 'node' ? item.version : item.from });
  }
  const missing = state.kind === 'missing' ? state : report.wanted && !report.wanted.wrapper && !report.wanted.key ? loadoutState(tool, report) : null;
  if (missing) {
    const at = list.findIndex(item => item.sort > (parseInt(missing.short, 10) || Infinity));
    list.splice(at < 0 ? list.length : at, 0, { key: 'missing', big: missing.short, small: 'missing', gone: true, wanted: !choice || state.kind !== 'missing' });
  }
  return [{ key: 'system', big: 'System', small: 'no change' }, ...list];
}

// The saved project a local folder belongs to: the one with the longest folder around it.
function projectAt(directory, saved = projects) {
  if (typeof directory !== 'string' || !directory) return undefined;
  const key = value => {
    const folder = platform === 'win32' ? value.replaceAll('/', '\\').toLowerCase() : value;
    return folder.replace(/[\\/]+$/, '') + pathSeparator;
  };
  const inside = key(directory);
  return saved.filter(entry => inside.startsWith(key(entry.directory))).sort((a, b) => key(b.directory).length - key(a.directory).length)[0];
}

// What a terminal sends with its start. WSL, SSH and container shells keep their own system's versions.
function projectForStart({ directory, remote, container, profile, claude }) {
  if (remote || container || (profile === 'wsl' && !claude)) return undefined;
  const project = projectAt(directory);
  return project && { directory: project.directory, environment: project.environment };
}

// The header chip and the status bar. `session.loadout` is what main gave the terminal when it started.
function loadoutParts(session) {
  if (!session?.loadout) return [];
  return loadoutOrder.map(tool => ({ tool, ...session.loadout[tool] })).filter(entry => ['set', 'wrapper', 'missing'].includes(entry.state));
}

function loadoutWords(session) {
  const parts = loadoutParts(session);
  return parts.map(entry => loadoutTools[entry.tool] + ' ' + entry.short + (entry.state === 'missing' ? ' missing' : '')).join(', ') || 'system versions';
}

function loadoutChip(session) {
  const chip = uiElement('button', 'loadout-chip');
  chip.type = 'button';
  chip.hidden = true;
  chip.dataset.icon = 'loadout';
  chip.dataset.overflowOrder = '9';
  chip.setAttribute('aria-describedby', 'loadout-card');
  chip.onclick = () => {
    const project = projects.find(entry => entry.id === session.projectId);
    if (project) openLoadout(project);
    else report('This terminal’s project is no longer saved.', true);
  };
  const show = () => showLoadoutCard(chip, session);
  const hide = () => $('loadout-card').matches(':popover-open') && $('loadout-card').hidePopover();
  chip.addEventListener('pointerenter', show);
  chip.addEventListener('pointerleave', hide);
  chip.addEventListener('focus', () => { if (chip.matches(':focus-visible')) show(); });
  chip.addEventListener('blur', hide);
  chip.addEventListener('click', hide);
  return chip;
}

function paintLoadoutChip(session) {
  const chip = session.loadoutChip;
  if (!chip) return;
  chip.hidden = !session.loadout;
  if (chip.hidden) return;
  const parts = loadoutParts(session);
  chip.replaceChildren(...parts.map(entry => {
    const part = uiElement('span');
    part.dataset.tool = entry.tool;
    part.toggleAttribute('data-missing', entry.state === 'missing');
    part.append(icon(entry.tool), entry.short + (entry.state === 'missing' ? ' missing' : ''));
    return part;
  }));
  if (!parts.length) chip.append(icon('loadout'), 'System');
  chip.setAttribute('aria-label', 'Loadout: ' + loadoutWords(session));
  // The new versions lock in with a ring of light.
  chip.removeAttribute('data-lock');
  void chip.offsetWidth;
  chip.setAttribute('data-lock', '');
}

function showLoadoutCard(chip, session) {
  const card = $('loadout-card');
  const parts = loadoutParts(session);
  card.replaceChildren(...parts.map(entry => {
    const row = uiElement('div');
    row.dataset.tool = entry.tool;
    const name = uiElement('strong', '', loadoutTools[entry.tool] + ' ' + (entry.full || entry.short));
    row.append(icon(entry.tool), name, uiElement('span', '', entry.source),
      uiElement('small', '', entry.shown || (entry.state === 'missing' ? 'Not installed. This terminal uses the system version.'
        : (entry.tool === 'maven' ? 'Only mvnw uses it. mvn' : 'Only gradlew uses it. gradle') + ' is the system version here.')));
    return row;
  }));
  if (!parts.length) card.append(uiElement('p', '', 'No versions set for this project. Choose to set them.'));
  if (card.matches(':popover-open')) card.hidePopover();
  const { innerWidth, innerHeight } = windowOf(chip);
  borrow(card, windowOf(chip));
  card.togglePopover(true);
  const bounds = chip.getBoundingClientRect();
  card.style.left = Math.max(6, Math.min(bounds.right - card.offsetWidth, innerWidth - card.offsetWidth - 6)) + 'px';
  card.style.top = (bounds.bottom + 6 + card.offsetHeight > innerHeight ? Math.max(6, bounds.top - card.offsetHeight - 6) : bounds.bottom + 6) + 'px';
}

// The sheet. `loadout` is its state while it is open: the project, what main found, and the choices so far.
let loadout;

async function openLoadout(project) {
  const sheet = $('loadout');
  loadout = { project, open: null, choices: { ...project.environment?.tools }, variables: (project.environment?.variables || []).map(entry => ({ ...entry })) };
  const mine = loadout;
  sheet.dataset.color = project.color;
  $('loadout-name').textContent = project.name;
  $('loadout-icon').replaceChildren(icon(project.icon));
  $('loadout-line').textContent = 'Looking for installed versions…';
  $('loadout-plates').replaceChildren();
  $('loadout-wire').replaceChildren();
  $('loadout-manifest').replaceChildren();
  $('loadout-save').disabled = true;
  paintLoadoutVariables();
  loadoutStatus();
  if (!sheet.open) sheet.showModal();
  if (!await readLoadout(false) || loadout !== mine) return;
  $('loadout-save').disabled = false;
  buildPlates();
  for (const tool of loadoutOrder) paintPlate(tool);
  expandPlate(loadoutOrder.find(tool => currentLoadout(tool).kind === 'missing') || null);
  requestAnimationFrame(() => drawLoadoutWire());
}

async function readLoadout(fresh) {
  const mine = loadout;
  try {
    const { tools } = await window.jov.toolchains(mine.project.directory, fresh);
    if (loadout !== mine) return false;
    mine.tools = tools;
    return true;
  } catch (error) {
    if (loadout === mine) {
      $('loadout-line').textContent = 'The versions could not be read.';
      loadoutStatus(errorText(error), true);
    }
    return false;
  }
}

function currentLoadout(tool) {
  return loadoutState(tool, loadout.tools[tool], loadout.choices[tool]);
}

function loadoutStatus(message, bad = false) {
  const status = $('loadout-status');
  status.textContent = message || 'Open terminals keep their versions until you restart them. WSL, SSH and container terminals are not changed.';
  status.toggleAttribute('data-error', bad);
}

function loadoutPlate(tool) {
  return $('loadout-plates').querySelector(`[data-tool="${tool}"]`);
}

function buildPlates() {
  loadoutResize.disconnect();
  $('loadout-plates').replaceChildren(...loadoutOrder.map((tool, index) => {
    const plate = uiElement('section', 'loadout-plate');
    plate.dataset.tool = tool;
    plate.style.setProperty('--i', index);
    plate.setAttribute('aria-label', loadoutTools[tool]);
    const face = uiElement('button', 'plate-face loadout-plain');
    face.type = 'button';
    face.setAttribute('aria-expanded', 'false');
    face.onclick = () => expandPlate(loadout.open === tool ? null : tool);
    const name = uiElement('span', 'plate-name');
    name.append(icon(tool), loadoutTools[tool]);
    const number = uiElement('span', 'plate-number');
    number.setAttribute('aria-hidden', 'true');
    number.append(uiElement('span', 'digits ghost'), uiElement('span', 'digits solid'));
    face.append(name, number, uiElement('span', 'plate-full'), uiElement('span', 'plate-source'));
    const box = uiElement('div', 'dial-box');
    const dial = uiElement('div', 'dial');
    dial.setAttribute('role', 'radiogroup');
    dial.setAttribute('aria-label', loadoutTools[tool] + ' version');
    dial.append(uiElement('div', 'dial-strip'));
    box.append(dial, uiElement('div', 'dial-foot'));
    plate.append(face, box);
    bindDial(dial, tool);
    loadoutResize.observe(plate);
    return plate;
  }));
}

function chooseLoadout(tool, key) {
  const before = currentLoadout(tool).key;
  const detected = loadoutState(tool, loadout.tools[tool]).key;
  if (key === 'missing' && before === 'missing') return;
  if (key === detected) delete loadout.choices[tool];
  else loadout.choices[tool] = key;
  if (before === currentLoadout(tool).key) return;
  paintPlate(tool);
  pulseLoadout(tool);
}

// The dial turns by dragging, with the arrow keys, by clicking a version or by typing one.
function bindDial(dial, tool) {
  const strip = dial.firstChild;
  let start;
  let moved = 0;
  let typed = '';
  let typedAt = 0;
  const focusChosen = () => strip.querySelector('[aria-checked="true"]')?.focus({ preventScroll: true });
  const step = by => {
    const list = loadoutChoices(tool, loadout.tools[tool], loadout.choices[tool]);
    const at = list.findIndex(item => item.key === currentLoadout(tool).key);
    chooseLoadout(tool, list[Math.max(0, Math.min(list.length - 1, at + by))].key);
  };
  strip.onclick = event => {
    const choice = event.target.closest('button');
    if (choice && Math.abs(moved) < 6) { chooseLoadout(tool, choice.dataset.key); focusChosen(); }
  };
  dial.onpointerdown = event => { if (event.button === 0) { start = event.clientX; moved = 0; } };
  dial.onpointermove = event => {
    if (start === undefined) return;
    moved = event.clientX - start;
    if (Math.abs(moved) < 6) return;
    if (!dial.hasPointerCapture(event.pointerId)) dial.setPointerCapture(event.pointerId);
    strip.setAttribute('data-dragging', '');
    strip.style.setProperty('--drag', moved + 'px');
  };
  dial.onpointerup = dial.onpointercancel = event => {
    if (start === undefined) return;
    start = undefined;
    strip.removeAttribute('data-dragging');
    strip.style.removeProperty('--drag');
    if (event.type === 'pointerup' && Math.abs(moved) >= 6) step(-Math.round(moved / 116));
  };
  // Focusing a version outside the strip's window would scroll it; only --at moves the strip.
  dial.addEventListener('scroll', () => { dial.scrollLeft = 0; });
  dial.onkeydown = event => {
    if (event.ctrlKey || event.metaKey || event.altKey) return;
    const by = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, Home: -999, End: 999 }[event.key];
    if (by) { event.preventDefault(); step(by); focusChosen(); return; }
    if (!/^[\d.]$/.test(event.key)) return;
    typed = (event.timeStamp - typedAt < 900 ? typed : '') + event.key;
    typedAt = event.timeStamp;
    const hit = loadoutChoices(tool, loadout.tools[tool], loadout.choices[tool]).findLast(item => item.big.startsWith(typed) || item.small.includes(' ' + typed) || item.small.startsWith(typed));
    if (hit) { chooseLoadout(tool, hit.key); focusChosen(); }
  };
}

function expandPlate(tool) {
  loadout.open = tool;
  for (const plate of $('loadout-plates').children) {
    const open = plate.dataset.tool === tool;
    plate.toggleAttribute('data-open', open);
    plate.querySelector('.plate-face').setAttribute('aria-expanded', String(open));
  }
}

// Each digit is a reel of 0 to 9, so a new version rolls into place.
function setDigits(box, value) {
  const chars = [...value];
  while (box.children.length > chars.length) box.firstChild.remove();
  while (box.children.length < chars.length) box.prepend(document.createElement('span'));
  chars.forEach((char, index) => {
    const slot = box.children[index];
    if (!/\d/.test(char)) { slot.className = ''; slot.textContent = char; return; }
    if (slot.className !== 'slot') {
      slot.className = 'slot';
      const reel = uiElement('span', 'reel');
      reel.style.setProperty('--d', 0);
      reel.append(...[...'0123456789'].map(digit => uiElement('span', '', digit)));
      slot.replaceChildren(uiElement('u', '', '0'), reel);
      void slot.offsetWidth;
    }
    slot.firstChild.textContent = char;
    slot.lastChild.style.setProperty('--d', char);
  });
}

function paintPlate(tool) {
  const plate = loadoutPlate(tool);
  const state = currentLoadout(tool);
  const report = loadout.tools[tool];
  plate.dataset.kind = state.kind;
  plate.toggleAttribute('data-long', /^\d/.test(state.short) && state.short.length > 2);
  plate.toggleAttribute('data-word', !/^\d/.test(state.short));
  for (const box of plate.querySelectorAll('.digits')) setDigits(box, state.short);
  plate.querySelector('.plate-full').textContent = state.full + (state.item && tool === 'java' ? ' · ' + state.item.from : '');
  plate.querySelector('.plate-source').textContent = state.source;
  const strip = plate.querySelector('.dial-strip');
  const list = loadoutChoices(tool, report, loadout.choices[tool]);
  const focused = strip.contains(focusedElement());
  strip.style.setProperty('--at', Math.max(0, list.findIndex(item => item.key === state.key)));
  const signature = JSON.stringify(list);
  if (strip.dataset.signature !== signature) {
    strip.dataset.signature = signature;
    strip.replaceChildren(...list.map(item => {
      const choice = uiElement('button', 'loadout-plain');
      choice.type = 'button';
      choice.setAttribute('role', 'radio');
      choice.dataset.key = item.key;
      choice.toggleAttribute('data-wanted', Boolean(item.wanted));
      choice.toggleAttribute('data-gone', Boolean(item.gone));
      choice.append(uiElement('b', '', item.big), uiElement('small', '', item.small));
      choice.setAttribute('aria-label', item.big + ', ' + item.small + (item.wanted ? ', what the project asks for' : ''));
      return choice;
    }));
  }
  for (const choice of strip.children) {
    const chosen = choice.dataset.key === state.key;
    choice.setAttribute('aria-checked', String(chosen));
    choice.tabIndex = chosen ? 0 : -1;
  }
  if (focused) strip.querySelector('[aria-checked="true"]')?.focus({ preventScroll: true });
  paintDialFoot(plate, tool, state, report);
  paintLoadoutOutcome(tool);
  drawLoadoutWire();
}

// A missing Java or Node can be downloaded. `loadoutFetch` is the download that runs, if any; it goes on when the
// sheet is closed. `loadoutProblem` says why the last one failed.
const loadoutSources = { java: 'Eclipse Temurin, from adoptium.net', node: 'The official build, from nodejs.org' };
let loadoutFetch;
let loadoutProblem;

// The version text a missing plate stands for: the choice, or what the project's file asks for.
function missingText(tool) {
  const choice = loadout.choices[tool];
  return choice ? choice.replace(/^[a-z-]+-(?=\d)/, '').replace(/-jre$/, '') : loadout.tools[tool].wanted?.text || '';
}

const fetchingFor = tool => loadoutFetch?.tool === tool && loadoutFetch.text === missingText(tool);

function fetchWords({ stage, received, total }) {
  if (!total) return 'Looking for the version…';
  return stage === 'unpack' ? 'Unpacking…' : Math.floor(received / 1e6) + ' of ' + Math.round(total / 1e6) + ' MB';
}

// Progress changes many times a second at most, so only the number's fill and two texts are touched.
function paintFetch() {
  if (!loadout?.tools || !loadoutFetch) return;
  const { tool, received, total } = loadoutFetch;
  const plate = loadoutPlate(tool);
  if (!plate?.hasAttribute('data-loading')) return;
  plate.style.setProperty('--fill', total ? Math.round(received / total * 100) : 0);
  plate.querySelector('.plate-full').textContent = 'Downloading' + (loadoutFetch.version ? ' ' + loadoutFetch.version : '…');
  plate.querySelector('.dial-foot > span').textContent = fetchWords(loadoutFetch);
}

async function downloadLoadout(tool) {
  const text = missingText(tool);
  if (loadoutFetch || !text) return;
  loadoutProblem = undefined;
  const mine = loadoutFetch = { tool, text };
  const label = loadoutTools[tool];
  const focusPlate = selector => { if (loadout?.open === tool && ($('loadout').contains(focusedElement()) || nothingFocused())) loadoutPlate(tool)?.querySelector(selector)?.focus({ preventScroll: true }); };
  for (const other of loadoutOrder) paintPlate(other);
  focusPlate('.dial-foot button');
  let done;
  try { done = await window.jov.toolchainDownload(tool, text); }
  catch (error) { loadoutProblem = { tool, text, message: errorText(error) }; }
  if (loadoutFetch === mine) loadoutFetch = undefined;
  if (!loadout?.tools) {
    if (done) report(label + ' ' + done.version + ' is ready. New terminals in its project use it.', true);
    else if (loadoutProblem) report(new Error(loadoutProblem.message));
    return;
  }
  const sheet = loadout;
  if (done) {
    if (!await readLoadout(false) || loadout !== sheet) return;
    // A project that names an exact build it cannot get here takes the one that was downloaded.
    if (currentLoadout(tool).kind === 'missing' && (missingText(tool) === text)) loadout.choices[tool] = done.key;
    loadoutStatus(label + ' ' + done.version + ' is ready.');
  } else loadoutStatus(loadoutProblem?.message, Boolean(loadoutProblem));
  for (const other of loadoutOrder) paintPlate(other);
  if (done) pulseLoadout(tool);
  focusPlate(done ? '[aria-checked="true"]' : '.dial-foot button');
}

async function removeLoadout(tool, item) {
  const mine = loadout;
  try {
    if (!await window.jov.toolchainRemove(tool, item.key) || loadout !== mine) return;
    if (!await readLoadout(false) || loadout !== mine) return;
    for (const other of loadoutOrder) paintPlate(other);
    loadoutStatus('Removed ' + loadoutTools[tool] + ' ' + item.version + '.');
    loadoutPlate(tool).querySelector('[aria-checked="true"]').focus({ preventScroll: true });
  } catch (error) {
    if (loadout === mine) loadoutStatus(errorText(error), true);
  }
}

function footButton(text, action, primary) {
  const button = uiElement('button', primary ? 'primary' : '', text);
  button.type = 'button';
  button.onclick = action;
  return button;
}

function paintDialFoot(plate, tool, state, report) {
  const foot = plate.querySelector('.dial-foot');
  const loading = state.kind === 'missing' && fetchingFor(tool);
  plate.toggleAttribute('data-loading', loading);
  if (!loading) plate.style.removeProperty('--fill');
  const asked = report.wanted ? '◆ is what the project asks for' : '';
  if (loading) {
    foot.replaceChildren(uiElement('span'), footButton('Cancel Download', () => window.jov.toolchainCancel()));
    paintFetch();
  } else if (state.kind === 'missing' && loadoutSources[tool]) {
    const problem = loadoutProblem?.tool === tool && loadoutProblem.text === missingText(tool) && loadoutProblem.message;
    const text = uiElement('span', '', problem || (loadoutFetch ? 'Another version is downloading.' : loadoutSources[tool]));
    text.toggleAttribute('data-error', Boolean(problem));
    const start = footButton(problem ? 'Try Again' : 'Download', () => downloadLoadout(tool), true);
    start.disabled = Boolean(loadoutFetch);
    start.setAttribute('aria-label', start.textContent + ': ' + loadoutTools[tool] + ' ' + state.short);
    foot.replaceChildren(text, start);
  } else if (state.kind === 'missing') {
    foot.replaceChildren(uiElement('span', '', 'Install it and choose Rescan. Until then terminals use the system’s ' + loadoutTools[tool] + '.'));
  } else if (loadout.choices[tool] && report.wanted) {
    const back = footButton('Use Detected', () => {
      chooseLoadout(tool, loadoutState(tool, report).key);
      plate.querySelector('[aria-checked="true"]').focus({ preventScroll: true });
    });
    foot.replaceChildren(uiElement('span', '', asked), back);
  } else if (state.item?.managed) {
    foot.replaceChildren(uiElement('span', '', 'Downloaded by JovTerm'), footButton('Remove…', () => removeLoadout(tool, state.item)));
  } else foot.replaceChildren(uiElement('span', '', asked || (report.installed.length ? 'Drag, use the arrow keys or type a version' : 'No ' + loadoutTools[tool] + ' was found on this computer')));
}

// The names and values a new terminal gets, in the order they are set.
function loadoutManifest() {
  const homes = [];
  const folders = [];
  for (const tool of loadout.tools ? loadoutOrder : []) {
    const { item } = currentLoadout(tool);
    if (!item) continue;
    if (loadoutHomes[tool]) homes.push([tool, loadoutHomes[tool], item.shown]);
    folders.push([tool, 'PATH starts with', item.shownBin]);
  }
  return [...homes, ...folders, ...loadout.variables.filter(entry => entry.name).map(entry => ['', entry.name, entry.value])];
}

function paintLoadoutOutcome(changed) {
  const rows = loadoutManifest();
  $('loadout-manifest').replaceChildren(...(rows.length ? rows : [['', 'No changes', 'The system environment']]).map(([tool, name, value]) => {
    const row = uiElement('div');
    if (tool) row.dataset.tool = tool;
    row.toggleAttribute('data-new', Boolean(tool) && tool === changed);
    row.append(uiElement('dt', '', name), uiElement('dd', '', value));
    return row;
  }));
  if (!loadout.tools) return;
  const used = loadoutOrder.map(tool => [tool, currentLoadout(tool)]).filter(([, state]) => state.kind !== 'system');
  const line = $('loadout-line');
  line.replaceChildren(!used.length ? 'Runs on whatever the system has.' : used.some(([, state]) => state.kind === 'missing') ? 'Needs ' : 'Runs on ');
  used.forEach(([tool, state], index) => {
    const name = uiElement('b', '', loadoutTools[tool] + ' ' + state.short);
    name.dataset.tool = tool;
    name.toggleAttribute('data-missing', state.kind === 'missing');
    line.append(name, index === used.length - 1 ? '.' : index === used.length - 2 ? ' and ' : ', ');
  });
}

// The line of light: each plate's own wire drops to one bus that feeds the terminal below.
function drawLoadoutWire(pulsing) {
  const wire = $('loadout-wire');
  const box = wire.getBoundingClientRect();
  if (!box.width || !loadout?.tools) return;
  const target = Math.min(120, box.width / 4);
  const line = (tool, index, className) => {
    const x = loadoutPlate(tool).getBoundingClientRect().left + 32 - box.left;
    const y = 14 + index * 6;
    const end = target + index * 7;
    const turn = Math.sign(end - x) * Math.min(6, Math.abs(end - x) / 2);
    const node = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    node.setAttribute('d', `M${x} 0V${y - 6}Q${x} ${y} ${x + turn} ${y}H${end - turn}Q${end} ${y} ${end} ${y + 6}V46`);
    if (className) node.setAttribute('class', className);
    else node.dataset.tool = tool;
    if (currentLoadout(tool).item) node.setAttribute('data-lit', '');
    return node;
  };
  // Wires with light lie over those without.
  const wires = loadoutOrder.map((tool, index) => line(tool, index)).sort((a, b) => a.hasAttribute('data-lit') - b.hasAttribute('data-lit'));
  wire.replaceChildren(...wires, ...(pulsing ? [line(pulsing, loadoutOrder.indexOf(pulsing), 'pulse')] : []));
}
const loadoutResize = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(() => drawLoadoutWire());

function pulseLoadout(tool) {
  if (settings.effects === 'full' && matchMedia('(prefers-reduced-motion: no-preference)').matches && currentLoadout(tool).item) drawLoadoutWire(tool);
}

function paintLoadoutVariables() {
  $('loadout-variables').replaceChildren(...loadout.variables.map((entry, index) => {
    const row = uiElement('div', 'loadout-variable');
    const field = (key, label, placeholder) => {
      const input = uiElement('input');
      Object.assign(input, { value: entry[key], placeholder, spellcheck: false, autocomplete: 'off', maxLength: key === 'name' ? 128 : 4096 });
      input.setAttribute('aria-label', 'Variable ' + (index + 1) + ' ' + label);
      input.oninput = () => {
        entry[key] = key === 'name' ? input.value.trim() : input.value;
        input.removeAttribute('aria-invalid');
        paintLoadoutOutcome();
        loadoutStatus();
      };
      return input;
    };
    const equals = uiElement('span', '', '=');
    equals.setAttribute('aria-hidden', 'true');
    const remove = iconButton('close', 'Remove ' + (entry.name || 'variable'), () => {
      loadout.variables.splice(index, 1);
      paintLoadoutVariables();
      paintLoadoutOutcome();
      $('loadout-add').focus();
    });
    row.append(field('name', 'name', 'NAME'), equals, field('value', 'value', 'value'), remove);
    return row;
  }));
  $('loadout-add').hidden = loadout.variables.length >= loadoutVariableLimit;
}

async function rescanLoadout() {
  const button = $('loadout-rescan');
  if (button.disabled) return;
  const mine = loadout;
  button.disabled = true;
  loadoutStatus('Looking for installed versions…');
  const read = await readLoadout(true);
  button.disabled = false;
  if (!read || loadout !== mine) return;
  $('loadout-save').disabled = false;
  if (!$('loadout-plates').childElementCount) buildPlates();
  for (const tool of loadoutOrder) paintPlate(tool);
  const count = loadoutOrder.reduce((sum, tool) => sum + loadout.tools[tool].installed.length, 0);
  loadoutStatus('Found ' + count + (count === 1 ? ' installed version.' : ' installed versions.'));
  button.focus();
}

function saveLoadout() {
  const seen = new Set();
  // A row left empty is not a variable.
  const used = loadout.variables.filter(entry => entry.name || entry.value);
  for (const entry of used) {
    const problem = loadoutVariableError(entry.name, entry.value, seen);
    if (problem) {
      const field = $('loadout-variables').children[loadout.variables.indexOf(entry)].querySelector('input');
      field.setAttribute('aria-invalid', 'true');
      field.focus();
      return loadoutStatus(problem, true);
    }
    seen.add(entry.name.toUpperCase());
  }
  if (used.reduce((sum, entry) => sum + entry.name.length + entry.value.length, 0) > 16384) return loadoutStatus('The variables are too long together. Up to 16,384 characters can be saved.', true);
  const project = projects.find(entry => entry.id === loadout.project.id);
  if (!project) return loadoutStatus('This project is no longer saved.', true);
  const environment = loadoutConfig({ tools: loadout.choices, variables: used });
  const { environment: before, ...rest } = project;
  try { saveNamed(projects, 'projects', environment ? { ...rest, environment } : rest); }
  catch (error) { return loadoutStatus('Could not save. ' + error.message, true); }
  $('loadout').close();
}

function initLoadout() {
  $('loadout-close').onclick = $('loadout-cancel').onclick = () => $('loadout').close();
  $('loadout-save').onclick = saveLoadout;
  $('loadout-rescan').onclick = () => rescanLoadout();
  $('loadout-add').onclick = () => {
    loadout.variables.push({ name: '', value: '' });
    paintLoadoutVariables();
    $('loadout-variables').lastElementChild.querySelector('input').focus();
  };
  $('loadout').addEventListener('close', () => { loadout = undefined; loadoutResize.disconnect(); });
  window.addEventListener('resize', () => { if (loadout) drawLoadoutWire(); });
  window.jov.onToolchainProgress(state => {
    if (loadoutFetch?.tool !== state.tool) return;
    Object.assign(loadoutFetch, state);
    paintFetch();
  });
  window.jov.onTerminalProject((id, tools) => {
    const session = terminals.get(id);
    if (!session) return;
    session.loadout = tools;
    paintLoadoutChip(session);
    if (activeSession() === session) statusMetadata();
  });
}
