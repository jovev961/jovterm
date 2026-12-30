'use strict';

// Tells when an app started in a terminal is ready, from the startup line its framework prints. Only known lines
// count, only while a command runs, and only when it still runs a moment later: printing an old log ends before
// that. The output is untrusted text; what is read from it is shown and never run or opened.
const readyDelay = 1500;
const readyTail = 2048;
// Enough for a long build before the start; a command that prints more is no longer read.
const readyBudget = 4 * 1024 * 1024;

// Programs that show other programs' output, and those with a screen or a session of their own.
const readyViewers = /^(?:cat|bat|type|gc|get-content|tail|head|less|more|most|lnav|grep|egrep|rg|ag|findstr|select-string|sls|awk|sed|echo|printf|write-output|write-host|journalctl|vim?|nvim|nano|emacs|man|git|ssh|mosh|telnet|tmux|screen|claude|codex|gemini|aider)(?:\.exe|\.cmd)?$/i;

function readyWatched(command) {
  const text = String(command || '').trim().replace(/^(?:sudo|time|nohup)\s+/, '');
  const program = text.split(/\s+/)[0].split(/[\\/]/).pop().replace(/^["'&]+|["']+$/g, '');
  // docker logs -f, docker compose logs, kubectl logs
  return Boolean(program) && !readyViewers.test(program) && !/^(?:docker|podman|kubectl|oc|heroku|fly)\b.*\slogs\b/i.test(text);
}

// Each rule: the line, and `after`, a line that must have come before it.
const readyMarks = [
  ['next', /^\W*Next\.js v?\d/],
  ['webpack', /\[webpack-dev-server\] /],
  ['nuxt', /^\W*Nuxt v?\d/],
  ['angular', /^\W*Application bundle generation complete\./],
];
const readyRules = [
  { app: 'Spring Boot', line: /\bStarted ([\w$.]{1,80}) in [\d.,]+ seconds \((?:JVM|process) running for /, name: 1 },
  { app: 'Quarkus', line: /\(powered by Quarkus [^)]{1,40}\) started in [\d.,]+s\./ },
  { app: 'Micronaut', line: /\bStartup completed in [\d.,]+ ?ms\. Server Running: / },
  { app: 'Tomcat', line: /\bServer startup in \[?[\d.,]+\]? (?:milliseconds|ms)\b/ },
  { app: 'Vite', line: /^\W*VITE v\d\S*(?: +[\w-]{1,40})? +ready in [\d.,]+ ?m?s\b/ },
  { app: 'Astro', line: /^\W*astro +v\d\S* +ready in [\d.,]+ ?m?s\b/ },
  { app: 'Next.js', line: /^\W*Ready in [\d.,]+ ?(?:ms|s|min)\b/, after: 'next' },
  { app: 'Next.js', line: /^\W*ready\W+started server on \S+, url: / },
  { app: 'Angular', line: /\bAngular Live Development Server is listening on / },
  { app: 'Angular', line: /^\W*Local: +https?:/, after: 'angular' },
  { app: 'webpack', line: /\bwebpack \d\S* compiled (?:successfully|with \d+ warnings?) in [\d.,]+ ?m?s\b/, after: 'webpack' },
  { app: 'Nuxt', line: /\bNitro (?:server )?built in [\d.,]+ ?m?s\b/, after: 'nuxt' },
];
// One quick test for a whole batch, so heavy output costs little.
const readyHint = /[Ss]tarted |[Ss]tartup|ready|Ready|Local|Loopback|Next\.js|Nuxt|Nitro|webpack|Application bundle|listening/;
const readyPort = /\b(?:Tomcat|Netty|Jetty|Undertow)(?: web server)? started on ports?(?:\(s\):|:)? (\d{1,5})(?: \((https?)\))?/;
const readyLocal = /(?:\bLocal:? +|\bLoopback: |\bListening on: |\bServer Running: |, url: |\bopen your browser on )(https?:\/\/[^\s,]{1,200})/;

// Escape sequences out; a cursor move to another row, which ConPTY sends in place of a line break, is one.
function readyText(raw) {
  return raw
    .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '')
    .replace(/\x1b\[(\d*)C/g, (_, count) => ' '.repeat(Math.min(Number(count) || 1, 80)))
    .replace(/\x1b\[[\d;]*[HfBEd]/g, '\n')
    .replace(/\x1b(?:\[[\d;:?<=>!]*[ -/]*[@-~]|[()][\w]|[=>78cDEHM])/g, '')
    .replace(/\r+\n/g, '\n')
    .replace(/[\x00-\x08\x0b-\x1f\x7f]/g, '');
}

// An address worth showing: without credentials or query, and by a name a browser can open.
function readyAddress(value) {
  try {
    const url = new URL(value);
    if (!/^https?:$/.test(url.protocol)) return '';
    const host = ['0.0.0.0', '[::]', '[::1]', '127.0.0.1'].includes(url.hostname) ? 'localhost' : url.hostname;
    return (url.protocol + '//' + host + (url.port ? ':' + url.port : '') + (url.pathname === '/' ? '' : url.pathname)).slice(0, 80);
  } catch { return ''; }
}

// A shell that reports no prompts, as over SSH: its prompt and the command, read from the row at Enter.
function readyPrompt(row) {
  const match = /^(.{0,200}?[$#%>\u276f\u00bb]) +(\S.*)$/.exec(row);
  return match ? { prompt: match[1], command: match[2] } : undefined;
}

// `ready({ app, name, address, elapsed })` is called once for a command. `still` says whether the
// command still runs, where nothing else tells of its end. `clock` and `later` are replaced in tests.
function createReadyWatch(ready, { clock = () => performance.now(), later = setTimeout, cancel = clearTimeout } = {}) {
  let run;
  let timer;
  let settle;
  function stop() {
    run = undefined;
    cancel(timer);
    cancel(settle);
  }
  function read(line) {
    // Compose, concurrently and Turborepo put the service in front of each line.
    const text = line.replace(/^\s*(?:\[[\w@/.:-]{1,40}\]\s+(?=\S)|[\w@/.:-]{1,60}\s+\|\s)/, '').slice(0, 1000);
    const local = readyLocal.exec(text);
    if (local) run.address ||= readyAddress(local[1]);
    const port = readyPort.exec(text);
    if (port) run.address ||= readyAddress((port[2] || 'http') + '://localhost:' + port[1]);
    if (run.found) return;
    for (const [mark, pattern] of readyMarks) if (pattern.test(text)) run.marks.add(mark);
    for (const rule of readyRules) {
      if (rule.after && !run.marks.has(rule.after)) continue;
      const match = rule.line.exec(text);
      if (!match) continue;
      run.found = { app: rule.app, name: rule.name ? match[rule.name].split('.').pop() : '', elapsed: clock() - run.since };
      const current = run;
      // The address may follow the line, as with Vite.
      timer = later(() => {
        if (run !== current) return;
        const { found, address, still } = run;
        stop();
        if (still()) ready({ ...found, address });
      }, readyDelay);
      return;
    }
  }
  return {
    start(command, still = () => true) {
      stop();
      if (readyWatched(command)) run = { since: clock(), tail: '', size: 0, marks: new Set(), address: '', still, found: undefined };
    },
    stop,
    feed(data) {
      if (!run) return;
      run.size += data.length;
      if (run.size > readyBudget && !run.found) return stop();
      const raw = run.tail + data;
      cancel(settle);
      const end = Math.max(raw.lastIndexOf('\n'), lastRowMove(raw));
      const whole = end < 0 ? '' : raw.slice(0, end + 1);
      run.tail = raw.slice(end + 1).slice(-readyTail);
      if (whole && readyHint.test(whole)) for (const line of readyText(whole).split('\n')) if (readyHint.test(line)) read(line);
      // A last line without a break is read once the output rests.
      if (run?.tail && readyHint.test(run.tail)) {
        const current = run;
        settle = later(() => {
          if (run !== current) return;
          const rest = run.tail;
          run.tail = '';
          for (const line of readyText(rest).split('\n')) read(line);
        }, 300);
      }
    },
  };
}

// Where the last cursor move to another row ends in `raw`, or -1.
function lastRowMove(raw) {
  let last = -1;
  for (const match of raw.matchAll(/\x1b\[[\d;]*[HfBEd]/g)) last = match.index + match[0].length - 1;
  return last;
}

if (typeof module !== 'undefined') module.exports = { createReadyWatch, readyWatched, readyPrompt, readyText, readyAddress };
