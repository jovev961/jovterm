'use strict';
// Loadout draft: simulated. No version is read from this computer, nothing downloads and no shell starts.
const $ = id => document.getElementById(id);
const root = document.documentElement;
const glyphs = {
  java: '<path d="M3 7h8v3.5A2.5 2.5 0 0 1 8.500 13h-3A2.500 2.500 0 0 1 3 10.500V7Zm8 1h1a1.500 1.500 0 0 1 0 3h-1M5.500 5c-1-1 1-1.500 0-3m3 3c-1-1 1-1.500 0-3"/>',
  node: '<path d="m8 1.800 5.400 3.100v6.200L8 14.200l-5.400-3.100V4.900L8 1.800Z"/><path d="M6 10V6l4 4V6"/>',
  maven: '<path d="M3 13.500C4 7 7 3 13 2c0 5-3 9-8.500 9M5 9.500h3.500M7 7h3.500"/>',
  gradle: '<path d="m2.500 6 5.500-3 5.500 3L8 9 2.500 6Zm0 3.200L8 12.200l5.500-3"/>',
  plus: '<path d="M8 3v10M3 8h10"/>', close: '<path d="m3.500 3.500 9 9m0-9-9 9"/>', check: '<path d="m3 8.500 3.300 3.300L13 4.700"/>', search: '<circle cx="7" cy="7" r="4.200"/><path d="m10.200 10.200 3.300 3.300"/>',
  refresh: '<path d="M13 8a5 5 0 1 1-1.500-3.600M13 2v3h-3"/>', trash: '<path d="M2.500 4.500h11M6 4.500v-2h4v2m-6 0 .6 9h6.800l.6-9"/>', pin: '<path d="M5.500 2h5l-.7 4.500 2.200 2.200H4l2.200-2.200L5.500 2ZM8 8.700V14"/>', follow: '<path d="M8 2v8m-3.500-3L8 10.500 11.500 7M3 13.500h10"/>',
  pull: '<circle cx="4" cy="3.500" r="1.500"/><circle cx="4" cy="12.500" r="1.500"/><circle cx="12" cy="12.500" r="1.500"/><path d="M4 5v6m8 0V6a2 2 0 0 0-2-2H7.500m2-2-2 2 2 2"/>', issue: '<circle cx="8" cy="8" r="6"/><circle cx="8" cy="8" r=".8"/>', action: '<circle cx="8" cy="8" r="6"/><path d="m6.700 5.700 3.600 2.300-3.600 2.300V5.700Z"/>', inbox: '<path d="M2 9.500 4 3h8l2 6.500V13H2V9.500Zm0 0h3.500l1 1.500h3l1-1.500H14"/>', keycap: '<rect x="2" y="2.500" width="12" height="11" rx="2.500"/><path d="M5 10.500h6"/>',
  bag: '<path d="M3 5.500h10l-.8 8H3.800L3 5.500Z"/><path d="M5.500 7V4.500a2.500 2.500 0 0 1 5 0V7"/>',
  invoice: '<path d="M4 2h8v12l-2-1.300L8 14l-2-1.300L4 14V2Zm2.500 3.500h3m-3 3h3"/>',
  globe: '<circle cx="8" cy="8" r="6"/><path d="M2 8h12M8 2c4 4 4 8 0 12M8 2C4 6 4 10 8 14"/>',
};
const glyph = name => `<svg class="icon" viewBox="0 0 16 16" aria-hidden="true">${glyphs[name]}</svg>`;
const names = { java: 'Java', node: 'Node', maven: 'Maven', gradle: 'Gradle' };
const order = Object.keys(names);
const v = (version, from, home) => ({ version, from, home });
const installed = {
  java: [v('8.0.211', 'Oracle', 'C:\\Java\\jdk1.8.0_211'), v('11.0.24', 'Temurin', 'C:\\Java\\temurin-11.0.24'), v('21.0.12', 'Oracle', '~\\.jdks\\jdk-21.0.12'), v('25.0.1', 'GraalVM', '~\\.jdks\\graalvm-25.0.1')],
  node: [v('10.24.1', 'nvm', '~\\nvm\\v10.24.1'), v('20.15.0', 'nvm', '~\\nvm\\v20.15.0'), v('22.23.3', 'nvm', '~\\nvm\\v22.23.3')],
  maven: [v('3.6.3', 'folder', 'C:\\Tools\\maven-3.6.3'), v('3.9.9', 'folder', 'C:\\Tools\\maven-3.9.9')],
  gradle: [v('7.6', 'folder', 'C:\\Tools\\gradle-7.6'), v('8.7', 'folder', 'C:\\Tools\\gradle-8.7')],
};
// `want`: what the project's files ask for. `pick`: the owner's choice ('detect', 'system' or a version).
const projects = [
  { name: 'Shop', icon: 'bag', color: 'teal', folder: 'D:\\Work\\shop', want: { java: ['21', '.sdkmanrc'], node: ['22', '.nvmrc'] }, wrapper: { gradle: '8.7' }, pick: {}, vars: [['SPRING_PROFILES_ACTIVE', 'local']], run: 'npm run dev' },
  { name: 'Legacy Billing', icon: 'invoice', color: 'amber', folder: 'D:\\Work\\billing', want: { java: ['8', '.java-version'], node: ['10', '.nvmrc'] }, wrapper: {}, pick: { maven: '3.6.3' }, vars: [['MAVEN_OPTS', '-Xmx1g']], run: 'mvn spring-boot:run' },
  { name: 'Atlas', icon: 'globe', color: 'violet', folder: 'D:\\Work\\atlas', want: { java: ['17', '.java-version'], node: ['22', 'package.json'] }, wrapper: { maven: '3.9.9' }, pick: {}, vars: [], run: 'npm run dev' },
];
const downloads = { 17: v('17.0.16', 'Temurin', '~\\AppData\\jovterm\\toolchains\\java-17.0.16') };
let project = projects[0], draft, open = null, job = null;

const major = version => version.split('.')[0];
const text = value => String(value).replace(/[&<>"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]);
const still = () => root.dataset.fx === 'off' || matchMedia('(prefers-reduced-motion: reduce)').matches;
const wait = ms => new Promise(resolve => setTimeout(resolve, ms));
const matching = (tool, wanted) => installed[tool].filter(item => item.version === wanted || item.version.startsWith(wanted + '.')).at(-1);

function resolve(tool, state) {
  const pick = state.pick[tool] || 'detect';
  const short = version => tool === 'java' || tool === 'node' ? major(version) : version.split('.').slice(0, 2).join('.');
  if (pick === 'system') return { plain: true, short: 'System', full: 'Not changed', source: 'Your choice', key: 'system' };
  if (pick !== 'detect') {
    const item = installed[tool].find(entry => entry.version === pick);
    return { lit: true, short: short(pick), full: pick, source: 'Your choice', item, key: pick };
  }
  if (state.wrapper[tool]) return { lit: true, wrapper: true, short: short(state.wrapper[tool]), full: state.wrapper[tool], source: 'Uses its wrapper', key: 'wrapper' };
  if (!state.want[tool]) return { plain: true, short: 'System', full: 'Not changed', source: 'No version in this project', key: 'system' };
  const [wanted, file] = state.want[tool];
  const item = matching(tool, wanted);
  return item ? { lit: true, short: short(item.version), full: item.version, source: 'From ' + file, item, key: item.version }
    : { missing: true, short: wanted, full: 'Not installed', source: file + ' asks for ' + wanted, key: 'missing' };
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
      slot.innerHTML = '<u>0</u><span class="reel" style="--d:0">' + [...'0123456789'].map(n => `<span>${n}</span>`).join('') + '</span>';
      slot.offsetWidth;
    }
    slot.firstChild.textContent = char;
    slot.lastChild.style.setProperty('--d', char);
  });
}

function options(tool) {
  const list = [{ key: 'system', big: 'System', small: 'no change' }];
  if (draft.wrapper[tool]) list.push({ key: 'wrapper', big: draft.wrapper[tool], small: 'wrapper', wanted: true });
  const wanted = draft.want[tool]?.[0];
  const hit = wanted && matching(tool, wanted);
  if (wanted && !hit) list.push({ key: 'missing', big: wanted, small: 'missing', gone: true, sort: Number(wanted) });
  for (const item of installed[tool]) list.push({ key: item.version, big: tool === 'java' || tool === 'node' ? major(item.version) : item.version, small: tool === 'java' ? item.from + ' ' + item.version : tool === 'node' ? item.version : 'installed', wanted: item === hit, sort: Number(major(item.version)) });
  return list.sort((a, b) => (a.sort ?? -1) - (b.sort ?? -1));
}

function choose(tool, key) {
  const before = resolve(tool, draft).key;
  const wantedKey = resolve(tool, { ...draft, pick: {} }).key;
  if (key === wantedKey) delete draft.pick[tool]; else draft.pick[tool] = key;
  if (before !== resolve(tool, draft).key) { paint(tool); pulse(tool); }
}

function build() {
  $('plates').innerHTML = order.map((tool, i) => `<section class="plate" data-tool="${tool}" style="--i:${i}" aria-label="${names[tool]}">
    <button class="plate-face" type="button" aria-expanded="false"><span class="plate-name">${glyph(tool)}${names[tool]}</span>
      <span class="num" aria-hidden="true"><span class="digits ghost"></span><span class="digits solid"></span></span>
      <span class="plate-full"></span><span class="plate-source"></span></button>
    <div class="dial-box"><div class="dial" role="radiogroup" aria-label="${names[tool]} version"><div class="dial-strip"></div></div><div class="dial-foot"></div></div></section>`).join('');
  for (const plate of $('plates').children) {
    const { tool } = plate.dataset;
    plate.querySelector('.plate-face').onclick = () => expand(open === tool ? null : tool);
    bindDial(plate, tool);
    new ResizeObserver(() => drawWire()).observe(plate);
  }
}

function bindDial(plate, tool) {
  const dial = plate.querySelector('.dial'), strip = plate.querySelector('.dial-strip');
  let start, moved = 0, typed = '', typedAt = 0;
  const step = (by, focus) => {
    const list = options(tool), at = list.findIndex(item => item.key === resolve(tool, draft).key);
    choose(tool, list[Math.max(0, Math.min(list.length - 1, at + by))].key);
    if (focus) strip.querySelector('[aria-checked="true"]').focus({ preventScroll: true });
  };
  strip.onclick = event => { const button = event.target.closest('button'); if (button && Math.abs(moved) < 6) choose(tool, button.dataset.key); };
  dial.onpointerdown = event => { start = event.clientX; moved = 0; };
  dial.onpointermove = event => {
    if (start === undefined) return;
    moved = event.clientX - start;
    if (Math.abs(moved) < 6) return;
    if (!dial.hasPointerCapture(event.pointerId)) dial.setPointerCapture(event.pointerId);
    strip.dataset.dragging = ''; strip.style.setProperty('--drag', moved + 'px');
  };
  dial.onpointerup = dial.onpointercancel = () => {
    if (start === undefined) return;
    start = undefined; delete strip.dataset.dragging; strip.style.removeProperty('--drag');
    if (Math.abs(moved) >= 6) step(-Math.round(moved / 116));
  };
  dial.addEventListener('scroll', () => { dial.scrollLeft = 0; });
  dial.onkeydown = event => {
    const by = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1, Home: -99, End: 99 }[event.key];
    if (by) { event.preventDefault(); return step(by, true); }
    if (!/^[\d.]$/.test(event.key)) return;
    typed = (event.timeStamp - typedAt < 900 ? typed : '') + event.key; typedAt = event.timeStamp;
    const hit = options(tool).findLast(item => item.key !== 'system' && (item.key.startsWith(typed) || item.big.startsWith(typed)));
    if (hit) { choose(tool, hit.key); strip.querySelector('[aria-checked="true"]').focus({ preventScroll: true }); }
  };
}

function expand(tool) {
  open = tool;
  for (const plate of $('plates').children) {
    const on = plate.dataset.tool === tool;
    plate.toggleAttribute('data-open', on);
    plate.querySelector('.plate-face').setAttribute('aria-expanded', on);
  }
}

function paint(tool) {
  const plate = $('plates').querySelector(`[data-tool="${tool}"]`), state = resolve(tool, draft);
  const loading = job?.tool === tool && state.missing;
  plate.toggleAttribute('data-lit', Boolean(state.lit)); plate.toggleAttribute('data-missing', Boolean(state.missing && !loading));
  plate.toggleAttribute('data-loading', Boolean(loading)); plate.toggleAttribute('data-long', !state.plain && state.short.length > 2); plate.toggleAttribute('data-plain', Boolean(state.plain));
  for (const box of plate.querySelectorAll('.digits')) setDigits(box, state.short);
  plate.querySelector('.plate-full').textContent = loading ? 'Downloading…' : state.full + (state.item && tool === 'java' ? ' · ' + state.item.from : '');
  plate.querySelector('.plate-source').textContent = state.source;
  const strip = plate.querySelector('.dial-strip'), list = options(tool), focused = strip.contains(document.activeElement);
  strip.style.setProperty('--at', Math.max(0, list.findIndex(item => item.key === state.key)));
  const signature = JSON.stringify(list);
  if (strip.signature !== signature) {
    strip.signature = signature;
    strip.innerHTML = list.map(item => `<button type="button" role="radio" data-key="${item.key}"${item.wanted ? ' data-wanted' : ''}${item.gone ? ' data-gone' : ''}><b>${item.big}</b><small>${item.small}</small></button>`).join('');
  }
  for (const button of strip.children) { const on = button.dataset.key === state.key; button.setAttribute('aria-checked', on); button.tabIndex = on ? 0 : -1; }
  if (focused) strip.querySelector('[aria-checked="true"]')?.focus({ preventScroll: true });
  const foot = plate.querySelector('.dial-foot');
  if (loading) { foot.innerHTML = '<span></span><button class="key small" type="button">Cancel Download</button>'; foot.lastChild.onclick = () => { job.cancelled = true; }; }
  else if (state.missing) {
    foot.innerHTML = `<span>${text(plate.dataset.error || 'Temurin 17.0.16 from adoptium.net, about 190 MB')}</span><button class="key small primary" type="button">${plate.dataset.error ? 'Try Again' : 'Download'}</button>`;
    foot.lastChild.onclick = () => download(tool);
  } else if (draft.pick[tool] && (draft.want[tool] || draft.wrapper[tool])) {
    foot.innerHTML = '<span>◆ is what the project asks for</span><button class="key small" type="button">Use Detected</button>';
    foot.lastChild.onclick = () => { delete draft.pick[tool]; paint(tool); pulse(tool); strip.querySelector('[aria-checked="true"]').focus({ preventScroll: true }); };
  } else foot.innerHTML = draft.want[tool] || draft.wrapper[tool] ? '<span>◆ is what the project asks for</span>' : '<span>Drag, use the arrow keys or type a version</span>';
  paintOutcome(tool); drawWire();
}

function manifest(state) {
  const rows = [], paths = [];
  for (const tool of order) {
    const found = resolve(tool, state);
    if (!found.item) continue;
    if (tool !== 'node') rows.push([tool, { java: 'JAVA_HOME', maven: 'MAVEN_HOME', gradle: 'GRADLE_HOME' }[tool], found.item.home]);
    paths.push([tool, 'PATH starts with', found.item.home + (tool === 'node' ? '' : '\\bin')]);
  }
  return [...rows, ...paths, ...state.vars.filter(([name]) => name).map(([name, value]) => ['', name, value])];
}

function paintOutcome(changed) {
  $('manifest').innerHTML = manifest(draft).map(([tool, name, value]) => `<div data-tool="${tool}"${tool && tool === changed ? ' data-new' : ''}><dt>${text(name)}</dt><dd>${text(value)}</dd></div>`).join('') || '<div><dt>No changes</dt><dd>The system environment</dd></div>';
  const used = order.map(tool => [tool, resolve(tool, draft)]).filter(([, found]) => found.lit || found.missing);
  const parts = used.map(([tool, found]) => `<b data-tool="${tool}"${found.missing ? ' data-missing' : ''}>${names[tool]} ${found.short}</b>`);
  $('lo-line').innerHTML = parts.length ? (used.some(([, found]) => found.missing) ? 'Needs ' : 'Runs on ') + parts.join(', ').replace(/, (?=[^,]*$)/, ' and ') + '.' : 'Runs on whatever the system has.';
}

// The line of light: each plate's own wire drops to one bus that feeds the terminal below.
function drawWire(tool) {
  const box = $('wire').getBoundingClientRect();
  if (!box.width || !draft) return;
  const target = Math.min(120, box.width / 4);
  const paths = [...$('plates').children].map((plate, index) => {
    const bounds = plate.getBoundingClientRect(), x = bounds.left + 32 - box.left, y = 14 + index * 6;
    const end = target + index * 7, turn = Math.sign(end - x) * Math.min(6, Math.abs(end - x) / 2);
    return [plate.dataset.tool, `M${x} 0V${y - 6}Q${x} ${y} ${x + turn} ${y}H${end - turn}Q${end} ${y} ${end} ${y + 6}V46`];
  });
  $('wire').innerHTML = paths.map(([name, d]) => `<path data-tool="${name}" d="${d}"${resolve(name, draft).item ? ' data-lit' : ''}/>`).join('')
    + (tool ? `<path class="pulse" d="${paths.find(([name]) => name === tool)[1]}"/>` : '');
}
function pulse(tool) { if (!still() && resolve(tool, draft).item) drawWire(tool); }

async function download(tool) {
  const plate = $('plates').querySelector(`[data-tool="${tool}"]`), wanted = draft.want[tool][0], mine = job = { tool };
  const fails = $('d-result').value === 'fail';
  delete plate.dataset.error; paint(tool); plate.querySelector('.dial-foot button').focus();
  for (let done = 0; done <= 100 && !mine.cancelled; done += 1.6) {
    if (fails && done > 62) break;
    plate.style.setProperty('--fill', done);
    plate.querySelector('.dial-foot span').textContent = Math.round(done * 1.9) + ' of 190 MB';
    await wait(45);
  }
  job = null;
  if (mine.cancelled || fails) {
    if (fails && !mine.cancelled) plate.dataset.error = 'The checksum did not match. Nothing was installed.';
    plate.style.setProperty('--fill', 0); paint(tool); if (open === tool) plate.querySelector('.dial-foot button')?.focus(); return;
  }
  installed[tool].push(downloads[wanted]);
  installed[tool].sort((a, b) => major(a.version) - major(b.version));
  plate.style.removeProperty('--fill'); paint(tool); pulse(tool);
  plate.dataset.flash = ''; setTimeout(() => delete plate.dataset.flash, 700);
  if (open === tool) plate.querySelector('[aria-checked="true"]').focus({ preventScroll: true });
}

function paintVars() {
  $('vars').innerHTML = draft.vars.map(([name, value], index) => `<div class="var"><input aria-label="Variable ${index + 1} name" placeholder="NAME" spellcheck="false" autocomplete="off" value="${text(name)}"><span class="eq" aria-hidden="true">=</span><input aria-label="Variable ${index + 1} value" placeholder="value" spellcheck="false" autocomplete="off" value="${text(value)}"><button class="key square" type="button" aria-label="Remove ${text(name) || 'variable'}">${glyph('close')}</button></div>`).join('');
  [...$('vars').children].forEach((row, index) => {
    const [name, , value, remove] = row.children;
    name.oninput = value.oninput = () => { draft.vars[index] = [name.value.trim(), value.value]; paintOutcome(); name.removeAttribute('aria-invalid'); status(); };
    remove.onclick = () => { draft.vars.splice(index, 1); paintVars(); paintOutcome(); $('var-add').focus(); };
  });
}
function status(message, bad) { $('lo-status').textContent = message || 'Open terminals keep their versions until you restart them.'; $('lo-status').toggleAttribute('data-bad', Boolean(bad)); }

function openLoadout() {
  draft = structuredClone(project);
  $('loadout').dataset.color = project.color; $('lo-name').textContent = project.name; $('lo-icon').innerHTML = glyph(project.icon);
  build(); paintVars(); status();
  if (!$('loadout').open) $('loadout').showModal();
  order.forEach(tool => paint(tool));
  expand(order.find(tool => resolve(tool, draft).missing) || null);
  requestAnimationFrame(() => drawWire());
}
function closeLoadout() { if (job) job.cancelled = true; $('loadout').close(); $('chip').focus(); }
function save() {
  const seen = new Set();
  for (const [index, [name]] of draft.vars.entries()) {
    const why = !/^[A-Za-z_]\w*$/.test(name) ? 'Use letters, digits and _ in a variable name.' : /^(PATH|JAVA_HOME|MAVEN_HOME|GRADLE_HOME|JOVTERM_.*)$/i.test(name) ? name + ' is set by JovTerm.' : seen.has(name.toUpperCase()) ? name + ' is there twice.' : '';
    if (why) { const field = $('vars').children[index].children[0]; field.setAttribute('aria-invalid', 'true'); field.focus(); return status(why, true); }
    seen.add(name.toUpperCase());
  }
  Object.assign(project, { pick: draft.pick, vars: draft.vars });
  closeLoadout(); shell();
}

// The sample terminal
let runToken = 0;
const prompt = () => `PS ${project.folder}> `;
function shell() {
  runToken++; state();
  const java = resolve('java', project), node = resolve('node', project);
  $('space-name').textContent = project.name; $('space-icon').innerHTML = glyph(project.icon); $('space-icon').parentElement.dataset.color = project.color; $('pane-path').textContent = project.folder;
  $('screen').innerHTML = `${prompt()}<b>java</b> -version\nopenjdk version "${java.item?.version || '21.0.3 (system)'}"\n${prompt()}<b>node</b> -v\nv${node.item?.version || '22.23.3 (system)'}\n${prompt()}`;
  const used = order.map(tool => [tool, resolve(tool, project)]).filter(([, found]) => found.lit || found.missing);
  $('chip').innerHTML = '<span class="sr">Loadout:</span>' + (used.map(([tool, found]) => `<span data-tool="${tool}"${found.missing ? ' data-missing' : ''}>${glyph(tool)}<span class="sr">${names[tool]}</span>${found.short}${found.missing ? ' missing' : ''}</span>`).join('') || 'System');
  $('chip-card').innerHTML = used.map(([tool, found]) => `<div data-tool="${tool}">${glyph(tool)}<strong>${names[tool]} ${found.missing ? found.short : found.full}</strong><span class="muted">${found.source}</span><small>${text(found.item?.home || (found.missing ? 'Not installed. This terminal uses the system version.' : 'gradlew or mvnw picks it'))}</small></div>`).join('');
  delete $('chip').dataset.lock; $('chip').offsetWidth; $('chip').dataset.lock = '';
}
function state(name, message) {
  for (const id of ['pane', 'tab-mark', 'island']) { if (name) $(id).dataset.state = name; else delete $(id).dataset.state; }
  $('island').hidden = !name; $('island').textContent = message || ''; $('d-run').textContent = name ? 'Stop app' : 'Start app'; $('tab-name').textContent = name ? project.run : 'PowerShell';
}
async function start() {
  if ($('pane').dataset.state) { runToken++; state(); $('screen').append('^C\n' + prompt()); return; }
  const mine = ++runToken, spring = project.run.startsWith('mvn');
  const say = html => { $('screen').insertAdjacentHTML('beforeend', html); $('screen').scrollTop = 1e6; };
  say(`<b>${project.run}</b>\n`); state('run', project.run);
  for (const line of spring ? ['[INFO] Scanning for projects...', '[INFO] Building billing 4.2.0', 'Starting BillingApplication using Java 1.8.0_211'] : ['> dev', '> vite', '']) { await wait(900); if (mine !== runToken) return; say(line + '\n'); }
  await wait(1300); if (mine !== runToken) return;
  say(spring ? '<i>Started BillingApplication in 4.0 seconds</i>\n' : '  <i>VITE ready in 612 ms</i>\n\n  Local: <u>http://localhost:5173/</u>\n');
  state('live', `Live · ${spring ? 'BillingApplication' : 'localhost:5173'} · 4 s`);
}

let touring = 0;
async function tour() {
  if (touring) { touring = 0; $('caption').hidden = true; $('d-tour').textContent = 'Play tour'; return; }
  const mine = touring = Date.now(); $('d-tour').textContent = 'Stop tour';
  if (job) job.cancelled = true;
  if ($('loadout').open) $('loadout').close();
  const caption = $('caption');
  const say = async (message, ms) => { ($('loadout').open ? $('loadout') : document.body).append(caption); caption.hidden = false; caption.textContent = message; await wait(ms); if (touring !== mine) throw 0; };
  const go = index => { view('pane'); project = projects[index]; $('d-project').value = index; shell(); };
  try {
    root.dataset.kit = $('d-kit').value = 'new'; view('github'); await say('New buttons: what you press stands up, what you type in is sunk', 2400);
    for (const id of ['issues', 'inbox', 'pulls']) { gitTabs.choose(id); await say('One lit key slides to the tab you choose', 1300); }
    go(0); await say('Each terminal shows what its project runs on', 2600);
    openLoadout(); await say('The project’s loadout: four tools, one glance', 3000);
    expand('java'); await say('Open one and turn the dial', 1900);
    for (const key of ['11.0.24', '8.0.211', '25.0.1']) { choose('java', key); await say('The version rolls in and feeds the terminal below', 1500); }
    choose('java', '21.0.12'); expand('node'); await say('◆ marks what the project asks for', 2200);
    closeLoadout(); go(1); await say('Another project, at the same time, on Java 8 and Node 10', 3200);
    $('d-result').value = 'ok'; installed.java = installed.java.filter(item => major(item.version) !== '17'); go(2); openLoadout(); await say('Atlas needs Java 17, and it is not here', 2800);
    const done = download('java'); await say('Downloading fills the number with real progress', 3600); await done; await say('Locked in', 2200);
    save(); await say('Saved. New terminals start with it', 2200);
    start(); await say('Start the app and carry on elsewhere', 4600); await say('It tells you the moment the app is live', 4200);
  } catch (error) { if (error) throw error; }
  if (touring === mine) { touring = 0; caption.hidden = true; $('d-tour').textContent = 'Play tour'; }
}

$('d-project').innerHTML = projects.map((item, index) => `<option value="${index}">${item.name}</option>`).join('');
$('d-project').onchange = event => { project = projects[event.target.value]; shell(); };
$('d-theme').onchange = event => { root.dataset.theme = event.target.value; };
$('d-fx').onchange = event => { root.dataset.fx = event.target.value; };
$('d-open').onclick = $('chip').onclick = openLoadout; $('d-run').onclick = start; $('d-tour').onclick = tour;
$('lo-close').onclick = $('lo-cancel').onclick = closeLoadout; $('lo-save').onclick = save;
$('loadout').oncancel = event => { event.preventDefault(); closeLoadout(); };
$('lo-rescan').addEventListener('worked', () => status('Found ' + order.reduce((sum, tool) => sum + installed[tool].length, 0) + ' installed versions.'));
$('var-add').onclick = () => { draft.vars.push(['', '']); paintVars(); $('vars').lastChild.firstChild.focus(); };

// Buttons, tabs and search. Sample data only.
document.querySelectorAll('i[data-g]').forEach(mark => { mark.outerHTML = glyph(mark.dataset.g); });
const views = [...document.querySelectorAll('[data-view]')];
function view(id) {
  for (const tab of views) { const on = tab.dataset.view === id; tab.setAttribute('aria-pressed', on); $(tab.dataset.view).hidden = !on; }
  gitTabs.place(); boardTabs.place();
}
function segmented(box, list, changed) {
  box.innerHTML = '<span class="seg-thumb"></span>' + list.map(item => `<button type="button" data-id="${item.id}">${glyph(item.icon)}${item.name}${item.count ? ` <span data-count>${item.count}<span class="sr"> unread</span></span>` : ''}</button>`).join('');
  const buttons = [...box.querySelectorAll('button')];
  const place = () => { const on = box.querySelector('[aria-pressed="true"]'); if (!on?.offsetWidth) return; box.style.setProperty('--x', on.offsetLeft + 'px'); box.style.setProperty('--w', on.offsetWidth + 'px'); };
  const choose = id => { for (const button of buttons) button.setAttribute('aria-pressed', button.dataset.id === id); place(); changed?.(id); };
  box.onclick = event => { const button = event.target.closest('button'); if (button) choose(button.dataset.id); };
  return { choose, place };
}
const git = {
  pulls: { states: ['Open', 'Merged', 'All'], items: [['Open', 214, 'Checkout: keep the basket after sign-in', 'mira', '2 h'], ['Open', 211, 'Use Java 21 records for order events', 'jonas', '5 h'], ['Open', 208, 'Faster product search on slow connections', 'ada', '1 d'], ['Merged', 205, 'Upgrade Vite', 'mira', '2 d'], ['Merged', 199, 'Remove the old payment page', 'jonas', '4 d']] },
  issues: { states: ['Open', 'Closed', 'All'], items: [['Open', 213, 'Prices round wrongly in Swiss francs', 'ada', '3 h'], ['Open', 207, 'Search forgets the chosen category', 'mira', '1 d'], ['Closed', 190, 'Order mail arrives twice', 'jonas', '6 d']] },
  actions: { states: ['All', 'Passed', 'Failed'], items: [['Passed', 881, 'Build and test', 'main', '20 min'], ['Failed', 880, 'Build and test', 'fast-search', '1 h'], ['Passed', 879, 'Deploy preview', 'keep-basket', '2 h']] },
  inbox: { states: ['Unread', 'All'], items: [['Unread', 214, 'mira asked for your review', 'Checkout', '2 h'], ['Unread', 880, 'Build failed on fast-search', 'Actions', '1 h'], ['Read', 199, 'jonas merged your branch', 'Payment', '4 d']] },
};
const tones = { Open: 'node', Passed: 'node', Merged: 'maven', Closed: 'maven', Unread: 'gradle', Failed: 'java' };
let gitView = 'pulls';
function paintGit() {
  const state = $('git-state').value, find = $('git-find').value.trim().toLowerCase();
  const rows = git[gitView].items.filter(item => (state === 'All' || item[0] === state) && item.slice(1, 4).join(' ').toLowerCase().includes(find));
  $('git-list').innerHTML = rows.map(([kind, number, title, who, age]) => `<li data-tool="${tones[kind] || ''}">${glyph({ pulls: 'pull', issues: 'issue', actions: 'action', inbox: 'inbox' }[gitView])}<div><strong>${title}</strong><small>#${number} · ${who} · ${kind}</small></div><small>${age}</small></li>`).join('') || '<li style="display:block;height:auto"><p>Nothing matches. Clear the search or show All.</p></li>';
}
const gitViews = [{ id: 'pulls', name: 'Pull requests', icon: 'pull' }, { id: 'issues', name: 'Issues', icon: 'issue' }, { id: 'actions', name: 'Actions', icon: 'action' }, { id: 'inbox', name: 'Inbox', icon: 'inbox', count: 2 }];
const fillStates = (select, list) => { select.innerHTML = list.map(name => `<option>${name}</option>`).join(''); };
const gitTabs = segmented($('git-tabs'), gitViews, id => { gitView = id; fillStates($('git-state'), git[id].states); paintGit(); });
const boardTabs = segmented($('board-tabs'), gitViews);
fillStates($('board-state'), git.pulls.states); gitTabs.choose('pulls'); boardTabs.choose('issues');
$('git-state').onchange = $('git-find').oninput = paintGit;
for (const tab of views) tab.onclick = () => view(tab.dataset.view);
document.querySelectorAll('.finder .clear').forEach(button => { button.onclick = () => { const field = button.previousElementSibling; field.value = ''; field.dispatchEvent(new Event('input')); field.focus(); }; });
document.querySelectorAll('[data-toggle]').forEach(button => { button.onclick = () => button.setAttribute('aria-pressed', button.getAttribute('aria-pressed') !== 'true'); });
document.querySelectorAll('.switch').forEach(button => { button.onclick = () => button.setAttribute('aria-checked', button.getAttribute('aria-checked') !== 'true'); });
document.querySelectorAll('[data-work]').forEach(button => { button.addEventListener('click', async () => {
  if (button.getAttribute('aria-busy') === 'true') return;
  const icon = name => { button.querySelector('.icon').outerHTML = glyph(name); };
  delete button.dataset.done; icon('refresh'); button.setAttribute('aria-busy', 'true'); await wait(1600);
  button.removeAttribute('aria-busy'); button.dataset.done = ''; icon('check'); button.dispatchEvent(new Event('worked')); await wait(1400);
  if (button.getAttribute('aria-busy') !== 'true') { delete button.dataset.done; icon('refresh'); }
}); });
// The light under a key follows the pointer.
addEventListener('pointermove', event => {
  const key = root.dataset.fx === 'full' && event.target.closest?.('.key');
  if (key) key.style.setProperty('--px', event.offsetX + 'px');
}, { passive: true });
$('d-kit').onchange = event => { root.dataset.kit = event.target.value; gitTabs.place(); boardTabs.place(); };
addEventListener('resize', () => { drawWire(); gitTabs.place(); boardTabs.place(); });
const query = new URLSearchParams(location.search);
if (query.get('theme')) $('d-theme').value = root.dataset.theme = query.get('theme');
if (query.get('fx')) $('d-fx').value = root.dataset.fx = query.get('fx');
if (query.get('project')) { $('d-project').value = query.get('project'); project = projects[query.get('project')] || project; }
shell();
if (query.get('kit')) $('d-kit').value = root.dataset.kit = query.get('kit');
if (query.get('view')) view(query.get('view')); else gitTabs.place();
