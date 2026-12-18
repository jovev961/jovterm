'use strict';
// JovTerm UI draft: helpers, icons and the blocks (terminal, monitor, Git, Docker, files, launchpad).
// Everything here is simulated: no shell, no Git, no Docker. It shows how the blocks should look and move.

const $ = id => document.getElementById(id);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const rand = (a, b) => a + Math.random() * (b - a);
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const uid = (() => { let n = 0; return () => 'n' + (++n); })();
const fx = () => document.documentElement.dataset.fx;

function el(tag, attrs = {}, ...kids) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs)) {
    if (value == null || value === false) continue;
    if (key === 'class') node.className = value;
    else if (key === 'html') node.innerHTML = value;
    else if (key === 'text') node.textContent = value;
    else if (key === 'style') node.style.cssText = value;
    else if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else node.setAttribute(key, value === true ? '' : value);
  }
  for (const kid of kids.flat()) if (kid != null && kid !== false) node.append(kid);
  return node;
}

const ICONS = {
  terminal: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="m7 9 3 3-3 3M13 15h4"/>',
  files: '<path d="M3 7a2 2 0 0 1 2-2h4l2 2.5h8a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>',
  doc: '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h4"/>',
  monitor: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M6.5 12.5H9l1.8-4 2.6 7 1.8-3h2.3"/>',
  processes: '<rect x="4" y="3" width="6" height="5" rx="1"/><rect x="14" y="10" width="6" height="4" rx="1"/><rect x="14" y="17" width="6" height="4" rx="1"/><path d="M7 8v9a2 2 0 0 0 2 2h5M7 12h7"/>',
  command: '<path d="M8 5.5v13l10-6.5z"/>',
  git: '<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="8" r="2.5"/><path d="M6 8.5v7M18 10.5c0 4-5 3.5-9 4.5-1.5.4-2.5 1-3 1.5"/>',
  docker: '<path d="M3 13h18c0 4-3 7-8 7H9c-3.5 0-6-3-6-7z"/><path d="M6 10h3v3H6zM10 10h3v3h-3zM14 10h3v3h-3zM10 6h3v3.500h-3z"/>',
  ssh: '<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4M9 10h6m-2.5-2.500L15 10l-2.5 2.5"/>',
  serial: '<rect x="3" y="8" width="18" height="9" rx="2.5"/><path d="M7.5 11.500h.01M10.5 11.500h.01M13.5 11.500h.01M16.5 11.500h.01M9 14h.01M12 14h.01M15 14h.01"/>',
  network: '<rect x="9" y="3" width="6" height="5" rx="1"/><rect x="3" y="16" width="6" height="5" rx="1"/><rect x="15" y="16" width="6" height="5" rx="1"/><path d="M12 8v4M6 16v-2a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v2"/>',
  github: '<circle cx="6" cy="6" r="2.5"/><circle cx="6" cy="18" r="2.5"/><circle cx="18" cy="18" r="2.5"/><path d="M6 8.500v7M18 15.500V10a3 3 0 0 0-3-3h-3m2-2.500L11.5 7 14 9.5"/>',
  jira: '<path d="M3 9V7a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v2a3 3 0 0 0 0 6v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-2a3 3 0 0 0 0-6z"/><path d="M14 5v2M14 11v2M14 17v2"/>',
  browser: '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3z"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>',
  palette: '<path d="M9 6.500A2.5 2.5 0 1 0 6.5 9h11A2.5 2.5 0 1 0 15 6.500v11a2.5 2.5 0 1 0 2.5-2.500h-11A2.5 2.5 0 1 0 9 17.500z"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  chevron: '<path d="m6 9 6 6 6-6"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  check: '<path d="m5 12.5 4.5 4.500L19 7.5"/>',
  splitr: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M12 4v16"/>',
  splitd: '<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M3 12h18"/>',
  magnify: '<path d="M14 4h6v6M10 20H4v-6M20 4l-7 7M4 20l7-7"/>',
  grid: '<rect x="3" y="3" width="7.5" height="7.5" rx="1.5"/><rect x="13.5" y="3" width="7.5" height="7.5" rx="1.5"/><rect x="3" y="13.5" width="7.5" height="7.5" rx="1.5"/><rect x="13.5" y="13.5" width="7.5" height="7.5" rx="1.5"/>',
  layers: '<path d="m12 3 9 5-9 5-9-5z"/><path d="m3 13 9 5 9-5"/>',
  look: '<circle cx="12" cy="12" r="9"/><path d="M12 3v18a9 9 0 0 0 0-18z" fill="currentColor"/>',
  zen: '<path d="M4 9V6a2 2 0 0 1 2-2h3M15 4h3a2 2 0 0 1 2 2v3M20 15v3a2 2 0 0 1-2 2h-3M9 20H6a2 2 0 0 1-2-2v-3"/>',
  copy: '<rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V6a2 2 0 0 0-2-2H6a2 2 0 0 0-2 2v8a2 2 0 0 0 2 2h2"/>',
  rerun: '<path d="M4 12a8 8 0 1 0 2.6-5.900M4 4v4.500h4.5"/>',
  warn: '<path d="M12 4 2.8 19.500h18.400z"/><path d="M12 10v4M12 17h.01"/>',
  bolt: '<path d="M13 3 5 13.500h6L10 21l8-10.500h-6z"/>',
  host: '<rect x="3" y="4" width="18" height="7" rx="2"/><rect x="3" y="13" width="18" height="7" rx="2"/><path d="M7 7.500h.01M7 16.500h.01"/>',
  stash: '<path d="M4 8h16v10a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2zM3 4h18v4H3zM10 12h4"/>',
};
const icon = (name, cls = '') => `<svg class="icon ${cls}" viewBox="0 0 24 24" aria-hidden="true">${ICONS[name] || ICONS.terminal}</svg>`;

// One small bus so the chrome can react to what blocks do.
const bus = {
  map: new Map(),
  on(name, fn) { (this.map.get(name) || this.map.set(name, []).get(name)).push(fn); },
  emit(name, data) { for (const fn of this.map.get(name) || []) fn(data); },
};
const jobs = new Set();

// A hovered row gets one highlight that glides to it instead of blinking from row to row.
function glide(list, selector = '.row') {
  const hi = el('i', { class: 'glide' });
  list.prepend(hi);
  const to = row => { hi.style.opacity = 1; hi.style.height = row.offsetHeight + 'px'; hi.style.transform = `translateY(${row.offsetTop}px)`; };
  list.addEventListener('pointermove', event => {
    const row = event.target.closest(selector);
    if (row && list.contains(row)) to(row);
  });
  list.addEventListener('pointerleave', () => { hi.style.opacity = 0; });
  return { to, hide() { hi.style.opacity = 0; } };
}

function segmented(names, onPick) {
  const thumb = el('i');
  const seg = el('div', { class: 'seg', role: 'group' }, thumb);
  const buttons = names.map((name, index) => el('button', { type: 'button', text: name, 'aria-pressed': String(index === 0), onclick() { pick(index); onPick(name); } }));
  seg.append(...buttons);
  function place() {
    const on = buttons.find(button => button.getAttribute('aria-pressed') === 'true');
    if (!on.offsetWidth) return;
    thumb.style.width = on.offsetWidth + 'px';
    thumb.style.transform = `translateX(${on.offsetLeft}px)`;
  }
  function pick(index) {
    buttons.forEach((button, i) => button.setAttribute('aria-pressed', String(i === index)));
    place();
  }
  return { seg, place, pick };
}

// ---------- Terminal ----------
const HOME = { path: '~/code/jovterm', branch: 'main', extra: 'node 22' };
const pass = (suite, name) => `<span class="g">✔</span> <span class="d">${suite} ›</span> ${name} <span class="d">(${rand(0.4, 9).toFixed(1)}ms)</span>`;
const TESTS = [
  ['terminal', 'first chunk goes out at once'], ['terminal', 'later chunks wait about 4 ms'], ['terminal', 'queue stays under 16 Ki code units'],
  ['terminal', 'pending output flushes before exit'], ['shells', 'profiles on win32, darwin and linux'], ['shells', 'cmd prompt reports the folder'],
  ['util', 'pathKey folds case only on win32'], ['util', 'which finds programs installed later'], ['util', 'stopTree ends the whole tree'],
  ['askpass', 'named pipe on win32, socket elsewhere'], ['git', 'reads a bounded .git/HEAD'], ['git', 'graph lanes keep their colour'],
  ['git', 'partial commit keeps unchecked changes'], ['sftp', 'local side stays in granted folders'], ['sftp', 'relay copies between two hosts'],
  ['docker', 'one stats stream per engine'], ['docker', 'compose projects fold'], ['network', 'parses IPv6 listeners'],
  ['workspaces', 'legacy layouts still load'], ['workspaces', 'autorun never comes from a layout'], ['marks', 'prompt rows carry a mark'],
  ['marks', 'failed commands keep their exit code'], ['paste', 'control characters show as symbols'], ['broadcast', 'typing reaches every member'],
];
const SCRIPTS = {
  dev: [
    { cmd: 'git status -sb', out: ['<span class="g">## main</span>...<span class="r">origin/main</span> [<span class="g">ahead 2</span>]', ' <span class="r">M</span> src/renderer/style.css', ' <span class="r">M</span> src/renderer/core/chrome.js', '<span class="g">A </span> src/renderer/core/motion.js', '<span class="r">??</span> docs/plans/UI-PLAN.md'] },
    { cmd: 'npm test', job: 'npm test', pace: [70, 190], out: ['<span class="d">&gt; jovterm@0.4.1 test</span>', '<span class="d">&gt; node --test "tests/*.test.cjs"</span>', '', ...TESTS.map(([suite, name]) => () => pass(suite, name)), '', '<span class="b">ℹ</span> tests 24   <span class="g">pass 24</span>   fail 0', '<span class="b">ℹ</span> duration_ms 4126'] },
    { cmd: 'git log --oneline -5', out: ['<span class="y">e60c978</span> <span class="d">(</span><span class="c">HEAD -&gt; </span><span class="g">main</span><span class="d">,</span> <span class="r">origin/main</span><span class="d">)</span> Merge pull request #23', '<span class="y">a4b69de</span> Every platform: rule, CI on Windows, macOS and Ubuntu', '<span class="y">4d1451d</span> Merge pull request #22', '<span class="y">e45c39e</span> Do not cache npm in the self-hosted macOS release job', '<span class="y">3875440</span> Merge pull request #21'] },
    { cmd: 'npm run check', job: 'npm run check', pace: [300, 700], out: ['<span class="d">&gt; node scripts/check.cjs</span>', '', '187 files passed the syntax check.'] },
  ],
  verify: [
    { cmd: 'npm run verify:git', job: 'verify:git', pace: [260, 620], out: ['<span class="d">&gt; electron scripts/git-verification.cjs</span>', '', ...['nested repositories and a submodule', 'changelists', 'commit and partial commit', 'fetch, update and conflict abort', 'merge view', 'branch popup', 'log and graph', 'stash', 'interactive rebase', 'watcher lifecycle'].map(name => `<span class="g">✔</span> ${name}`), '', '<span class="g">10 checks passed.</span>'] },
    { cmd: 'npm run verify:terminal', job: 'verify:terminal', pace: [240, 560], exit: 1, out: ['<span class="d">&gt; electron scripts/terminal-verification.cjs</span>', '', '<span class="g">✔</span> command marks', '<span class="g">✔</span> file path links', '<span class="g">✔</span> scrollback and zoom', '<span class="r">✖ paste check: focus starts on Paste</span>', '  <span class="r">AssertionError</span>: expected focus on <span class="y">"Paste"</span>, got <span class="y">"Cancel"</span>', '  <span class="d">at paste (scripts/terminal-verification.cjs:214:9)</span>', '', '<span class="r">1 of 4 checks failed.</span>'] },
  ],
  logs: [
    { cmd: 'docker compose logs -f --tail 20', job: 'compose logs', pace: [120, 480], rest: 900, out: Array.from({ length: 30 }, () => () => {
      const [name, tone] = [['api', 'c'], ['db', 'm'], ['cache', 'y'], ['worker', 'b']][Math.floor(rand(0, 4))];
      const line = { api: () => `GET /v1/orders/${Math.floor(rand(1000, 9999))} <span class="g">200</span> ${rand(2, 40).toFixed(0)}ms`, db: () => `checkpoint complete: wrote ${Math.floor(rand(8, 90))} buffers`, cache: () => `${Math.floor(rand(1, 9))} changes in 60 seconds. Saving...`, worker: () => `job <span class="w">mail.send</span> done in ${rand(20, 300).toFixed(0)}ms` }[name]();
      return `<span class="${tone}">${name.padEnd(7)}</span><span class="d">|</span> ${line}`;
    }) },
  ],
  ssh: [
    { cmd: 'uptime', out: [' 14:02:11 up 41 days,  3:17,  2 users,  load average: 0.42, 0.38, 0.31'] },
    { cmd: 'sudo systemctl restart shop-api', job: 'restart shop-api', pace: [500, 900], out: ['<span class="d">Stopping shop-api.service...</span>', '<span class="d">Starting shop-api.service...</span>', '<span class="g">●</span> shop-api.service - active (running)'] },
    { cmd: 'journalctl -u shop-api -n 6 --no-pager', pace: [40, 120], out: ['<span class="d">14:02:19</span> listening on :8080', '<span class="d">14:02:19</span> connected to postgres', '<span class="d">14:02:20</span> cache warm: 1 204 keys', '<span class="d">14:02:24</span> <span class="g">ready</span> in 4.6s'] },
  ],
  plain: [
    { cmd: 'ls', out: ['<span class="b">docs</span>  <span class="b">scripts</span>  <span class="b">src</span>  <span class="b">tests</span>  AGENTS.md  CLAUDE.md  README.md  package.json'] },
    { cmd: 'node --version', out: ['v22.23.3'] },
    { cmd: 'git branch --show-current', out: ['main'] },
  ],
};
const FAIL = { cmd: 'npm run verify:terminal', job: 'verify:terminal', pace: [150, 380], exit: 1, forced: true, out: SCRIPTS.verify[1].out };

function makeTerminal(leaf, ui) {
  ui.title(leaf.title || 'PowerShell');
  const prompt = leaf.prompt || HOME;
  ui.meta(prompt.path);
  if (prompt.branch) ui.extra.append(el('span', { class: 'chip', html: icon('git') + prompt.branch }));
  const screen = el('div', { class: 'term' });
  const term = leaf.term = { leaf, screen, prompt, dead: false, failNext: false, wake: null };
  leaf.onlayout = () => { screen.scrollTop = screen.scrollHeight; };
  leaf.dispose = () => { term.dead = true; term.wake?.(); };
  runScript(term, SCRIPTS[leaf.script] || SCRIPTS.plain);
  return screen;
}

async function runScript(term, script) {
  for (let i = 0; !term.dead; i++) {
    const card = promptCard(term);
    await Promise.race([sleep(i ? script[(i - 1) % script.length].rest || rand(2200, 4200) : rand(700, 1500) + (term.leaf.delay || 0)), new Promise(resolve => { term.wake = resolve; })]);
    if (term.dead) return;
    const step = term.failNext ? FAIL : script[i % script.length];
    if (term.failNext) { term.failNext = false; i--; }
    await runCommand(term, card, step);
  }
}

function promptCard(term) {
  const { prompt, screen } = term;
  const status = el('span', { class: 'cmd-status' });
  const typed = el('span', { class: 'typed' }), ghost = el('span', { class: 'ghost' }), caret = el('i', { class: 'caret' });
  const line = el('div', { class: 'cmd-line' }, el('span', { class: 'sigil', text: '❯' }), typed, ghost, caret);
  const out = el('div', { class: 'cmd-out' });
  const node = el('div', { class: 'cmd', 'data-state': 'idle' },
    el('div', { class: 'cmd-meta' },
      el('span', { class: 'path', text: prompt.path }),
      prompt.branch && el('span', { class: 'git', html: icon('git') + prompt.branch }),
      prompt.extra && el('span', { text: prompt.extra }),
      status,
      el('span', { class: 'cmd-tools' }, el('button', { type: 'button', title: 'Copy command and output', 'aria-label': 'Copy command and output', html: icon('copy') }), el('button', { type: 'button', title: 'Run again', 'aria-label': 'Run again', html: icon('rerun') }))),
    line, out);
  screen.append(node);
  while (screen.children.length > 12) screen.firstChild.remove();
  screen.scrollTop = screen.scrollHeight;
  return { node, status, typed, ghost, caret, line, out };
}

async function runCommand(term, card, step) {
  const { screen, leaf } = term;
  const text = step.cmd;
  card.caret.classList.add('busy');
  for (let i = 1; i <= text.length; i++) {
    if (term.dead) return;
    card.typed.textContent = text.slice(0, i);
    card.ghost.textContent = i > 1 ? text.slice(i) : '';
    card.line.style.setProperty('--col', i);
    if (fx() !== 'off') await sleep(text[i - 1] === ' ' ? rand(70, 150) : rand(24, 88));
  }
  await sleep(240);
  card.caret.remove();
  card.node.dataset.state = 'running';
  const started = performance.now();
  const secs = () => ((performance.now() - started) / 1000).toFixed(1) + 's';
  card.status.innerHTML = '<i class="spin"></i><span>0.0s</span>';
  const clock = setInterval(() => { card.status.lastChild.textContent = secs(); }, 100);
  const job = step.job && { label: step.job, leaf, done: 0, total: step.out.length, state: 'running', forced: step.forced };
  if (job) { jobs.add(job); bus.emit('job', job); }
  const [low, high] = step.pace || [25, 70];
  for (const item of step.out) {
    await sleep(rand(low, high));
    if (term.dead) break;
    card.out.append(el('div', { html: (typeof item === 'function' ? item() : item) || '&nbsp;' }));
    screen.scrollTop = screen.scrollHeight;
    if (job) { job.done++; bus.emit('job', job); }
  }
  clearInterval(clock);
  const failed = Boolean(step.exit);
  card.node.dataset.state = failed ? 'fail' : 'ok';
  card.status.innerHTML = icon(failed ? 'close' : 'check', 'pop') + `<span>${failed ? 'exit ' + step.exit + ' · ' : ''}${secs()}</span>`;
  if (job) {
    job.state = failed ? 'fail' : 'ok';
    job.time = secs();
    jobs.delete(job);
    bus.emit('job', job);
  }
}

// ---------- System Monitor ----------
const tickers = new Set();
let tickTimer = 0;
function onTick(fn) {
  tickers.add(fn);
  tickTimer ||= setInterval(() => tickers.forEach(tick => tick()), 1000);
  return () => { tickers.delete(fn); if (!tickers.size) { clearInterval(tickTimer); tickTimer = 0; } };
}

function makeMonitor(leaf, ui) {
  ui.title('System Monitor');
  ui.meta(leaf.host ? leaf.host + ' · 3 min history' : '3 min history');
  const cores = el('span', { class: 'cores' }, Array.from({ length: 8 }, () => el('i')));
  const defs = [
    { label: 'CPU', side: cores, unit: '%', max: 100, v: 16, digits: 0, note: () => '8 cores',
      next: v => clamp(v + rand(-8, 8) + (12 + Math.min(jobs.size, 2) * 34 - v) * .3, 2, 98) },
    { label: 'Memory', side: '32 GiB', unit: 'GiB', max: 32, v: 12.7, digits: 1, note: v => `${Math.round(v / 32 * 100)}% · swap 1.6 GiB`,
      next: v => clamp(v + rand(-.35, .4) + (12.8 - v) * .05, 9, 22) },
    { label: 'Network', side: '↓ down', unit: 'MiB/s', max: 12, v: .6, digits: 1, note: v => `↑ ${(v * .12).toFixed(2)} MiB/s`,
      next: v => v > 3 ? (Math.random() < .62 ? clamp(v + rand(-2.2, 2), 3.2, 11) : v * .3) : Math.random() < .09 ? rand(5, 9.5) : clamp(v * .6 + rand(0, .6), .05, 3) },
  ];
  const cards = defs.map(def => {
    const data = Array.from({ length: 44 }, () => (def.v = def.next(def.v)));
    const value = el('div', { class: 'mon-value' }, '', el('small', { text: def.unit }));
    const sub = el('div', { class: 'mon-sub' });
    const head = el('i', { class: 'mon-head' });
    const chart = el('div', { class: 'mon-chart', html: '<svg viewBox="0 0 120 40" preserveAspectRatio="none" aria-hidden="true"><g><path class="area"/><path class="trace"/></g></svg>' }, head);
    const node = el('div', { class: 'mon-card' }, el('div', { class: 'mon-label' }, el('span', { text: def.label }), typeof def.side === 'string' ? el('span', { text: def.side }) : def.side), value, sub, chart);
    return { ...def, data, value, sub, head, node, g: chart.querySelector('g'), trace: chart.querySelector('.trace'), area: chart.querySelector('.area') };
  });
  const view = el('div', { class: 'mon' }, cards.map(card => card.node));
  function draw(card, animate) {
    const count = card.data.length, step = 120 / (count - 3);
    const points = card.data.map((v, i) => [(i - 1) * step, 38 - Math.min(1, v / card.max) * 33]);
    let d = `M${points[0][0]},${points[0][1].toFixed(2)}`;
    for (let i = 0; i < count - 1; i++) {
      const p0 = points[Math.max(0, i - 1)], p1 = points[i], p2 = points[i + 1], p3 = points[Math.min(count - 1, i + 2)];
      d += `C${(p1[0] + (p2[0] - p0[0]) / 6).toFixed(2)},${(p1[1] + (p2[1] - p0[1]) / 6).toFixed(2)} ${(p2[0] - (p3[0] - p1[0]) / 6).toFixed(2)},${(p2[1] - (p3[1] - p1[1]) / 6).toFixed(2)} ${p2[0].toFixed(2)},${p2[1].toFixed(2)}`;
    }
    card.trace.setAttribute('d', d);
    card.area.setAttribute('d', d + `V40H${points[0][0]}Z`);
    card.g.style.transition = 'none';
    card.g.style.transform = 'translateX(0)';
    if (animate) {
      card.g.getBoundingClientRect();
      card.g.style.transition = 'transform 1s linear';
      card.g.style.transform = `translateX(${-step}px)`;
    }
    card.head.style.top = (points[count - (animate ? 1 : 2)][1] / 40 * 100) + '%';
    const now = card.data[count - 1];
    card.value.firstChild.textContent = now.toFixed(card.digits);
    card.sub.textContent = card.note(now);
  }
  cards.forEach(card => draw(card, false));
  const stop = onTick(() => {
    if (!view.offsetParent) return;
    for (const card of cards) {
      card.data.push(card.v = card.next(card.v));
      card.data.shift();
      draw(card, fx() !== 'off');
    }
    for (const bar of cores.children) bar.style.height = clamp(cards[0].v + rand(-30, 30), 8, 100) + '%';
  });
  leaf.dispose = stop;
  return view;
}

// ---------- Git ----------
const COMMITS = [
  { h: 'e60c978', s: 'Merge pull request #23 from cross-platform-ci', lane: 0, merge: true, refs: [['main', 'head'], ['origin/main', 'remote']], when: '2h' },
  { h: 'a4b69de', s: 'Every platform: rule, CI on Windows, macOS and Ubuntu, Linux plan', lane: 1, when: '3h' },
  { h: '4d1451d', s: 'Merge pull request #22 from release-mac-no-npm-cache', lane: 0, merge: true, when: '1d' },
  { h: 'e45c39e', s: 'Do not cache npm in the self-hosted macOS release job', lane: 1, when: '1d' },
  { h: '3875440', s: 'Merge pull request #21 from release-0.4.1', lane: 0, merge: true, refs: [['v0.4.1', 'tag']], when: '2d' },
  { h: '9b1d0e2', s: 'Release 0.4.1', lane: 1, when: '2d' },
  { h: '4e80903', s: 'Type in several terminal blocks at once (T4)', lane: 0, when: '3d' },
  { h: '512bbf4', s: 'Terminal settings: scrollback, per-block zoom, Unicode 11 widths', lane: 0, when: '4d' },
  { h: '87a803a', s: 'Keep block text readable over background images', lane: 0, when: '5d' },
  { h: '1731508', s: 'File Viewer: Monaco editor and optional code intelligence', lane: 0, when: '6d' },
  { h: '6032ea8', s: 'Terminal paste check', lane: 0, when: '1w' },
  { h: '32be5ad', s: 'Terminal command marks and clickable file paths', lane: 0, when: '1w' },
];
const CHANGES = [['M', 'style.css', 'src/renderer', true], ['M', 'chrome.js', 'src/renderer/core', true], ['A', 'motion.js', 'src/renderer/core', true], ['M', 'DESIGN.md', 'docs', true], ['U', 'UI-PLAN.md', 'docs/plans', false]];

function makeGit(leaf, ui) {
  ui.title('jovterm');
  const views = {
    Commit() {
      const rows = el('div', { class: 'rows' },
        el('div', { class: 'row group', text: 'Changes · 5 files' }),
        CHANGES.map(([state, name, folder, on]) => el('div', { class: 'row' },
          el('span', { class: 'check' + (on ? '' : ' off'), html: icon('check') }), el('span', { class: 'st st-' + state, text: state === 'U' ? '?' : state }),
          el('span', { text: name, style: state === 'U' ? 'color: var(--ansi-red)' : state === 'A' ? 'color: var(--ansi-green)' : 'color: var(--ansi-blue)' }), el('span', { class: 'grow meta', text: folder }))));
      glide(rows, '.row:not(.group)');
      return el('div', { class: 'git-view' }, rows,
        el('div', { class: 'commit' }, el('div', { class: 'msg', text: 'Signal: motion tokens and block light' }),
          el('div', { class: 'acts' }, el('button', { class: 'btn primary', type: 'button', text: 'Commit' }), el('button', { class: 'btn', type: 'button', text: 'Commit and Push…' }), el('span', { class: 'meta', style: 'margin-left: auto; color: var(--faint); font-size: 11.5px', text: '4 of 5 files' }))));
    },
    Log() {
      const x = lane => 8 + lane * 15, y = row => row * 26 + 13;
      const tones = ['var(--teal)', 'var(--violet)', 'var(--warn)'];
      let paths = `<path style="stroke: var(--accent)" d="M${x(0)},${y(0)}V${y(COMMITS.length - 1) + 13}"/>`, dots = '', side = 0;
      COMMITS.forEach((commit, row) => {
        let tone = 'var(--accent)';
        if (commit.lane) {
          tone = tones[side++ % tones.length];
          paths += `<path style="stroke: ${tone}" d="M${x(0)},${y(row - 1)}C${x(0)},${y(row - 1) + 14} ${x(1)},${y(row) - 14} ${x(1)},${y(row)}C${x(1)},${y(row) + 14} ${x(0)},${y(row + 1) - 14} ${x(0)},${y(row + 1)}"/>`;
        }
        dots += `<circle cx="${x(commit.lane)}" cy="${y(row)}" r="3.4" style="fill: ${commit.merge ? 'var(--bg)' : tone}; stroke: ${commit.merge ? tone : 'var(--bg)'}; stroke-width: 1.6"/>`;
      });
      const rows = el('div', { class: 'rows log' }, COMMITS.map((commit, row) => el('div', { class: 'row' + (row === 0 ? ' sel' : '') },
        (commit.refs || []).map(([name, kind]) => el('span', { class: 'ref ' + kind, text: name })), el('span', { class: 'grow', text: commit.s }), el('span', { class: 'meta', text: commit.when }), el('span', { class: 'meta', text: commit.h }))));
      rows.insertAdjacentHTML('beforeend', `<svg height="${COMMITS.length * 26}" aria-hidden="true">${paths}${dots}</svg>`);
      glide(rows);
      return el('div', { class: 'git-view' }, rows);
    },
    Stashes() {
      return el('div', { class: 'git-view' }, el('div', { class: 'state', html: icon('stash') + '<b>No stashes</b><span>Stash Changes… puts your local changes aside.</span>' }));
    },
  };
  const body = el('div', { style: 'flex: 1; min-height: 0; display: flex; flex-direction: column' });
  const show = name => body.replaceChildren(views[name]());
  const control = segmented(Object.keys(views), show);
  ui.extra.append(control.seg, el('span', { class: 'chip', html: icon('git') + 'main ↑2' }));
  leaf.onlayout = control.place;
  control.pick(1);
  show('Log');
  return body;
}

// ---------- Docker ----------
const CONTAINERS = [['shop-api', 'node:22-alpine', 'Up 3 hours', 'up', 14, 212], ['shop-db', 'postgres:17', 'Up 3 hours', 'up', 4, 96], ['shop-cache', 'redis:7', 'Up 3 hours', 'up', 1, 12], ['shop-worker', 'node:22-alpine', 'Restarting', 'warn', 22, 148], ['traefik', 'traefik:v3.2', 'Up 9 days', 'up', 2, 41], ['mailpit', 'axllent/mailpit', 'Exited (0) 2 days ago', '', 0, 0]];
function makeDocker(leaf, ui) {
  ui.title('Docker');
  ui.meta('5 running · 6 total');
  const control = segmented(['Containers', 'Images', 'Volumes'], () => {});
  ui.extra.append(control.seg);
  leaf.onlayout = control.place;
  const meters = [];
  const rows = el('div', { class: 'rows' },
    el('div', { class: 'row group', html: icon('chevron') + '<span class="grow">shop · 3 of 4 running</span>' }),
    CONTAINERS.map(([name, image, status, state, cpu, memory], index) => {
      const bar = el('i'), cpuText = el('span', { class: 'num' }), memText = el('span', { class: 'num', text: memory ? memory + 'MiB' : '—' });
      if (state) meters.push({ bar, cpuText, cpu });
      else cpuText.textContent = '—';
      return el('div', { class: 'row' + (state ? '' : ' off'), style: index < 4 ? 'padding-left: 22px' : '' }, el('span', { class: 'dot ' + state }), el('b', { text: name, style: 'font-weight: 600; width: 96px' }),
        el('span', { class: 'meta grow', text: image + '  ·  ' + status }), el('span', { class: 'meter' }, bar), cpuText, memText);
    }));
  glide(rows, '.row:not(.group)');
  const paint = () => { for (const meter of meters) { const now = clamp(meter.cpu + rand(-meter.cpu * .6, meter.cpu * .9), 0, 100); meter.bar.style.width = Math.min(100, now * 2.2) + '%'; meter.cpuText.textContent = now.toFixed(0) + '%'; } };
  paint();
  leaf.dispose = onTick(() => { if (rows.offsetParent) paint(); });
  return rows;
}

// ---------- Files ----------
function makeFiles(leaf, ui) {
  ui.title('Files');
  ui.extra.append(el('span', { class: 'crumbs' }, ['~', 'code', 'jovterm'].map(part => el('span', { text: part }))));
  const entries = [['docs', 1, 'Dec 18', '—'], ['scripts', 1, 'Dec 17', '—'], ['src', 1, 'Dec 18', '—'], ['tests', 1, 'Dec 17', '—'], ['AGENTS.md', 0, 'Dec 17', '8.1k'], ['CLAUDE.md', 0, 'Dec 17', '19k'], ['README.md', 0, 'Dec 15', '6.4k'], ['package.json', 0, 'Dec 16', '3.2k']];
  const rows = el('div', { class: 'rows' }, entries.map(([name, folder, date, size]) => el('div', { class: 'row' },
    el('span', { html: icon(folder ? 'files' : 'doc', folder ? 'dir' : 'doc'), style: 'display: grid' }), el('span', { class: 'grow', text: name, style: 'font-weight: 600' }), el('span', { class: 'meta', text: date }), el('span', { class: 'meta', text: size, style: 'width: 38px; text-align: right' }))));
  glide(rows);
  return rows;
}

// ---------- Launchpad: what a new tab opens with ----------
function makeLaunchpad(leaf, ui) {
  ui.title('New tab');
  let index = 0;
  const tile = (name, detail, glyph, tone, make) => el('button', { class: 'tile', type: 'button', style: `--i: ${index++}; --tone: var(--${tone})`, onclick: () => bus.emit('replace', { leaf, make }) },
    el('span', { class: 'ico', html: icon(glyph) }), el('span', { class: 'txt' }, el('b', { text: name }), el('small', { text: detail })), index <= 9 && el('kbd', { text: String(index) }));
  const shell = (name, detail) => tile(name, detail, 'terminal', 'accent', () => ({ type: 'terminal', title: name, script: 'plain' }));
  const section = (title, tiles) => el('section', {}, el('h3', { text: title }), el('div', { class: 'tiles' }, tiles));
  const pad = el('div', { class: 'pad' },
    el('div', {}, el('h2', { html: 'Start <span class="grad-text">something</span>' }), el('p', { text: 'Pick a shell, a host, a project or a block.' })),
    section('Shells', [shell('PowerShell', 'pwsh 7.5'), shell('Command Prompt', 'cmd.exe'), shell('Ubuntu', 'WSL · bash'), shell('Git Bash', 'bash')]),
    section('SSH hosts', [tile('edge-01', 'deploy@10.0.4.21', 'host', 'teal', () => ({ type: 'terminal', title: 'edge-01', script: 'ssh', prompt: { path: 'deploy@edge-01:~' } })), tile('build-box', 'ci@build.internal', 'host', 'teal', () => ({ type: 'terminal', title: 'build-box', script: 'ssh', prompt: { path: 'ci@build-box:~' } }))]),
    section('Projects', [tile('jovterm', '~/code/jovterm', 'layers', 'violet', () => ({ type: 'terminal', script: 'dev' })), tile('shop', '~/code/shop', 'layers', 'violet', () => ({ type: 'terminal', script: 'logs', prompt: { path: '~/code/shop', branch: 'develop' } }))]),
    section('Blocks', [tile('Files', 'This PC or a host', 'files', 'ember', () => ({ type: 'files' })), tile('Git', 'Commit, log, stashes', 'git', 'ember', () => ({ type: 'git' })), tile('System Monitor', 'CPU, memory, network', 'monitor', 'ember', () => ({ type: 'monitor' })), tile('Docker', 'Containers and images', 'docker', 'ember', () => ({ type: 'docker' }))]));
  pad.addEventListener('pointermove', event => {
    const target = event.target.closest('.tile');
    if (!target) return;
    const box = target.getBoundingClientRect();
    target.style.setProperty('--mx', event.clientX - box.left + 'px');
    target.style.setProperty('--my', event.clientY - box.top + 'px');
  });
  return pad;
}

const WIDGETS = {
  terminal: { name: 'Terminal', icon: 'terminal', make: makeTerminal },
  files: { name: 'Files', icon: 'files', make: makeFiles },
  monitor: { name: 'System Monitor', icon: 'monitor', make: makeMonitor },
  processes: { name: 'Processes', icon: 'processes' },
  command: { name: 'Saved Command', icon: 'command' },
  git: { name: 'Git', icon: 'git', make: makeGit },
  docker: { name: 'Docker', icon: 'docker', make: makeDocker },
  ssh: { name: 'SSH Hosts', icon: 'ssh' },
  serial: { name: 'Serial', icon: 'serial' },
  network: { name: 'Network', icon: 'network' },
  github: { name: 'GitHub', icon: 'github' },
  jira: { name: 'Jira', icon: 'jira' },
  browser: { name: 'Browser', icon: 'browser' },
  launchpad: { name: 'New tab', icon: 'plus', make: makeLaunchpad, hidden: true },
};
function makeOther(leaf, ui) {
  const widget = WIDGETS[leaf.type];
  ui.title(widget.name);
  return el('div', { class: 'state', html: icon(widget.icon) + `<b>${widget.name}</b><span>Not drawn in this draft. It gets the same shell, light and motion.</span>` });
}
