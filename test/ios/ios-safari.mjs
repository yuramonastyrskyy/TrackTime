// TrackTime in real iPhone Safari, on the iOS Simulator: opens every screen,
// checks the layout and the buttons, connects a pretend LED board and times
// laps on a made-up clip. Runs on a Mac (.github/workflows/ios-safari.yml).
//
//   node test/ios/ios-safari.mjs [shots-dir]           a Mac with Xcode (safaridriver)
//   node test/ios/ios-safari.mjs [shots-dir] --local   the same steps in Chromium (Playwright), to
//                                                      check this script; it proves nothing about Safari
//   xvfb-run -a node test/ios/ios-safari.mjs [shots-dir] --webkit
//                                                      in WebKitGTK, Safari's engine on Linux; with
//                                                      FEATURES=-GetBoundingClientRectZoomed it measures
//                                                      zoomed elements like Safari 26.2
//   --only=timing                                      only the parts with that in their name
//   IOS_DEVICE="iPhone 17 Pro"                         which simulator
//
// The simulator has no Bluetooth, camera or App Store: the board is a stand-in
// for navigator.bluetooth and the camera is the demo mode's "Pick a video".
// Prints one line per check, saves a screenshot per step, exits 1 on a failure.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const args = process.argv.slice(2);
const local = args.includes('--local'), gtk = args.includes('--webkit');
const out = path.resolve(args.find((a) => !a.startsWith('--')) || 'ios-shots');
const DEVICE = process.env.IOS_DEVICE || 'iPhone 17 Pro';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.2 Mobile/15E148 Safari/604.1';
const PORT = 8126, WD = 4445;
fs.mkdirSync(out, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- the site, with a small script put in front of the page's own ----------
// Collects page errors; with ?board adds a pretend board to navigator.bluetooth.
const INJECT = `<script>
window.__errs = [];
// Frames the page was given, to tell a slow machine from a stuck frame loop.
window.__frames = { asked: 0, given: 0 };
const rvfc = HTMLVideoElement.prototype.requestVideoFrameCallback;
if (rvfc) HTMLVideoElement.prototype.requestVideoFrameCallback = function (f) { __frames.asked++; return rvfc.call(this, (...a) => { __frames.given++; f(...a); }); };
addEventListener('error', (e) => __errs.push(e.message ? e.message + ' ' + String(e.error && e.error.stack || '').split(/\\n/).slice(0, 5).join(' < ') : 'could not load ' + (e.target.src || e.target.href)), true);
addEventListener('unhandledrejection', (e) => __errs.push('rejected: ' + (e.reason && e.reason.message || e.reason)));
// Boxes in on-screen pixels: Safari 26.2 leaves the CSS zoom out (js/screenRect.js does this for the app).
window.__box = (el) => {
  const p = document.createElement('div');
  p.style.cssText = 'position:fixed;width:100px;height:1px;zoom:0.5';
  document.body.append(p);
  let z = 1;
  if (p.getBoundingClientRect().width > 75) for (let e = el; e; e = e.parentElement) z *= parseFloat(getComputedStyle(e).zoom) || 1;
  p.remove();
  const r = el.getBoundingClientRect();
  return new DOMRect(r.x * z, r.y * z, r.width * z, r.height * z);
};
window.__hadBluetooth = 'bluetooth' in navigator;
if (/[?&]board/.test(location.search)) {
  window.__wrote = [];
  const char = { writeValue: async (d) => { __wrote.push(new TextDecoder().decode(d)); } };
  const svc = { getCharacteristic: async (id) => { if (/^7a1e0002/.test(id)) return char; throw new Error('not there'); } };
  const dev = { name: 'TrackTime Board', addEventListener() {}, removeEventListener() {}, gatt: { connect: async () => ({ getPrimaryService: async () => svc }), disconnect() {} } };
  Object.defineProperty(navigator, 'bluetooth', { configurable: true, value: { requestDevice: async () => dev } });
}
</script>`;
const TYPES = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.m4a': 'audio/mp4', '.mp4': 'video/mp4', '.woff2': 'font/woff2' };
const server = http.createServer((req, res) => {
  // Everything is under /preview/, where ?demo swaps the camera for "Pick a video".
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname).replace(/^\/preview\//, '/');
  if (p.endsWith('/')) p += 'index.html';
  const file = path.join(root, p);
  if (p === '/sw.js' || !file.startsWith(root + path.sep) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end(); return; }
  let body = fs.readFileSync(file);
  if (p === '/index.html') body = Buffer.from(String(body).replace(/<script src="https:\/\/telegram[^>]*><\/script>/, '').replace('<head>', `<head>${INJECT}`));
  res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-store' });
  res.end(body);
});

// ---------- drivers: { go(url), js(fn, ...args), tap(selector), shot(name), close() } ----------
async function safari() {
  const devices = Object.values(JSON.parse(execFileSync('xcrun', ['simctl', 'list', 'devices', 'available', '-j'], { encoding: 'utf8' })).devices).flat();
  const dev = devices.findLast((d) => d.name === DEVICE);
  if (!dev) throw new Error(`No simulator called ${DEVICE}. There are: ${[...new Set(devices.map((d) => d.name))].join(', ')}`);
  console.log(`simulator ${dev.name} ${dev.udid}`);
  if (dev.state !== 'Booted') execFileSync('xcrun', ['simctl', 'boot', dev.udid]);
  execFileSync('xcrun', ['simctl', 'bootstatus', dev.udid], { stdio: 'ignore', timeout: 600000 });
  // A fresh simulator needs a minute before its Safari answers: show it, open Safari once.
  execFileSync('open', ['-a', 'Simulator', '--args', '-CurrentDeviceUDID', dev.udid]);
  for (let k = 0; k < 6; k++) {
    try { execFileSync('xcrun', ['simctl', 'openurl', dev.udid, `http://localhost:${PORT}/warm-up`], { stdio: 'ignore', timeout: 60000 }); break; } catch { await sleep(5000); }
  }
  await sleep(15000);
  const shot = async (name) => { execFileSync('xcrun', ['simctl', 'io', dev.udid, 'screenshot', path.join(out, `${name}.png`)], { stdio: 'ignore' }); };
  await shot('00-simulator-ready');
  const wd = spawn('safaridriver', ['-p', String(WD)], { stdio: 'inherit' });
  const d = await webdriver(wd, { browserName: 'Safari', platformName: 'iOS', 'safari:useSimulator': true, 'safari:deviceUDID': dev.udid }, (k) => shot(`00-no-session-${k}`));
  return { ...d, shot };
}
/** The same engine without a Mac: WebKitGTK (apt install webkit2gtk-driver xvfb; run under xvfb-run). */
async function webkitGtk() {
  const wd = spawn('WebKitWebDriver', [`--port=${WD}`], { stdio: 'inherit' });
  const d = await webdriver(wd, { 'webkitgtk:browserOptions': { binary: process.env.MINIBROWSER || '/usr/lib/x86_64-linux-gnu/webkit2gtk-4.1/MiniBrowser', args: ['--automation', '--geometry=402x800', `--user-agent=${IPHONE}`, ...(process.env.FEATURES ? [`--features=${process.env.FEATURES}`] : [])] } });
  await d.call('POST', '/window/rect', { width: 402, height: 800 });
  return { ...d, shot: async (name) => { fs.writeFileSync(path.join(out, `${name}.png`), Buffer.from(await d.call('GET', '/screenshot'), 'base64')); } };
}
/** Talks to a WebDriver program that has just been started. */
async function webdriver(wd, want, onFail = async () => {}) {
  wd.on('exit', (code, sig) => console.log(`driver ended (${sig || code})`));
  const ask = async (method, p, body) => {
    const r = await fetch(`http://127.0.0.1:${WD}${p}`, { method, body: body ? JSON.stringify(body) : undefined, headers: { 'content-type': 'application/json' } });
    const v = (await r.json()).value;
    if (v?.error) throw new Error(`${p.split('/').slice(3).join('/')}: ${v.error}: ${v.message}`);
    return v;
  };
  for (let k = 0; ; k++) {
    try { await ask('GET', '/status'); break; } catch (e) { if (k >= 60) { wd.kill(); throw e; } await sleep(2000); }
  }
  let session;
  for (let k = 0; !session; k++) {
    try { session = await ask('POST', '/session', { capabilities: { alwaysMatch: want } }); } catch (e) {
      console.log(`session: ${e.message} ${e.cause || ''}`);
      await onFail(k);
      if (k >= 5) { wd.kill(); throw e; }
      await sleep(3000);
    }
  }
  console.log(`${session.capabilities.browserName} ${session.capabilities.browserVersion}`);
  const call = (method, p, body) => ask(method, `/session/${session.sessionId}${p}`, body);
  return {
    call,
    go: (url) => call('POST', '/url', { url }),
    js: (fn, ...a) => call('POST', '/execute/sync', { script: `return (${fn}).apply(null, arguments)`, args: a }),
    // A finger at the middle of the element. The driver's own click misses it in
    // Safari 26.2, which measures zoomed elements in their own pixels.
    tap: async (sel) => {
      const at = await call('POST', '/execute/sync', {
        script: `const el = [...document.querySelectorAll(arguments[0])].find((e) => e.checkVisibility());
          if (!el) return 'not on screen';
          el.scrollIntoView({ block: 'center' });
          const r = __box(el), x = Math.round(r.x + r.width / 2), y = Math.round(r.y + r.height / 2), hit = document.elementFromPoint(x, y);
          window.__clicked = false;
          el.addEventListener('click', () => { __clicked = true; }, { capture: true, once: true });
          window.__tapped = el;
          return hit && el.contains(hit) ? { x, y } : 'covered by ' + (hit?.id || hit?.className || hit?.tagName);`,
        args: [sel],
      });
      if (typeof at === 'string') throw new Error(`tap ${sel}: ${at}`);
      await call('POST', '/actions', { actions: [{ type: 'pointer', id: 'finger', parameters: { pointerType: 'touch' }, actions: [
        { type: 'pointerMove', duration: 0, x: at.x, y: at.y, origin: 'viewport' }, { type: 'pointerDown', button: 0 }, { type: 'pointerUp', button: 0 }] }] });
      // A slow simulator can hold the finger so long that it isn't a tap any more.
      for (let k = 0; k < 6; k++) { if (await call('POST', '/execute/sync', { script: 'return window.__clicked !== false', args: [] })) return; await sleep(250); }
      console.log(`     ${sel}: held too long, clicked from the page instead`);
      await call('POST', '/execute/sync', { script: '__tapped.click()', args: [] });
    },
    close: async () => { try { await call('DELETE', ''); } catch { /* gone */ } wd.kill(); },
  };
}
async function chromium() {
  const { createRequire } = await import('node:module');
  const pw = createRequire(import.meta.url)('playwright');
  const { defaultBrowserType, ...phone } = pw.devices['iPhone 15 Pro'];
  const b = await pw.chromium.launch();
  const page = await (await b.newContext({ ...phone, locale: 'en' })).newPage();
  return {
    go: (url) => page.goto(url),
    js: (fn, ...a) => page.evaluate(`(${fn}).apply(null, ${JSON.stringify(a)})`),
    tap: (sel) => page.click(sel, { timeout: 5000 }),
    shot: (name) => page.screenshot({ path: path.join(out, `${name}.png`) }),
    close: () => b.close(),
  };
}

// ---------- checks ----------
let failed = 0, n = 0;
function check(ok, what, detail = '') {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${what}${detail ? `: ${detail}` : ''}`);
}
/** Runs in the page: what sticks out sideways, and buttons that something else covers. */
function layoutProblems() {
  const W = document.documentElement.clientWidth, bad = [];
  if (document.documentElement.scrollWidth > W + 1) bad.push('the page scrolls sideways');
  const dialogs = [...document.querySelectorAll('dialog[open]')];
  const top = dialogs[dialogs.length - 1] || document;
  const name = (e) => e.id || e.getAttribute('aria-label') || e.textContent.trim().slice(0, 30);
  for (const e of top.querySelectorAll('button, a[href], input:not([type=file]), select')) {
    if (!e.checkVisibility({ visibilityProperty: true, opacityProperty: true }) || e.disabled) continue;
    e.scrollIntoView({ block: 'center', inline: 'nearest' });
    const r = __box(e);
    if (r.width < 2 || r.height < 2) continue;
    if (r.left < -1 || r.right > W + 1) bad.push(`${name(e)} is cut off at the side`);
    const x = r.left + r.width / 2, y = r.top + r.height / 2;
    const hit = document.elementFromPoint(x, y);
    if (hit && !e.contains(hit) && !hit.contains(e) && !(e.labels && [...e.labels].some((l) => l.contains(hit)))) bad.push(`${name(e)} is under ${name(hit) || hit.tagName}`);
    if (!hit) bad.push(`${name(e)} can't be reached`);
  }
  scrollTo(0, 0);
  return bad;
}

server.listen(PORT);
let d;
try {
  d = gtk ? await webkitGtk() : local ? await chromium() : await safari();
  const visible = (sel) => d.js((s) => !!document.querySelector(s)?.checkVisibility(), sel);
  const text = (sel) => d.js((s) => document.querySelector(s)?.textContent.trim() ?? '', sel);
  const until = async (what, f, ms = local || gtk ? 8000 : 60000) => {
    const end = Date.now() + ms;
    while (Date.now() < end) { if (await f()) return true; await sleep(250); }
    check(false, what, 'waited too long');
    return false;
  };
  const screen = async (name, sel) => {
    if (sel && !(await until(`${name} opens`, () => visible(sel)))) { await d.shot(`${String(++n).padStart(2, '0')}-${name}`); return; }
    await sleep(500);
    await d.shot(`${String(++n).padStart(2, '0')}-${name}`);
    const bad = await d.js(layoutProblems);
    check(!bad.length, `${name}: layout`, bad.join('; '));
  };
  const only = args.find((a) => a.startsWith('--only='))?.slice(7); // --only=timing: that part alone
  const step = async (what, f) => { if (only && !what.includes(only)) return; try { await f(); } catch (e) { check(false, what, e.message.split('\n')[0]); console.log(`     page errors: ${await d.js(() => window.__errs.join('; ')).catch(() => '?')}`); await d.shot(`fail-${what.replace(/\W+/g, '-')}`).catch(() => {}); } };
  const errors = async (where) => { const e = await d.js(() => window.__errs); check(!e.length, `${where}: no page errors`, e.join('; ')); };
  const site = `http://localhost:${PORT}/preview/`;
  const open = async (url) => { await d.go(url); await until(`${url} opens`, () => visible('#hub')); await sleep(300); };

  await step('main screens', async () => {
    await open(site);
    await screen('hub', '#hub');
    console.log(`     Bluetooth in this browser: ${await d.js(() => window.__hadBluetooth)}; picture ${await d.js(() => `${innerWidth}x${innerHeight}`)}`);
    for (const [tile, page] of [['home', '#home'], ['sessions', '#sessBack'], ['riders', '#rbHubBack']]) {
      await d.tap(`.hub-tile[data-go=${tile}]`);
      await screen(tile, page);
      await open(site);
    }
    await d.tap('.hub-tile[data-go=home]');
    await d.tap('#homeNewBtn');
    await screen('workout-builder', '#wkEdit');
    await errors('main screens');
  });

  await step('settings', async () => {
    for (const sub of ['', 'timing', 'voice', 'camera', 'board', 'remote', 'stopwatch', 'display', 'storage', 'about']) {
      await open(site);
      await d.tap('.hub-tile[data-go=settings]');
      if (sub) await d.tap(`#setIndex [data-go=${sub}]`);
      await screen(`settings${sub ? `-${sub}` : ''}`, sub === 'camera' ? '#fps60Note' : sub ? `[data-sp=${sub}]` : '#setIndex'); // the first camera group is the Android app's
    }
    await errors('settings');
  });

  await step('no Bluetooth: the steps for the board', async () => {
    await d.js(() => { delete Navigator.prototype.bluetooth; }); // Chromium (--local) has it
    await open(site);
    await d.js(() => { delete Navigator.prototype.bluetooth; });
    await sleep(1200); // the strip redraws once a second
    await d.tap('#devBoardConnect');
    await until('How to connect opens Time board', () => visible('[data-sp=board]'));
    if (!local) check(await visible('#boardIphone'), 'the iPhone steps show');
    await d.tap('#boardBtn');
    check(/steps below/.test(await text('#boardStatusText')), 'Connect points at the steps', await text('#boardStatusText'));
  });

  await step('pretend board', async () => {
    await open(`${site}?board`);
    await d.tap('#devBoardConnect');
    await until('the board connects', async () => (await text('#devBoardStatusText')) === 'Connected');
    await d.tap('#devBoardTest');
    await until('Test sends the samples', () => d.js(() => window.__wrote.includes('g|23.8|b')));
    await screen('hub-board-connected');
    await d.tap('.dev-name[data-dev-open=board]');
    await screen('settings-board-connected', '[data-sp=board]');
    await errors('board');
  });

  await step('timing on the clip', async () => {
    await open(`${site}?demo&board`);
    await d.tap('#devBoardConnect');
    await until('the board connects', async () => (await text('#devBoardStatusText')) === 'Connected');
    await d.tap('#hubGo');
    await screen('ride-type', '#rideType');
    await d.tap('#rtGroup');
    await until('Workouts opens', () => visible('#homeNextBtn'));
    await d.tap('#homeNextBtn');
    await screen('ride-settings', '#ride');
    // The file picker can't be driven, so the clip is put in as if it was picked.
    await d.js(() => {
      fetch('test/ios/made-up-laps.mp4').then((r) => r.blob()).then((b) => {
        const t = new DataTransfer();
        t.items.add(new File([b], 'made-up-laps.mp4', { type: 'video/mp4' }));
        const i = document.getElementById('demoFile');
        i.files = t.files;
        i.dispatchEvent(new Event('change'));
      });
    });
    await until('the video opens', () => visible('#startBtn'));
    await screen('camera-set-up');
    await d.tap('#settingsBtn');
    await screen('camera-settings', 'dialog#settings');
    await d.tap('dialog#settings .back, dialog#settings [value=cancel], dialog#settings .sheet-foot button');
    await until('Settings closes', async () => !(await visible('dialog#settings')));
    // From the page and in one go: on a slow Mac the clip has played on by now, and a tap takes seconds.
    await d.js(() => { document.getElementById('demoRestart').click(); document.getElementById('startBtn').click(); });
    const progress = () => d.js(() => { const v = document.querySelector('video'); return JSON.stringify({ at: +v.currentTime.toFixed(1), paused: v.paused, seeking: v.seeking, ready: v.readyState, ...__frames, fps: document.getElementById('fps')?.textContent, state: document.querySelector('.status')?.textContent.trim().slice(0, 30), errors: __errs }); });
    for (let k = 0; k < 2; k++) { await sleep(1500); console.log(`     ${await progress()}`); }
    await until('lap 1 is timed', async () => (await d.js(() => document.querySelectorAll('#laps li[data-lap]').length)) >= 1, 45000);
    console.log(`     ${await progress()}`);
    await screen('camera-timing');
    await until('lap 2 is timed', async () => (await d.js(() => document.querySelectorAll('#laps li[data-lap]').length)) >= 2, 30000);
    await d.shot(`${String(++n).padStart(2, '0')}-camera-two-laps`);
    const laps = await d.js(() => [...document.querySelectorAll('#laps li[data-lap]')].map((l) => Number(/(\d+\.\d)/.exec(l.textContent.replace(/^\d+[▲▼]?/, ''))?.[1])));
    check(Math.abs(laps[0] - 17) <= 0.15 && Math.abs(laps[1] - 18) <= 0.15, 'laps are 18.0 then 17.0', laps.join(', '));
    const sent = await d.js(() => window.__wrote.filter((t) => /\|1[78]\.\d/.test(t)));
    check(sent.length === 2, 'each lap went to the board', sent.join(', '));
    check(await d.js(() => !document.querySelector('#laps li.pf')), 'no photo-finish pictures on iPhone');
    await d.tap('#wkFinish'); // the sample workout is picked; two taps, like Stop
    await d.tap('#wkFinish');
    await screen('after-ride', '#summary');
    await errors('timing');
  });
} catch (e) { check(false, 'the run', e.stack || e.message); }
await d?.close().catch(() => {});
server.close();
console.log(failed ? `${failed} FAILED` : 'all passed');
process.exit(failed ? 1 : 0);
