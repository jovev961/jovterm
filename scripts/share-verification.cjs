// Phone access end to end with the real app, a real shell and the real phone page: turn phone access on,
// pair a phone-sized window through the pairing link, share a terminal, and check the snapshot, live output
// under heavy load (every line, in order), typing from the phone, read-only refusal, reconnecting, resize,
// closing the terminal and turning access off. Tailscale is not needed: without it the service answers on
// 127.0.0.1 only. Writes captures to screenshots/ios/ and the desktop's to screenshots/macos/ or screenshots/ui/.
// Run with `npm run verify:share`.
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const assert = require('node:assert/strict');
const { setTimeout: wait } = require('node:timers/promises');
const { nativeImage, app, protocol, dialog, BrowserWindow, nativeTheme, session } = require('electron');
const repo = path.join(__dirname, '..');
protocol.registerSchemesAsPrivileged([require(repo + '/src/main/backgrounds').privilegedScheme]);
// Its own port and no Tailscale, so a JovTerm already sharing on this computer and the tailnet are left alone.
const localPort = 47899;
process.env.JOVTERM_SHARE_PORT = String(localPort);
process.env.JOVTERM_SHARE_TAILSCALE = 'off';

const iphone = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const phoneShots = path.join(repo, 'screenshots', 'ios');
const desktopShots = path.join(repo, 'screenshots', process.platform === 'darwin' ? 'macos' : 'ui');
const confirms = [];
dialog.showMessageBox = async (_, options) => { confirms.push(options.title); return { response: 1 }; };

// An expression that is true once any line of the active terminal's buffer holds `text`.
const screenHas = text => `(() => { const b = activeSession().term.buffer.active; for (let i = 0; i < b.length; i++) if (b.getLine(i)?.translateToString(true).includes(${JSON.stringify(text)})) return true; return false; })()`;

function request(method, pathname, { cookie, body } = {}) {
  return new Promise((resolve, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const req = http.request({ host: '127.0.0.1', port: localPort, method, path: pathname, agent: false, headers: {
      Host: '127.0.0.1:' + localPort, 'X-JovTerm': '1', 'User-Agent': iphone,
      ...(cookie ? { Cookie: cookie } : {}), ...(data ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data) } : {}),
    } }, res => {
      const chunks = [];
      res.on('data', chunk => chunks.push(chunk));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, text: Buffer.concat(chunks).toString() }));
    });
    req.on('error', reject);
    req.end(data);
  });
}

function viewer(id, cookie) {
  const events = [];
  const req = http.get({ host: '127.0.0.1', port: localPort, path: '/api/attach/' + id, agent: false, headers: { Host: '127.0.0.1:' + localPort, Cookie: cookie } }, res => {
    let buffer = '';
    res.setEncoding('utf8');
    res.on('data', chunk => {
      buffer += chunk;
      let index;
      while ((index = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, index);
        buffer = buffer.slice(index + 2);
        const name = /^event: (.*)$/m.exec(block)?.[1];
        if (name) events.push({ event: name, data: JSON.parse(/^data: (.*)$/m.exec(block)[1]) });
      }
    });
  });
  req.on('error', () => {});
  return { events, close: () => req.destroy(), text: () => events.filter(item => item.event === 'data').map(item => item.data).join('') };
}

(async () => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'jovterm-share-'));
  app.setPath('userData', path.join(root, 'profile'));
  await fs.mkdir(phoneShots, { recursive: true });
  await fs.mkdir(desktopShots, { recursive: true });
  let main;
  app.on('browser-window-created', (_, win) => {
    if (main) return;
    main = win;
    win.webContents.setBackgroundThrottling(false);
    const js = source => win.webContents.executeJavaScript(source);
    const until = async (expression, limit = 15000) => {
      for (let i = 0; i < limit / 50; i++) { if (await js(expression)) return; await wait(50); }
      throw new Error('Timed out: ' + expression);
    };
    const shot = async name => fs.writeFile(path.join(desktopShots, name + '.png'), (await win.capturePage()).toPNG());
    win.webContents.once('did-finish-load', async () => {
      let phone;
      try {
        win.setSize(1280, 800);
        await until('activeSession()?.state === "running"');
        await wait(800);
        const id = await js('active.current.dataset.id');
        assert.equal(await js(`document.querySelector('.phone-tool').hidden`), true, 'the header tool is hidden while phone access is off');

        console.log('step 1');

        // 1. Turning phone access on asks first, then serves the page on 127.0.0.1 only.
        await js(`openPhoneSettings(); $('phone-access').click()`);
        await until('phoneStatus.enabled');
        assert.deepEqual(confirms, ['Phone access']);
        assert.equal(await js(`document.querySelector('.phone-tool').hidden`), false);
        assert.equal((await request('GET', '/')).status, 200);
        assert.equal((await request('GET', '/api/sessions')).status, 401);
        console.log('Tailscale: ' + await js('$("phone-tailscale").textContent'));

        console.log('step 2');

        // 2. Pair a phone-sized window through the pairing link, as the Camera app would open it.
        await js(`$('phone-pair').click()`);
        await until(`!$('phone-code').hidden`);
        const link = await js(`$('phone-url').textContent`);
        assert.match(link, new RegExp('^http://127\\.0\\.0\\.1:' + localPort + '/#pair=[\\w-]{43}$'));
        nativeTheme.themeSource = 'dark';
        await wait(500);
        await shot('phone-settings-dark');
        const phoneSession = session.fromPartition('jovterm-phone-check');
        phoneSession.setUserAgent(iphone);
        phone = new BrowserWindow({ width: 390, height: 760, show: true, webPreferences: { session: phoneSession, sandbox: true, contextIsolation: true } });
        const phoneJs = source => phone.webContents.executeJavaScript(source);
        // A hidden or unfocused window can hand back its last frame; repaint first.
        const phoneShot = async () => { phone.webContents.invalidate(); await phoneJs('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))'); await wait(150); return phone.capturePage(); };
        phone.webContents.setBackgroundThrottling(false);
        const phoneUntil = async expression => {
          for (let i = 0; i < 300; i++) { if (await phoneJs(expression).catch(() => false)) return; await wait(50); }
          throw new Error('Phone timed out: ' + expression);
        };
        await phone.loadURL(link);
        await phoneUntil(`document.getElementById('message').textContent.includes('Nothing is shared yet')`);
        assert.equal(await phoneJs('location.hash'), '', 'the code leaves the address');
        const [cookie] = (await phoneSession.cookies.get({ name: 'jov_device' })).map(item => item.name + '=' + item.value);
        assert.ok(cookie, 'the phone holds a device cookie');
        await until('phoneStatus.devices.length === 1');
        assert.equal(await js('phoneStatus.devices[0].name'), 'iPhone');
        assert.equal((await request('POST', '/api/pair', { body: { code: link.split('#pair=')[1] } })).status, 403, 'the code works once');
        await phoneShot().then(image => fs.writeFile(path.join(phoneShots, 'phone-empty-dark.png'), image.toPNG()));

        console.log('step 3');

        // 3. Share the terminal so the phone can type. The phone's list shows it.
        await js(`activeSession().term.focus(); window.jov.input(${JSON.stringify(id)}, 'printf "desktop-%s\\\\n" ready\\r')`);
        await until(screenHas('desktop-ready'));
        await js(`$('preferences').close(); setPhoneShare(active, active.current, activeSession(), ${JSON.stringify(id)}, 'type')`);
        await until(`phoneStatus.shares.length === 1 && document.querySelector('.phone-tool').dataset.phone === 'type'`);
        await phoneJs(`loadList()`);
        await phoneUntil(`document.querySelectorAll('#shares button').length === 1`);

        console.log('step 4');

        // 4. The phone opens it: the snapshot shows what the desktop shows.
        await phoneJs(`document.querySelector('#shares button').click()`);
        await phoneUntil(`term && term.buffer.active.length > 0 && [...Array(term.rows).keys()].some(row => term.buffer.active.getLine(row + term.buffer.active.viewportY)?.translateToString(true).includes('desktop-ready'))`);
        await until('phoneStatus.shares[0].viewers === 1');
        for (const theme of ['dark', 'light']) {
          nativeTheme.themeSource = theme;
          await wait(400);
          await phoneShot().then(image => fs.writeFile(path.join(phoneShots, 'phone-terminal-' + theme + '.png'), image.toPNG()));
        }
        nativeTheme.themeSource = 'system';
        // The phone closes the page and comes back: still paired, and the same terminal opens by itself.
        const [kept] = await phoneSession.cookies.get({ name: 'jov_device' });
        assert.ok(!kept.session && kept.expirationDate > Date.now() / 1000 + 86400, 'the cookie outlives the page');
        const phonePage = phone.webContents.getURL();
        await phone.loadURL('about:blank');
        await until('phoneStatus.shares[0].viewers === 0');
        await phone.loadURL(phonePage);
        await phoneUntil(`current?.id === ${JSON.stringify(id)} && document.getElementById('state').hidden && !document.getElementById('terminal-view').hidden`);
        await until('phoneStatus.shares[0].viewers === 1');
        assert.equal(await js('phoneStatus.devices.length'), 1);
        // A stream that ended for good is opened again.
        await phoneJs(`stream.close(); document.dispatchEvent(new Event('visibilitychange')); void 0`);
        await phoneUntil(`stream.readyState === EventSource.OPEN && document.getElementById('state').hidden`);
        await until('phoneStatus.shares[0].viewers === 1');

        console.log('step 5');

        // 5. Heavy output reaches a second viewer complete and in order.
        const watcher = viewer(id, cookie);
        for (let i = 0; i < 100 && !watcher.events.some(item => item.event === 'snapshot'); i++) await wait(50);
        const started = performance.now();
        await js(`window.jov.input(${JSON.stringify(id)}, 'seq 1 200000; echo seq-done\\r')`);
        for (let i = 0; i < 1200 && !watcher.text().includes('seq-done\r\n'); i++) await wait(50);
        const elapsed = Math.round(performance.now() - started);
        const numbers = watcher.text().split(/\r?\n/).map(line => line.trim()).filter(line => /^\d+$/.test(line)).map(Number);
        const start = numbers.indexOf(1);
        assert.ok(start >= 0, 'the first line arrived');
        const run = numbers.slice(start, start + 200000);
        assert.equal(run.length, 200000, 'every line arrived');
        assert.ok(run.every((value, index) => value === index + 1), 'lines arrived in order');
        console.log('Heavy output: 200,000 lines to the desktop and two phones in ' + elapsed + ' ms.');

        // 5b. On the phone, a vertical swipe scrolls the history and Latest returns to the live end.
        await phoneUntil(`[...Array(term.rows).keys()].some(row => term.buffer.active.getLine(row + term.buffer.active.viewportY)?.translateToString(true).includes('seq-done'))`);
        const bottom = await phoneJs('term.buffer.active.viewportY');
        const tap = phone.webContents.debugger;
        tap.attach('1.3');
        const box = await phoneJs(`(() => { const r = document.getElementById('screen').getBoundingClientRect(); return { x: Math.round(r.left + r.width / 2), top: Math.round(r.top + 60), bottom: Math.round(r.bottom - 60) }; })()`);
        await tap.sendCommand('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x, y: box.top }] });
        for (let step = 1; step <= 10; step++) {
          await tap.sendCommand('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: box.x, y: box.top + Math.round((box.bottom - box.top) * step / 10) }] });
          await wait(16);
        }
        await tap.sendCommand('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        tap.detach();
        await phoneUntil(`term.buffer.active.viewportY < ${bottom} - 10 && !document.getElementById('latest').hidden`);
        console.log('Touch scroll: ' + (bottom - await phoneJs('term.buffer.active.viewportY')) + ' lines up from the end.');
        await phoneShot().then(image => fs.writeFile(path.join(phoneShots, 'phone-scrolled-dark.png'), image.toPNG()));
        await phoneJs(`document.getElementById('latest').click()`);
        await phoneUntil(`term.buffer.active.viewportY === term.buffer.active.baseY && document.getElementById('latest').hidden`);

        win.setSize(760, 800);
        await phoneUntil(`term.cols < 90`);
        // 5c. Pinching changes the text size; Fit width fits the desktop's columns; full screen hides the bars.
        const pinchStart = await phoneJs('fontSize');
        tap.attach('1.3');
        const middle = box.x;
        const centre = Math.round((box.top + box.bottom) / 2);
        await tap.sendCommand('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: middle - 30, y: centre, id: 1 }, { x: middle + 30, y: centre, id: 2 }] });
        for (let step = 1; step <= 8; step++) {
          await tap.sendCommand('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: middle - 30 - step * 10, y: centre, id: 1 }, { x: middle + 30 + step * 10, y: centre, id: 2 }] });
          await wait(16);
        }
        await tap.sendCommand('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        tap.detach();
        const pinched = await phoneJs('fontSize');
        assert.ok(pinched > pinchStart + 2, 'pinching out enlarges the text (' + pinchStart + ' → ' + pinched + ')');
        assert.equal(await phoneJs('term.options.fontSize'), pinched);
        await phoneJs(`document.getElementById('view').click(); document.getElementById('fit').click()`);
        await wait(300);
        const fit = await phoneJs(`({ size: fontSize, screen: term.element.querySelector('.xterm-screen').clientWidth, room: document.getElementById('screen').clientWidth })`);
        assert.ok(fit.size === 5 || (fit.screen <= fit.room && fit.screen > fit.room * 0.8), 'Fit width fills the width: ' + JSON.stringify(fit));
        await phoneShot().then(image => fs.writeFile(path.join(phoneShots, 'phone-fit-width-dark.png'), image.toPNG()));
        await phoneJs(`document.getElementById('fullscreen').click()`);
        await phoneUntil(`document.body.classList.contains('immersive') && getComputedStyle(document.querySelector('.bar')).display === 'none' && !document.getElementById('exit-full').hidden`);
        await phoneShot().then(image => fs.writeFile(path.join(phoneShots, 'phone-fullscreen-dark.png'), image.toPNG()));
        await phoneJs(`document.getElementById('exit-full').click()`);
        await phoneUntil(`!document.body.classList.contains('immersive') && getComputedStyle(document.querySelector('.bar')).display !== 'none'`);
        console.log('Pinch ' + pinchStart + ' → ' + pinched + ' pt, Fit width ' + fit.size + ' pt, full screen on and off.');

        // 5d. The tab's background on the desktop shows on the phone behind a see-through terminal, and goes again.
        const mediaId = '5f0c2a9e-7d41-4b6a-9e3f-2c8d1a7b6e50.png';
        const [w, h] = [240, 400];
        const pixels = Buffer.alloc(w * h * 4);
        // Bright, busy and high-contrast, like snow on rock: the worst case behind white text.
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const v = (x * 7919 + y * 104729) % 97 > 40 ? 250 : 40; pixels.set([v, v, Math.min(255, v + 20), 255], (y * w + x) * 4); }
        await fs.mkdir(path.join(root, 'profile', 'backgrounds'), { recursive: true });
        await fs.writeFile(path.join(root, 'profile', 'backgrounds', mediaId), nativeImage.createFromBitmap(pixels, { width: w, height: h }).toPNG());
        await phoneJs(`document.getElementById('latest').click()`);
        await js(`setTabMedia(active, '${mediaId}')`);
        await phoneUntil(`document.getElementById('terminal-view').classList.contains('with-backdrop') && document.querySelector('#backdrop > div')?.style.backgroundImage.includes('/api/media/')`);
        const backdropUrl = await phoneJs(`getComputedStyle(document.querySelector('#backdrop > div')).backgroundImage.match(/url\\("(.*)"\\)/)[1]`);
        assert.ok(!backdropUrl.includes(mediaId), 'the phone never sees the file id');
        assert.equal(await phoneJs(`fetch(${JSON.stringify(backdropUrl)}).then(r => r.status + ' ' + r.headers.get('content-type'))`), '200 image/png');
        assert.equal(await phoneJs('term.options.theme.background'), '#00000000');
        assert.equal(await phoneJs(`document.getElementById('terminal-view').dataset.bg`), 'readable', 'readable by default');
        assert.equal(await phoneJs(`getComputedStyle(document.getElementById('terminal-view')).getPropertyValue('--look-alpha').trim()`), '85%');
        await wait(400);
        await phoneShot().then(image => fs.writeFile(path.join(phoneShots, 'phone-background-dark.png'), image.toPNG()));
        await phoneJs(`document.getElementById('view').click(); document.getElementById('bg-mode').click()`);
        assert.equal(await phoneJs(`document.getElementById('terminal-view').dataset.bg + ' ' + getComputedStyle(document.getElementById('terminal-view')).getPropertyValue('--look-alpha').trim()`), 'desktop 55%');
        await wait(300);
        await phoneShot().then(image => fs.writeFile(path.join(phoneShots, 'phone-background-desktop-dark.png'), image.toPNG()));
        await phoneJs(`document.getElementById('bg-mode').click()`);
        await phoneUntil(`document.getElementById('backdrop').hidden && term.options.theme.background.length === 7`);
        await phoneJs(`document.getElementById('bg-mode').click(); document.getElementById('view').click()`);
        await phoneUntil(`!document.getElementById('backdrop').hidden && localStorage.getItem('background') === 'readable'`);
        await js(`setTabMedia(active, 'none')`);
        await phoneUntil(`!document.getElementById('terminal-view').classList.contains('with-backdrop') && document.getElementById('backdrop').hidden && term.options.theme.background.length === 7`);
        console.log('Background: shown on the phone, then removed.');

        // 5e. On its side, the phone keeps the height for the terminal: header and keys share one bottom row.
        phone.setContentSize(844, 390);
        await phoneUntil(`innerWidth === 844 && document.body.classList.contains('in-terminal')`);
        await wait(300);
        const landscape = await phoneJs(`({ screen: document.getElementById('screen').getBoundingClientRect().height, bar: document.querySelector('.bar').getBoundingClientRect().top, keys: document.getElementById('keys').getBoundingClientRect().top, height: innerHeight })`);
        assert.ok(landscape.screen / landscape.height > 0.8, 'the terminal keeps most of the height: ' + JSON.stringify(landscape));
        assert.equal(Math.round(landscape.bar), Math.round(landscape.keys), 'header and keys share a row');
        await phoneShot().then(image => fs.writeFile(path.join(phoneShots, 'phone-landscape-dark.png'), image.toPNG()));
        console.log('Landscape: terminal ' + Math.round(100 * landscape.screen / landscape.height) + '% of the height.');
        // The desktop's rows are taller than the phone: the command line stays in sight as output arrives,
        // and a downward swipe first pans up over the rows, then into the history.
        await phoneJs(`setFontSize(13)`);
        await js(`window.jov.input(${JSON.stringify(id)}, 'clear; for i in $(seq 1 80); do echo row-$i; done\\r')`);
        await phoneUntil(`[1, 2, 3, 4].some(back => term.buffer.active.getLine(term.buffer.active.baseY + term.buffer.active.cursorY - back)?.translateToString(true).includes('row-80'))`);
        await wait(300);
        const cursorInView = `(() => { const s = document.getElementById('screen'); const top = 6 + term.buffer.active.cursorY * lineHeight(); return s.scrollHeight > s.clientHeight + 50 && top >= s.scrollTop && top + lineHeight() <= s.scrollTop + s.clientHeight + 1; })()`;
        await phoneUntil(cursorInView);
        await phoneShot().then(image => fs.writeFile(path.join(phoneShots, 'phone-landscape-prompt-dark.png'), image.toPNG()));
        const panStart = await phoneJs(`({ top: document.getElementById('screen').scrollTop, y: term.buffer.active.viewportY })`);
        tap.attach('1.3');
        await tap.sendCommand('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: 400, y: 60 }] });
        for (let step = 1; step <= 4; step++) {
          await tap.sendCommand('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: 400, y: 60 + step * 20 }] });
          await wait(16);
        }
        await tap.sendCommand('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
        tap.detach();
        await wait(1500);
        const panEnd = await phoneJs(`({ top: document.getElementById('screen').scrollTop, y: term.buffer.active.viewportY })`);
        assert.ok(panEnd.top < panStart.top, "the swipe pans over the rows first: " + JSON.stringify({ panStart, panEnd }));
        await phoneJs(`document.getElementById('latest').click(); document.getElementById('screen').scrollTop = 1e6`);
        await phoneJs(`setFontSize(11)`);
        phone.setContentSize(390, 760);
        await phoneUntil(`innerWidth === 390`);

        console.log('step 6');

        // 6. Typing from the phone reaches the shell; the desktop marks the tool while it happens.
        assert.equal((await request('POST', '/api/input/' + id, { cookie, body: { data: 'echo "from-$((40+2))-phone"\r' } })).status, 204);
        await until(screenHas('from-42-phone'));
        assert.equal(await js(`document.querySelector('.phone-tool').classList.contains('phone-typing')`), true);
        await shot('phone-tool-typing-dark');
        for (const theme of ['light', 'midnight', 'dark']) {
          await js(`$('theme').value = '${theme}'; $('theme').dispatchEvent(new Event('change'))`);
          if (theme !== 'dark') { await wait(300); await shot('phone-tool-' + theme); }
        }

        console.log('step 7');

        // 7. Read only refuses input; the open phone hides its key row.
        await js(`setPhoneShare(active, active.current, activeSession(), ${JSON.stringify(id)}, 'read')`);
        await phoneUntil(`document.getElementById('keys').hidden && document.getElementById('badge').textContent === 'Read only'`);
        assert.equal((await request('POST', '/api/input/' + id, { cookie, body: { data: 'echo nope\r' } })).status, 403);

        console.log('step 8');

        // 8. A viewer that reconnects gets the current screen again.
        watcher.close();
        const again = viewer(id, cookie);
        for (let i = 0; i < 100 && !again.events.some(item => item.event === 'snapshot'); i++) await wait(50);
        assert.match(again.events.find(item => item.event === 'snapshot').data.screen, /from-42-phone/);

        console.log('step 9');

        // 9. Resizing the desktop resizes the phone's terminal.
        const before = await phoneJs('term.cols');
        win.setSize(1000, 800);
        await phoneUntil(`term.cols !== ${before}`);
        assert.ok(again.events.some(item => item.event === 'resize'));

        console.log('step 10');

        // 10. Closing the terminal ends the share on every phone.
        await js('addTab(); void 0');
        await until('activeSession()?.state === "running"');
        await js(`closePane(tabs[0], tabs[0].current).then(() => undefined)`);
        for (let i = 0; i < 100 && !again.events.some(item => item.event === 'end'); i++) await wait(50);
        assert.deepEqual(again.events.at(-1), { event: 'end', data: { reason: 'closed' } });
        await phoneUntil(`document.getElementById('state').textContent.includes('closed on the computer')`);
        await until('phoneStatus.shares.length === 0');
        again.close();

        console.log('step 11');

        // 11. Revoking the phone and turning access off.
        await js(`openPhoneSettings()`);
        await js(`document.querySelector('#phone-devices button').click()`);
        await until('phoneStatus.devices.length === 0');
        assert.equal((await request('GET', '/api/sessions', { cookie })).status, 401);
        await shot('phone-settings-revoked-dark');
        await js(`$('phone-access').click()`);
        await until('!phoneStatus.enabled');
        await assert.rejects(request('GET', '/'), /ECONNREFUSED/);
        assert.equal(await js(`[...document.querySelectorAll('.phone-tool')].every(tool => tool.hidden)`), true);
        console.log('Phone access verified.');
      } catch (error) {
        console.error(error);
        process.exitCode = 1;
      } finally {
        phone?.destroy();
        await js('for (const pane of document.querySelectorAll(".pane")) workspaceWidgets.get(pane)?.dispose()').catch(() => {});
        app.exit(process.exitCode || 0);
      }
    });
  });
  require('../src/main/app.js');
})();
