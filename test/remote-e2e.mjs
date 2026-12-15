// End-to-end check of the coach remote: two browser pages (tripod phone with a
// fake camera, coach phone) and two local MQTT brokers in place of the public ones.
//
//   node test/remote-e2e.mjs [shots-dir]
//
// Pairs by the QR link, sends a workout, starts, feeds crossings, pauses,
// resumes, cuts the brokers (the remote greys out, timing carries on), brings
// them back (missed laps fill in) and finishes. Needs Playwright and `ws`
// (npm i ws; or WS_PATH=/path/to/node_modules/ws).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const req = createRequire(import.meta.url);
const { WebSocketServer } = (() => { try { return req('ws'); } catch { return req(process.env.WS_PATH || '/tmp/wsdeps/node_modules/ws'); } })();
const { chromium } = req('playwright');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const shots = process.argv[2] ? path.resolve(process.argv[2]) : null;
if (shots) fs.mkdirSync(shots, { recursive: true });

// ---------- tiny MQTT 3.1.1 brokers over WebSocket ----------
const BROKER = 18840;
let servers = [];
const subs = new Map();
const frame = (type, body) => {
  const len = []; let n = body.length;
  do { let b = n % 128; n = Math.floor(n / 128); if (n > 0) b |= 0x80; len.push(b); } while (n > 0);
  return Buffer.from([type, ...len, ...body]);
};
function startBrokers() { servers = [BROKER, BROKER + 1].map((port) => serve(new WebSocketServer({ port, handleProtocols: () => 'mqtt' }))); }
function serve(wss) {
  const mine = new Set();
  wss.on('connection', (ws) => {
    mine.add(ws); subs.set(ws, new Set());
    let buf = Buffer.alloc(0);
    ws.on('message', (data) => {
      buf = Buffer.concat([buf, data]);
      for (;;) {
        let mult = 1, len = 0, i = 1, b;
        do { if (i >= buf.length) return; b = buf[i++]; len += (b & 0x7f) * mult; mult *= 128; } while (b & 0x80);
        if (buf.length < i + len) return;
        const type = buf[0] >> 4, body = buf.subarray(i, i + len);
        buf = buf.subarray(i + len);
        if (type === 1) ws.send(frame(0x20, [0, 0]));
        else if (type === 8) { const tl = (body[2] << 8) | body[3]; subs.get(ws).add(body.subarray(4, 4 + tl).toString()); ws.send(frame(0x90, [body[0], body[1], 0])); }
        else if (type === 10) { const tl = (body[2] << 8) | body[3]; subs.get(ws).delete(body.subarray(4, 4 + tl).toString()); ws.send(frame(0xb0, [body[0], body[1]])); }
        else if (type === 12) ws.send(Buffer.from([0xd0, 0]));
        else if (type === 3) {
          const tl = (body[0] << 8) | body[1];
          const topic = body.subarray(2, 2 + tl).toString();
          for (const [c, t] of subs) if (mine.has(c) && t.has(topic) && c.readyState === 1) c.send(frame(0x30, [...body]));
        }
      }
    });
    ws.on('close', () => { subs.delete(ws); mine.delete(ws); });
  });
  return wss;
}
function stopBrokers() { for (const w of servers) { for (const c of w.clients) c.terminate(); w.close(); } subs.clear(); }

// ---------- the app, with a test hook on app.js ----------
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.m4a': 'audio/mp4' };
const HOOK = '\nwindow.__tt = { onCrossing, nowDet, counter, get wk() { return wk; }, get state() { return state; }, get host() { return host; }, get settings() { return settings; } };\n';
const server = http.createServer((rq, res) => {
  const p = path.join(root, decodeURIComponent(new URL(rq.url, 'http://x').pathname));
  const f = p.endsWith(path.sep) ? path.join(p, 'index.html') : p;
  fs.readFile(f, (err, data) => {
    if (err) { res.writeHead(404); res.end(); return; }
    if (f.endsWith(path.join('js', 'app.js'))) data = Buffer.concat([data, Buffer.from(HOOK)]);
    res.writeHead(200, { 'Content-Type': types[path.extname(f)] || 'application/octet-stream' });
    res.end(data);
  });
});
await new Promise((r) => server.listen(0, r));
const base = `http://localhost:${server.address().port}/`;
const q = `?relay=ws://localhost:${BROKER}/mqtt,ws://localhost:${BROKER + 1}/mqtt`;

// Fake camera: a track still (as scripts/screenshot.mjs draws it).
const cam = path.join(os.tmpdir(), 'tt-remote-cam.y4m');
{
  const W = 1280, H = 720, Y = Buffer.alloc(W * H), U = Buffer.alloc((W / 2) * (H / 2), 128), V = Buffer.alloc((W / 2) * (H / 2), 128);
  for (let y = 0; y < H; y++) { const cx = 620 + (y - H / 2) * 0.12; for (let x = 0; x < W; x++) { const d = Math.abs(x - cx); Y[y * W + x] = d < 3 ? 20 : d < 22 ? 235 : 70; } }
  fs.writeFileSync(cam, Buffer.concat([Buffer.from(`YUV4MPEG2 W${W} H${H} F30:1 Ip A1:1 C420jpeg\nFRAME\n`), Y, U, V]));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, ms, what) {
  const t0 = Date.now();
  for (;;) { const v = await fn().catch(() => false); if (v) return v; if (Date.now() - t0 > ms) throw new Error(`timeout: ${what}`); await sleep(150); }
}
const report = [];
const check = (name, ok, extra = '') => { report.push(`${ok ? 'PASS' : 'FAIL'} ${name}${extra ? ` (${extra})` : ''}`); };
const errors = [];

startBrokers();
const browser = await chromium.launch({ args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${cam}`, '--autoplay-policy=no-user-gesture-required'] });
const phone = { viewport: { width: 390, height: 844 }, deviceScaleFactor: shots ? 2 : 1 };
const tri = await (await browser.newContext({ ...phone, permissions: ['camera'] })).newPage();
const coach = await (await browser.newContext(phone)).newPage();
for (const [n, p] of [['tripod', tri], ['coach', coach]]) {
  p.on('pageerror', (e) => errors.push(`[${n}] ${e.message}`));
  p.on('console', (m) => { if (m.type() === 'error' && !/favicon|telegram|ERR_TUNNEL|ERR_CONNECTION_REFUSED/i.test(m.text())) errors.push(`[${n}] ${m.text()}`); });
}
const shot = async (p, name) => { if (shots) await p.screenshot({ path: path.join(shots, `${name}.png`) }); };
const visible = (p, id) => p.evaluate((id) => { const e = document.getElementById(id); return !!e && !e.closest('[hidden]') && e.getClientRects().length > 0; }, id);
const text = (p, id) => p.evaluate((id) => document.getElementById(id)?.textContent ?? '', id);

try {
  // Tripod: TrackTime mode, Free riding, camera on.
  await tri.goto(base + q);
  await shot(tri, '01-tripod-home'); // opens in Record mode: no mode page
  await tri.click('#hubGo'); // the TrackTime button opens Ride type
  await tri.click('#rtGroup'); // Group ride: its Workouts step
  await tri.click('#homeFree');
  await tri.click('#homeNextBtn'); // Next: Ride settings
  await until(() => visible(tri, 'rideRemoteRow'), 3000, 'ride settings');
  await tri.click('#rideGoBtn');
  await until(() => tri.evaluate(() => window.__tt.state === 'setup'), 10000, 'camera on');
  // Coach remote sheet, Add a remote
  await tri.click('#settingsBtn');
  await tri.click('#setIndex [data-go="remote"]'); // Settings is an index (PR 59)
  await tri.click('#rcHostBtn');
  await tri.click('#rcAddRemote');
  await until(async () => (await text(tri, 'rcPairCode')).trim().length === 7, 3000, 'pairing code');
  await until(() => tri.evaluate(() => !!document.querySelector('#rcQr svg')), 3000, 'QR drawn');
  const code = (await text(tri, 'rcPairCode')).replace(/\s/g, '');
  await shot(tri, '02-tripod-qr');
  check('tripod shows a 6-letter code and a QR', code.length === 6 && await tri.evaluate(() => !!document.querySelector('#rcQr svg')), code);

  // Coach: the QR link opens Remote with the code and connects.
  await coach.goto(`${base}${q}#remote=${code}`);
  await until(() => visible(coach, 'rcMain'), 15000, 'coach paired');
  await until(() => coach.evaluate(() => !document.getElementById('rcStartBtn').disabled && !document.getElementById('rcStartBtn').hidden), 10000, 'coach sees Set up');
  check('QR link pairs and connects', true);
  check('tripod remembers the remote', await tri.evaluate(() => window.__tt.host.remotes.length === 1));
  await until(() => tri.evaluate(() => window.__tt.host.connected().length === 1), 8000, 'tripod sees coach');
  await shot(tri, '03-tripod-paired');
  await tri.keyboard.press('Escape');
  await shot(coach, '04-coach-ready');

  // Coach: pick the saved workout and send it.
  await coach.click('#rcWkChange');
  await until(() => visible(coach, 'homeList'), 3000, 'workout list');
  await shot(coach, '05-coach-workouts');
  await coach.click('#homeList .home-card:not(#homeFree)');
  await until(() => coach.evaluate(() => document.getElementById('wkEdit').open), 3000, 'builder');
  check('builder says Send to camera phone', (await text(coach, 'wkRideBtn')).includes('Send to camera phone'));
  await shot(coach, '06-coach-builder');
  await coach.click('#wkRideBtn');
  await until(() => tri.evaluate(() => !!document.getElementById('wkCardName').textContent.includes('from the coach')), 8000, 'workout on tripod');
  check('workout arrives on the tripod phone', true, await text(tri, 'wkCardName'));
  await until(async () => (await text(coach, 'rcWkName')).length > 0 && !(await text(coach, 'rcWkName')).includes('Free'), 5000, 'coach card');

  // Teams from the coach phone.
  await until(() => visible(coach, 'rcTeamsRow'), 5000, 'teams row');
  await coach.click('#rcTeams [data-teams="3"]');
  await until(() => tri.evaluate(() => window.__tt.settings.teams === 3), 8000, 'teams on tripod');
  check('Teams set from the remote reach the tripod phone', true, String(await tri.evaluate(() => window.__tt.settings.teams)));
  await sleep(800);
  check('coach shows the tripod\'s Teams', await coach.evaluate(() => document.querySelector('#rcTeams [data-teams="3"]').getAttribute('aria-pressed') === 'true'));

  // Start from the coach phone.
  await coach.click('#rcStartBtn');
  await until(() => tri.evaluate(() => ['learning', 'armed', 'timing'].includes(window.__tt.state)), 8000, 'tripod started');
  check('Start from the remote starts timing', true, await tri.evaluate(() => window.__tt.state));
  await tri.evaluate(() => { window.__tt.counter.ignoreMs = 300; });
  // Each counted crossing works the ignore time out again (auto ignore, >= 8 s): keep it short for the test.
  const cross = () => tri.evaluate(() => { window.__tt.counter.ignoreMs = 300; window.__tt.onCrossing(window.__tt.nowDet()); });
  for (let i = 0; i < 4; i++) { await cross(); await sleep(1200); }
  await until(async () => (await coach.evaluate(() => document.querySelectorAll('#rcLaps li').length)) === 3, 6000, 'coach laps');
  check('laps show on the coach phone', true, await text(coach, 'rcLast'));
  await shot(coach, '07-coach-timing');
  await shot(tri, '08-tripod-timing');

  // Pause / resume
  await coach.click('#rcPause');
  await until(() => tri.evaluate(() => window.__tt.wk?.paused === true), 6000, 'paused');
  await until(async () => (await text(coach, 'rcPauseLabel')) === 'Resume', 6000, 'coach shows Resume');
  check('Pause from the remote', true);
  await shot(coach, '09-coach-paused');
  await coach.click('#rcPause');
  await until(() => tri.evaluate(() => window.__tt.wk?.paused === false), 6000, 'resumed');
  check('Resume from the remote', true);

  // Connection drop: brokers go away; the tripod carries on.
  stopBrokers();
  await until(() => visible(coach, 'rcLost'), 12000, 'coach greys out');
  const disabled = await coach.evaluate(() => document.getElementById('rcDim').inert);
  check('remote greys out and refuses taps when the camera phone is silent', disabled);
  await cross(); await sleep(1200); await cross(); // two laps while cut off (one restarts after the resume)
  const triLaps = await tri.evaluate(() => window.__tt.counter.laps.length);
  await until(() => tri.evaluate(() => document.getElementById('rcPill').textContent === 'coach offline'), 14000, 'tripod shows coach offline');
  check('tripod keeps timing and shows coach offline', triLaps >= 4, `${triLaps} laps`);
  await shot(coach, '10-coach-lost');
  await shot(tri, '11-tripod-coach-offline');
  startBrokers();
  await until(() => coach.evaluate(() => document.getElementById('rcLost').hidden), 40000, 'coach back');
  await until(async () => (await coach.evaluate(() => document.querySelectorAll('#rcLaps li').length)) === triLaps, 8000, 'missed laps fill in');
  check('missed laps fill in after reconnect', true, `${triLaps} laps`);
  await shot(coach, '12-coach-back');

  // Finish (two taps) -> summary on the coach phone
  await coach.click('#rcFinish');
  await coach.click('#rcFinish');
  await until(() => tri.evaluate(() => window.__tt.state === 'setup'), 8000, 'tripod stopped');
  await until(() => visible(coach, 'rcSummary'), 8000, 'coach summary');
  check('Finish from the remote, summary on the coach phone', true, await text(coach, 'rcSumMeta'));
  await shot(coach, '13-coach-summary');

  // Next visit: the coach phone remembers the tripod (no code).
  await coach.reload(); // opens in Remote: the last mode used
  await until(() => coach.evaluate(() => !document.getElementById('rcStartBtn').hidden && !document.getElementById('rcStartBtn').disabled), 15000, 'reconnect without code');
  check('remembered: Remote reconnects with no code', true);

  // Removed remote: commands stop working.
  await tri.evaluate(() => window.__tt.host.remove(window.__tt.host.remotes[0].id));
  await coach.click('#rcStartBtn');
  await sleep(2500);
  check('removed remote cannot start timing', await tri.evaluate(() => window.__tt.state === 'setup'));
} catch (e) {
  report.push(`FAIL ${e.message}`);
  await shot(coach, 'zz-coach-fail');
  await shot(tri, 'zz-tripod-fail');
} finally {
  console.log(report.join('\n'));
  if (errors.length) console.log('Page errors:\n' + errors.slice(0, 20).join('\n'));
  await browser.close();
  stopBrokers();
  server.close();
  process.exit(report.some((r) => r.startsWith('FAIL')) || errors.length ? 1 : 0);
}
