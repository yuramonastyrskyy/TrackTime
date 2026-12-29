import {
  DEFAULT_LINE, DEFAULT_TUNING, buildSampler, readSamplesRGBA, LineDetector, LapCounter, formatLap,
  restEnd, RESUME_EARLY_MS, autoIgnoreMs,
} from './detector.js';
import { SecondTeam, leadCrossings, secondLaps, SECOND, teamsBehind, teamsSpanMs } from './secondTeam.js';
import { Announcer } from './speech.js';
import { initI18n, t, shown, onLangChange, langSetting, setLangSetting, speechLang, dateLocale, currentLang, LANGS } from './i18n.js';
import { GLSampler } from './glsampler.js';
import { buildStripLine, unionBox, readStripRGBA, StripBuffer, PF, buildBandLine, bandText, bandCols } from './photofinish.js';
import { PhotoFinishViewer } from './finishView.js';
import { SessionRecorder, NativeSessionRecorder, store, formatBytes } from './recorder.js';
import { LapSender, linkOverrides, normalizeCode } from './lapLink.js';
import { LapBoard, boardSupported, isApplePhone, nativeCanUpdate } from './board.js';
import { updateOffer, looksLikeFirmware } from './boardFw.js';
import { initDevices } from './devicesView.js';
import { timeFrame, waitFrame, isWaiting, BOARD_W, BOARD_H } from './boardPreview.js';
import { planFromHash, planToHash, planProgress, boardParts, bandTag, summarize } from './plan.js';
import {
  newSession, sessionStart, sessionLap, sessionUndo, sessionEdit,
} from './session.js';
import { workoutFromPlan, unrollWorkout } from './workout.js';
import { runWorkout, crossingEvents, fastTargetMs } from './workoutEngine.js';
import { VoiceQueue, WORKOUT_CLIPS, secondTeamPhrase } from './workoutVoice.js';
import { initWorkouts, renderStrip, lapResults, intervalLine, blockLines } from './workoutView.js';
import { initLists, openRecordings, resetSendBtn, formatDuration, changedSinceSent } from './lists.js';
import { initSessions, openSessions, openSessionReview, refreshReview } from './sessionsView.js';
import { initRidersBook, renderRidersBook, openRiderPage } from './ridersBookView.js';
import { nativeApi, NativeCamera, exposureText, openInAppLink, RIDERS_MIN, MODELS_MIN, base64Bytes } from './nativeCamera.js';
import { RiderRun, RiderBook, bookFromJSON, bookToJSON, syncSaved, syncRides, wheelsToMeasure } from './riders.js';
import { wheelFill } from './wheels.js';
import { RidersView, leaderOf } from './ridersView.js';
import { RemoteHost } from './remote.js';
import { codeFromHash, packLaps, lapsKey } from './remoteProto.js';
import { initRemote } from './remoteView.js';
import { parseWorkout } from './workout.js';
import { sendSession, apiFor } from './session.js';
import { rideTypeId, rideTypeName, usesWorkout } from './rideTypes.js';
import { initBack } from './backNav.js';
import { screenRect } from './screenRect.js';

const $ = (id) => document.getElementById(id);
const els = {
  video: $('video'), overlay: $('overlay'),
  cameraError: $('cameraError'), cameraErrorTitle: $('cameraErrorTitle'), cameraErrorText: $('cameraErrorText'),
  hud: $('hud'), panel: $('panel'), fps: $('fps'),
  status: $('status'), statusLabel: $('statusLabel'), statusIcon: $('statusIcon'), statusSteps: $('statusSteps'), statusRight: $('statusRight'),
  sumSub: $('sumSub'), doneRow: $('doneRow'), doneClose: $('doneClose'), reviewBtn: $('reviewBtn'), camMore: $('camMore'), camMenu: $('camMenu'),
  setupHint: $('setupHint'), lastLap: $('lastLap'), lapTag: $('lapTag'), lapInfo: $('lapInfo'),
  lapStrip: $('lapStrip'), laps: $('laps'), undoBtn: $('undoBtn'), undoLabel: $('undoLabel'), undoSub: $('undoSub'),
  actions: $('actions'), startBtn: $('startBtn'), settingsBtn: $('settingsBtn'), settings: $('settings'),
  ignoreSec: $('ignoreSec'), ignoreAuto: $('ignoreAuto'), ignoreUp: $('ignoreUp'), ignoreDown: $('ignoreDown'), decimals: $('decimals'), voice: $('voice'),
  testVoiceBtn: $('testVoiceBtn'), resetMarkersBtn: $('resetMarkersBtn'),
  copyBtn: $('copyBtn'), clearBtn: $('clearBtn'), copyNote: $('copyNote'), highContrast: $('highContrast'),
  recBtn: $('recBtn'), markBtn: $('markBtn'), recInfo: $('recInfo'), recordSound: $('recordSound'), countSingles: $('countSingles'),
  stopwatchCode: $('stopwatchCode'), linkStatus: $('linkStatus'), linkStatusText: $('linkStatusText'), linkPill: $('linkPill'),
  boardBtn: $('boardBtn'), boardStatus: $('boardStatus'), boardStatusText: $('boardStatusText'), boardBright: $('boardBright'),
  restBetweenLaps: $('restBetweenLaps'), fps60: $('fps60'), fpsMax: $('fpsMax'), slowmo: $('slowmo'), finish: $('finish'),
  planStrip: $('planStrip'), planName: $('planName'), planBlock: $('planBlock'), planMain: $('planMain'),
  planSwatch: $('planSwatch'), planWhere: $('planWhere'), planTarget: $('planTarget'), planLeft: $('planLeft'),
  planSub: $('planSub'), planDone: $('planDone'), planDoneSub: $('planDoneSub'),
  planNext: $('planNext'), planClose: $('planClose'), toast: $('toast'), sayGap: $('sayGap'),
  summary: $('summary'), sumMeta: $('sumMeta'), sumBest: $('sumBest'), sumAvg: $('sumAvg'),
  sumThird: $('sumThird'), sumThirdK: $('sumThirdK'), sumBars: $('sumBars'),
  sendBtn: $('sendBtn'), sendNote: $('sendNote'),
  toastText: $('toastText'), toastIcon: $('toastIcon'), startLabel: $('startLabel'), startIcon: $('startIcon'),
  sendLabel: $('sendLabel'), sendIcon: $('sendIcon'), sumTitle: $('sumTitle'),

  riders: $('riders'), ridersGroup: $('ridersGroup'), ridersOn: $('ridersOn'), ridersKnown: $('ridersKnown'), ridersForget: $('ridersForget'), ridersModelsRow: $('ridersModelsRow'), ridersModelsText: $('ridersModelsText'), ridersModelsBtn: $('ridersModelsBtn'),
  openAppBtn: $('openAppBtn'), nativeGroup: $('nativeGroup'), camRate: $('camRate'), camExposure: $('camExposure'),
  expDarker: $('expDarker'), expBrighter: $('expBrighter'),
  recStorage: $('recStorage'), recStorageText: $('recStorageText'), recStorageFill: $('recStorageFill'),
};
// Inside the TrackTime Android app: its own camera (see js/nativeCamera.js).
const native = nativeApi();
document.documentElement.classList.toggle('native-app', !!native);
// iPhones run a simpler version: laps, voice, workouts and the board, without
// photo-finish (Safari can't shorten the shutter, so the pictures only smear).
const applePhone = !native && isApplePhone();
const photoFinishOn = !applePhone;
document.documentElement.classList.toggle('no-finish', !photoFinishOn);
/** Sets text only when it changed, so nothing re-lays out for nothing. */
// shown(): the page may show the text translated (js/i18n.js).
function setText(el, text) { if (el.textContent !== text && el.textContent !== shown(text)) el.textContent = text; }

// ---------- settings ----------
const STORE_KEY = 'tracktime.settings.v1';
const settings = Object.assign(
  { ignoreSec: 14, ignoreAuto: true, decimals: native ? 2 : 1, voice: 'coach', recordSound: false, countSingles: false, secondTeam: false, teams: 2, quickLap: true, stopwatchCode: '', sayGap: false, fps60: true, fpsMax: false, slowmo: false, shutter: 1000, line: structuredClone(DEFAULT_LINE) },
  load(),
);
function load() {
  let s = {};
  try { s = JSON.parse(localStorage.getItem(STORE_KEY)) || {}; } catch { /* private mode */ }
  // One-time switch to the coach's voice when it was added; a later choice sticks.
  if (!s.coachVoiceOffered) { if (s.voice === 'auto') s.voice = 'coach'; s.coachVoiceOffered = true; }
  // One-time move from Auto to the 1/1000 default (sharp riders for photo-finish
  // and rider recognition); a later choice sticks.
  if (!s.shutterDefaulted) { if (!s.shutter) s.shutter = 1000; s.shutterDefaulted = true; }
  return s;
}
function save() {
  try { localStorage.setItem(STORE_KEY, JSON.stringify(settings)); } catch { /* private mode */ }
}

// ---------- state ----------
initI18n();
const announcer = new Announcer({ mode: settings.voice, lang: speechLang() });
const counter = new LapCounter(settings.ignoreSec * 1000);
const team2 = new SecondTeam(); // the team behind, see "second team"
let state = 'off';           // off | setup | learning | armed | timing
let stream = null;           // the camera; in demo mode a stand-in while a video file plays (stream.demo)
// Demo build (/demo, see scripts/build-pages.sh): the same flow, but the camera
// step picks a video file, which plays through the live pipeline.
// The preview copy (/preview/) does it with ?demo, to try a pull request on a video.
const DEMO = document.documentElement.hasAttribute('data-demo')
  || (/\/preview\//.test(location.pathname) && new URLSearchParams(location.search).has('demo'));
const demoLog = DEMO ? [] : null; // see "demo log"
let detector = null, sampler = null, samples = null;
// Plan strip stepping aside in Set up (see keepPlanOffMarkers).
let planOverMarkers = false, planTop = 0;
let wkCardOver = false, wkCardTop = 0; // Set up: the workout card steps aside while a ring is under it
// A workout (js/workout*.js) takes the plan strip's place: while one runs,
// and in Set up while one is picked for the next Start.
let wk = null;               // the workout of this (or the last) session, see startWorkout
let workouts = null;         // the Workout card, list and builder (js/workoutView.js)
let appMode = null;          // 'track' (this phone times) | 'remote' (controls one), see modes
// Ride type (js/rideTypes.js), see "opening pages": only Group ride rides the picked workout.
let rideType = rideTypeId(settings.rideType);
let groupStep = false; // the Workouts page is Group ride's step (not opened from the hub's Workouts tile)
const rideWorkout = () => (appMode !== 'track' || usesWorkout(rideType) ? workouts.current() : null);
function setRideType(id) {
  rideType = rideTypeId(id);
  if (settings.rideType !== rideType) { settings.rideType = rideType; save(); }
}
const wkLive = () => !!wk?.live;
const planMode = () => !!plan && !wk;
const planShown = () => planMode() && els.summary.hidden && !(state === 'setup' && planOverMarkers)
  && !(state === 'setup' && workouts?.current());
let proc = null, procCtx = null, glSampler = null, readerNote = '';
let canvasBox = null;        // part of the frame the canvas path copies (detector + photo-finish pixels)
// Photo-finish (js/photofinish.js): one colour column of the finish line per frame.
let strip = null, stripCol = null, stripBuf = null;
// Stitched photo-finish (app 7+): the band the app keeps of every frame (buildBandLine), or null.
let band = null;
const finishes = new Map();  // crossing number (0 = start, n = lap n) -> { blob, ... }
let finishPending = [];      // crossings still collecting the frames after them
const finishBuilding = new Set(); // crossings whose picture is being made (the app's waits for the spare time)
let timeSource = null;
let wakeLock = null;
let fpsFrames = 0, fpsSince = performance.now();
// Where frames go missing: the camera's own clock (captureTime steps), the
// video frames the browser presents (presentedFrames), the screen's refresh
// (requestAnimationFrame) and the frames the app gets (fps pill).
const rates = { app: 0, presented: 0, capture: 0, screen: 0 };
let presentedAt = null, captureGaps = [], lastCapture = 0, rafCount = 0, rafSince = performance.now();
(function countRaf(t) {
  rafCount++;
  if (t - rafSince > 1000) { rates.screen = Math.round((rafCount * 1000) / (t - rafSince)); rafCount = 0; rafSince = t; }
  requestAnimationFrame(countRaf);
})(performance.now());
function noteFrameMeta(now, meta) {
  if (!meta) return;
  if (typeof meta.captureTime === 'number' && meta.captureTime > 0) {
    if (lastCapture && meta.captureTime > lastCapture) captureGaps.push(meta.captureTime - lastCapture);
    lastCapture = meta.captureTime;
  }
  if (typeof meta.presentedFrames === 'number') {
    if (!presentedAt) presentedAt = { n: meta.presentedFrames, t: now };
    else if (now - presentedAt.t > 1000) {
      rates.presented = Math.round(((meta.presentedFrames - presentedAt.n) * 1000) / (now - presentedAt.t));
      presentedAt = { n: meta.presentedFrames, t: now };
      if (captureGaps.length > 3) {
        const g = captureGaps.sort((a, b) => a - b)[captureGaps.length >> 1];
        rates.capture = Math.round(1000 / g);
      }
      captureGaps = [];
    }
  }
}
function ratesText() {
  const parts = [];
  if (rates.capture) parts.push(`camera ${rates.capture}/s`);
  if (rates.presented) parts.push(`video frames shown ${rates.presented}/s`);
  if (rates.screen) parts.push(`screen ${rates.screen} Hz`);
  parts.push(`app ${rates.app}/s`);
  return `${parts.join(', ')}.`;
}
let recorder = null;         // SessionRecorder while "Record + time" is running
let micTrack = null;
let lastFrameT = 0;          // detection clock of the newest frame
let sec = { frames: 0, track: 0, apron: 0 }; // per-second stats for the log
let mediaEpoch = null;       // wall-clock anchor when frame times come from mediaTime
let ncam = null;             // NativeCamera while the app's camera is on
let camStats = null;         // app camera: { minFps, dropped0 } since Start timing
/** Picture size in display orientation (browser video or the app's camera). */
const vidW = () => (ncam ? ncam.width : els.video.videoWidth);
const vidH = () => (ncam ? ncam.height : els.video.videoHeight);
/** The voice says tenths in the app, where the screen shows hundredths. */
const voiceDecimals = () => (ncam ? Math.min(1, settings.decimals) : settings.decimals);

// ---------- laptop stopwatch link ----------
const lapLink = new LapSender({ ...linkOverrides(location.search), onState: renderLink });
lapLink.setCode(settings.stopwatchCode);
function renderLink(s) {
  els.linkPill.hidden = !s.code;
  els.linkPill.textContent = s.direct === 'open' ? 'Stopwatch ✓ direct' : s.connected ? 'Stopwatch ✓' : 'Stopwatch …';
  els.linkPill.className = s.connected ? 'ok' : '';
  els.linkStatus.hidden = !s.code;
  els.linkStatus.classList.toggle('ok', !!s.connected);
  if (!s.code) { els.linkStatusText.textContent = ''; return; }
  const up = s.links.filter((l) => l.status === 'open').length;
  let text = s.connected ? `Connected (${up} of ${s.links.length} relays).` : 'Connecting…';
  if (s.direct === 'open') text += ' Direct ✓ (works without internet).';
  else if (s.direct) text += ` Direct: setting up…${s.directDetail ? ` (${s.directDetail})` : ''}`;
  if (s.pending) text += ` Waiting to send: ${s.pending}.`;
  if (s.lastSent) {
    const when = new Date(s.lastSent.at).toLocaleTimeString();
    text += ` Last sent: ${s.lastSent.lap ? `lap ${s.lastSent.lap}` : 'first crossing'} at ${when}.`;
  }
  els.linkStatusText.textContent = text;
}
// ---------- LED time board (Bluetooth) ----------
let devices = null; // the main page's board + speaker strips (js/devicesView.js), set up below
const board = new LapBoard({ onState: renderBoard, onSent: boardSent, onLink: boardLinkSaid });
// How long the latest lap time took to get to the board: the detector's wait
// (the team check, from the crossing frame to the frame that confirmed it)
// and the Bluetooth round trip of its write. Shown under Time board and kept
// in a recording's log, to see where the delay riders notice comes from.
let boardLap = null;        // { lap, text, detectMs, linkMs }
let boardSlowLink = 0;      // slowest round trip of a lap time since connecting
function boardSent({ text, ms }) {
  if (!boardLap || boardLap.linkMs !== null || text !== boardLap.text) return;
  boardLap.linkMs = ms;
  boardSlowLink = Math.max(boardSlowLink, ms);
  rlog('board', { lap: boardLap.lap, detectMs: boardLap.detectMs, linkMs: ms });
  board.emit();
}
// The board's link interval when the lap time arrived (firmware 4): a slow
// one means the radio nap was still on and held the time back.
function boardLinkSaid({ ms, napping }) {
  rlog('boardLink', { lap: boardLap?.lap, intervalMs: ms, ...(napping ? { napping: true } : {}) });
}
function boardDelayText() {
  if (!boardLap) return '';
  const s = (ms) => `${(ms / 1000).toFixed(2)} s`;
  return ` Lap ${boardLap.lap}: team check ${s(boardLap.detectMs)}, Bluetooth ${boardLap.linkMs === null ? '…' : s(boardLap.linkMs)}`
    + (boardSlowLink > boardLap.linkMs ? ` (slowest ${s(boardSlowLink)})` : '') + '.';
}
// Message: colour|time|line, e.g. "g|23.8|b". With a Pacemaker plan the time
// takes the lap's band colour (else 'a', amber) and a bar on the right shows
// where the current block rides: red (below red / corridor), purple (middle, workouts only), blue, yellow (above blue).
const BOARD_BAND = { good: 'g', slow: 'o', veryslow: 'r', fast: 'p' };
const BOARD_LINE = { red: 'r', corridor: 'r', blue: 'b', above: 'y' };
const WK_LINE = { corridor: 'r', middle: 'p', blue: 'b', above: 'y' };
function boardLine() {
  if (wk) {
    const iv = wk.snap ? wk.run.intervals[wk.snap.interval.index] : null;
    return iv && iv.kind !== 'rest' && wk.snap.state !== 'completed' ? WK_LINE[iv.position] || '' : '';
  }
  const p = planMode() ? currentProgress() : null;
  if (!p || p.done || !p.block || p.block.kind !== 'ride') return '';
  return BOARD_LINE[p.block.where] || '';
}
function boardShowLast(force = false) {
  const laps = counter.laps;
  const last = laps[laps.length - 1];
  const r = last ? lapBands()[laps.length - 1] : null;
  const c = (r && !r.break ? BOARD_BAND[r.band] : null) || 'a';
  const line = boardLine();
  board.show(`${c}|${last ? formatLap(last.ms, 1) : '--'}${line ? `|${line}` : ''}`, force);
}
function renderBoard(s) {
  if (!els.boardBtn) return;
  els.boardBtn.textContent = s.state === 'off' ? 'Connect time board' : 'Disconnect time board';
  els.boardStatus.hidden = s.state === 'off' && !s.detail;
  els.boardStatus.classList.toggle('ok', s.state === 'on');
  const name = s.name || 'board';
  if (s.state !== 'on') boardSlowLink = 0;
  els.boardStatusText.textContent = s.state === 'on' ? `Connected to ${name}. Showing ${s.text}.${boardDelayText()}`
    : s.state === 'connecting' ? `Connecting to ${name}…`
    : s.state === 'lost' ? `Lost ${name}. ${s.detail || 'Reconnecting…'}`
    : s.detail || '';
  renderFw();
  devices?.render();
}
// Board software: compare the board's version with the one GitHub built from
// main (board-fw/ on the site, .github/workflows/board.yml) and send it over
// Bluetooth; or send a .bin picked on the phone.
const fw = { text: $('boardFwText'), bar: $('boardFwBar'), btn: $('boardFwBtn'), file: $('boardFwFile'), pick: $('boardFwPick') };
let fwLatest = null;      // { version, size } of the hosted build, once fetched
let fwJob = null;         // { p: 0..1, cancel } while sending
let fwMsg = '';           // last outcome, until the board reconnects
let fwWasOn = false;
async function fwFetchLatest() {
  if (fwLatest) return;
  try {
    const r = await fetch('board-fw/firmware.json', { cache: 'no-store' });
    if (r.ok) fwLatest = await r.json();
  } catch { /* offline: try again at the next connect */ }
  renderFw();
}
function renderFw() {
  if (!fw.text) return;
  const on = board.state === 'on';
  if (on && !fwWasOn) { fwMsg = fwJob ? fwMsg : ''; fwFetchLatest(); }
  fwWasOn = on;
  const offer = updateOffer(board.info, fwLatest?.version ?? null);
  const v = board.info?.fw;
  const appTooOld = !!native && !nativeCanUpdate();
  fw.text.textContent = fwJob ? `Sending to the board: ${Math.round(fwJob.p * 100)}%. Keep the phone close to it.`
    : fwMsg ? fwMsg
    : !on ? 'Connect the board to see its version.'
    : offer === 'usb' ? 'This board needs one update by USB cable first: in Arduino IDE set Tools > Partition Scheme > "Minimal SPIFFS (1.9MB APP with OTA)" and upload time_board.ino. After that, updates come from here.'
    : appTooOld ? `Version ${v}. Install the newest TrackTime app to update the board from it.`
    : offer === 'update' ? `Version ${v} on the board. Version ${fwLatest.version} is ready.`
    : offer === 'current' ? `Version ${v}, up to date.`
    : `Version ${v} on the board. Couldn't check for a newer one.`;
  fw.bar.hidden = !fwJob;
  if (fwJob) fw.bar.value = fwJob.p;
  const can = board.canUpdate() && !appTooOld;
  fw.btn.hidden = !fwJob && !(can && offer === 'update');
  fw.btn.textContent = fwJob ? 'Cancel' : `Update to version ${fwLatest?.version}`;
  fw.file.hidden = !can || !!fwJob;
  devices?.render();
}
async function fwSend(bytes, version) {
  if (!looksLikeFirmware(bytes)) { fwMsg = "That file isn't time board firmware. Use the .bin from Arduino IDE (Sketch > Export Compiled Binary)."; renderFw(); return; }
  fwMsg = '';
  fwJob = { p: 0, cancel: false };
  let shownPct = -1;
  renderFw();
  try {
    await board.update(bytes, {
      onProgress: (p) => { fwJob.p = p; const pct = Math.round(p * 100); if (pct !== shownPct) { shownPct = pct; renderFw(); } },
      isCancelled: () => fwJob.cancel,
    });
    fwMsg = version ? `Sent. The board restarts with version ${version} and reconnects by itself.` : 'Sent. The board restarts and reconnects by itself.';
  } catch (e) {
    fwMsg = e?.message || String(e);
  }
  fwJob = null;
  renderFw();
}
fw.btn?.addEventListener('click', () => { if (fwJob) fwJob.cancel = true; else fwStartLatest(); });
/** Downloads the firmware built from main and sends it to the board. */
async function fwStartLatest() {
  if (fwJob || !fwLatest) return;
  fwMsg = 'Downloading the new version…'; renderFw();
  let bytes;
  try {
    const r = await fetch(`board-fw/time_board.bin?v=${fwLatest.version}`, { cache: 'no-store' });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    bytes = new Uint8Array(await r.arrayBuffer());
    if (fwLatest.size && bytes.length !== fwLatest.size) throw new Error('incomplete');
  } catch (e) {
    fwMsg = `Couldn't download the new version (${e.message}). Check the internet and try again.`; renderFw();
    return;
  }
  fwSend(bytes, fwLatest.version);
}
fw.file?.addEventListener('click', () => fw.pick.click());
fw.pick?.addEventListener('change', async () => {
  const f = fw.pick.files?.[0];
  fw.pick.value = '';
  if (f) fwSend(new Uint8Array(await f.arrayBuffer()), null);
});
board.nap(settings.ignoreSec);
if (boardSupported()) board.restore().then((ok) => { if (ok) board.brightness(settings.boardBrightness ?? 60); });
/** Wall-clock time (epoch ms) of a frame time from the detector clock. */
function frameEpoch(t) {
  if (timeSource === 'native') return ncam.epochOffset + t; // sensor clock + its offset
  // captureTime and rVFC/rAF "now" share the performance.now() timeline.
  if (timeSource !== 'media') return performance.timeOrigin + t;
  mediaEpoch ??= Date.now() - lastFrameT;
  return mediaEpoch + t;
}
let resting = false;         // true while frames are skipped inside the ignore window

// ---------- Pacemaker plan (from the #pm= link) ----------
const PLAN_KEY = 'tracktime.plan.v1';
let plan = loadSavedPlan();
let announcedBlock = 0;      // last block index "next block" was said for
function loadSavedPlan() {
  try { return JSON.parse(sessionStorage.getItem(PLAN_KEY)) || null; } catch { return null; }
}
function setPlan(p) {
  plan = p;
  workouts?.setPlan(planWorkout(p));
  try {
    if (p) sessionStorage.setItem(PLAN_KEY, JSON.stringify(p)); else sessionStorage.removeItem(PLAN_KEY);
  } catch { /* private mode */ }
  if (session && !session.laps.length) { session.plan = p; persistSession(); }
  renderOpenInApp();
  announcedBlock = 0;
  planTop = 0; planOverMarkers = false; wkCardTop = 0; wkCardOver = false;
  renderPlan();
  renderLaps();
  if (state === 'setup') drawOverlay(); // may step the new strip aside
}
function readPlanLink() {
  const r = planFromHash(location.hash);
  if (!r) return;
  // Keep the plan for this visit, but take it out of the address bar.
  try { history.replaceState(null, '', location.pathname + location.search); } catch { /* ignored */ }
  if (r.error) { showToast(r.error, 'info'); return; }
  setPlan(r.plan);
  showToast(`Plan loaded: ${r.plan.name}`);
}
window.addEventListener('hashchange', readPlanLink);

let toastTimer = null;
function showToast(text, kind = 'ok') {
  els.toastText.textContent = text;
  els.toastIcon.setAttribute('href', kind === 'ok' ? '#i-tick' : '#i-info');
  els.toastIcon.parentNode.style.color = kind === 'ok' ? '' : 'var(--tt-amber)';
  els.toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { els.toast.hidden = true; }, 6000);
}
els.toast.addEventListener('click', () => { els.toast.hidden = true; });

/** Plan-clock ms now (since the first crossing), or null before it. */
function planNow() {
  if (counter.startTime === null) return null;
  return Math.max(0, lastFrameT - counter.startTime);
}
function currentProgress() {
  if (!planMode()) return null;
  const laps = counter.laps.map((l) => ({ ms: l.ms, t: l.at - counter.startTime }));
  return planProgress(plan, laps, planNow());
}
// Plan strip. Rebuilt on lap events and once a second for the time left;
// only text and a few classes change, never the layout around it.
function renderPlan() {
  els.planStrip.hidden = !planShown();
  boardShowLast(); // the block (and its line) may have changed
  if (!plan) return;
  const t = boardParts(plan, currentProgress());
  setText(els.planName, plan.name);
  setText(els.planBlock, t.block);
  els.planMain.hidden = t.done;
  els.planDone.hidden = !t.done;
  if (t.done) {
    setText(els.planDoneSub, t.doneSub);
    setText(els.planNext, '');
    els.planNext.hidden = true;
    return;
  }
  els.planNext.hidden = false;
  const sw = `swatch${t.swatch ? ` sw-${t.swatch}` : ''}`;
  if (els.planSwatch.className !== sw) els.planSwatch.className = sw;
  els.planSwatch.hidden = !t.swatch;
  setText(els.planWhere, t.line);
  els.planTarget.hidden = !t.target;
  els.planMain.classList.toggle('solo', !t.target);
  els.planTarget.classList.toggle('ramp', t.ramp);
  setPlanNumber(els.planTarget, t.target, t.unit);
  setPlanNumber(els.planLeft, t.left, '');
  setText(els.planSub, t.sub);
  setText(els.planNext, t.next);
}
/** "23.0" with a small unit after it; touches the DOM only when it changed. */
function setPlanNumber(el, value, unit) {
  const key = `${value}|${unit}`;
  if (el.dataset.v === key) return;
  el.dataset.v = key;
  el.textContent = value;
  if (unit) { const u = document.createElement('small'); u.textContent = ` ${unit}`; el.append(u); }
}
setInterval(() => { if (plan && !els.panel.hidden && !els.planStrip.hidden) renderPlan(); }, 1000);

// Two taps for anything that loses work: the first arms the button for 3 s
// and says what the second tap will do.
const ARM_MS = 3000;
function arm(btn, onArm, onDisarm) {
  if (btn._armTimer) { clearTimeout(btn._armTimer); btn._armTimer = null; return true; }
  onArm();
  btn._armTimer = setTimeout(() => { btn._armTimer = null; onDisarm(); }, ARM_MS);
  return false;
}
function disarm(btn, onDisarm) {
  if (!btn._armTimer) return;
  clearTimeout(btn._armTimer); btn._armTimer = null; onDisarm();
}

const planCloseIcon = els.planClose.innerHTML;
const resetPlanClose = () => { els.planClose.classList.remove('confirm'); els.planClose.innerHTML = planCloseIcon; };
els.planClose.addEventListener('click', () => {
  const second = arm(els.planClose, () => {
    els.planClose.classList.add('confirm');
    els.planClose.textContent = 'Tap again to close';
  }, resetPlanClose);
  if (!second) return;
  resetPlanClose();
  setPlan(null);
});

// ---------- coach workouts (rules: docs/workouts.md) ----------
// The engine keeps no state: the taps (start, skip, pause, resume, finish)
// plus the lap counter's crossings are replayed into a snapshot on every tick
// and crossing, so Undo and Edit last lap simply change the list.
const wkEls = Object.fromEntries(['wkStrip', 'wkHead', 'wkMute', 'wkSwatch', 'wkWhere', 'wkTarget', 'wkTargetV', 'wkTargetS',
  'wkLeft', 'wkLeftSub', 'wkTotal', 'wkNext', 'wkProg', 'wkCtl', 'wkPause', 'wkPauseIcon', 'wkPauseLabel', 'wkSkip', 'wkSkipLabel',
  'wkMuteBtn', 'wkMuteIcon', 'wkMuteLabel', 'wkFinish', 'wkFinishLabel', 'editLapBtn', 'sumIntervals'].map((id) => [id, $(id)]));
function localStore() { try { localStorage.getItem('tracktime.probe'); return localStorage; } catch { return null; } }
/** A Pacemaker plan as a workout, or null when it cannot be one. */
function planWorkout(p) {
  if (!p) return null;
  const r = workoutFromPlan(p);
  return r.workout ?? null;
}
/** Now on the detector clock (the clock crossings come on), for taps. */
function nowDet() {
  let t;
  if (timeSource === 'native' && ncam) t = Date.now() - ncam.epochOffset;
  else if (timeSource === 'media') t = mediaEpoch === null ? lastFrameT : Date.now() - mediaEpoch;
  else t = performance.now();
  return Math.max(t, lastFrameT); // never before a crossing already seen
}
const wkEvents = () => wk.taps.concat(crossingEvents(counter));
const wkSnap = (now = null) => runWorkout(wk.run, wkEvents(), now);
/** Plan-style results (band + gap) for the counter's laps: workout checks or plan bands. */
function lapBands() {
  if (!counter.laps.length) return [];
  if (wk) return lapResults(wkSnap(), counter.laps);
  if (planMode()) return currentProgress().results;
  return [];
}
function startWorkout(def) {
  const source = workouts.source();
  wk = {
    def, source, run: unrollWorkout(rideDef(def)), live: true, paused: false, muted: announcer.muted, snap: null, stopping: false,
    taps: [{ type: 'start', t: lastFrameT }], // before any crossing still to come
    voice: new VoiceQueue({ play: (parts) => announcer.playParts(parts), stop: () => announcer.stopParts(), clock: nowDet }),
  };
  announcer.unlock().then(() => announcer.loadCoachWords(WORKOUT_CLIPS)).catch(() => {});
}
function wkTap(type) {
  if (!wkLive()) return;
  wk.taps.push({ type, t: nowDet() });
  rlog('workout', { detail: type });
  if (session) { session.workout = { def: wk.def, taps: wk.taps }; persistSession(); }
  wkTick();
}
function wkTick() {
  if (!wkLive()) return;
  const snap = wkSnap(nowDet());
  const moved = wk.snap?.interval.index !== snap.interval.index || wk.snap?.state !== snap.state;
  wk.snap = snap;
  renderStrip(wkEls, snap, wk.run, { muted: wk.muted });
  renderWkCtl();
  renderStatus();
  // A quick lap is said once the team check is done (it may be taken back).
  wk.voice.sync(snap, wk.run, { muted: wk.muted, paused: snap.state === 'paused', holdFrom: detector?.quickChecking ?? Infinity });
  if (moved) boardShowLast(); // the riding line may have changed
  // The last block is done: the second team still gets its last lap, a few seconds later.
  const finished = wk.taps.some((x) => x.type === 'finish');
  if (snap.state === 'completed' && !wk.stopping && (finished || !isActive() || !(secondOn() && secondWaiting(nowDet())))) {
    wk.stopping = true;
    if (isActive()) stopTiming(); // the last block is done, or Finish
  }
}
setInterval(wkTick, 250);
function renderWkCtl() {
  const snap = wk.snap;
  const paused = wk.paused;
  wkEls.wkPause.classList.toggle('on', paused);
  wkEls.wkPauseIcon.setAttribute('href', paused ? '#i-play' : '#i-pause');
  setText(wkEls.wkPauseLabel, paused ? 'Resume' : 'Pause');
  const lastBlock = snap && snap.interval.index >= snap.interval.total - 1;
  wkEls.wkSkip.disabled = paused || !snap || snap.state !== 'running' || lastBlock || snap.interval.skipRequested;
  setText(wkEls.wkSkipLabel, snap?.interval.skipRequested ? 'Skipping' : 'Skip block');
  wkEls.wkMuteBtn.classList.toggle('on', wk.muted);
  wkEls.wkMuteIcon.setAttribute('href', wk.muted ? '#i-mute' : '#i-speaker');
  setText(wkEls.wkMuteLabel, wk.muted ? 'Unmute' : 'Mute');
}
function wkSetPaused(on) {
  if (!wkLive() || wk.paused === on) return;
  wk.paused = on;
  // After a pause the next crossing starts a new lap: the lap across it counts nowhere.
  if (!wk.paused) counter.restartNext();
  wkTap(wk.paused ? 'pause' : 'resume');
}
function wkSetMuted(on) {
  announcer.muted = on; // one mute: the workout strip's and the main page's speaker button
  if (!wkLive()) return;
  wk.muted = on;
  if (wk.muted) wk.voice.clear();
  wkTick();
}
wkEls.wkPause.addEventListener('click', () => { if (wkLive()) wkSetPaused(!wk.paused); });
wkEls.wkSkip.addEventListener('click', () => wkTap('skip'));
wkEls.wkMuteBtn.addEventListener('click', () => { if (wkLive()) wkSetMuted(!wk.muted); });
const resetFinish = () => { wkEls.wkFinish.classList.remove('armed'); setText(wkEls.wkFinishLabel, 'Finish'); };
wkEls.wkFinish.addEventListener('click', () => {
  if (!wkLive()) return;
  const second = arm(wkEls.wkFinish, () => { wkEls.wkFinish.classList.add('armed'); setText(wkEls.wkFinishLabel, 'Tap again'); }, resetFinish);
  if (!second) return;
  resetFinish();
  if (counter.startTime === null) { stopTiming(); return; } // nothing ridden yet
  wkTap('finish');
});
wkEls.editLapBtn.addEventListener('click', () => {
  const last = counter.laps[counter.laps.length - 1];
  if (!last || !wkLive()) return;
  workouts.openLapEdit(last, () => { undoLastLap(); }, (ms) => {
    const r = counter.editLast(ms, nowDet());
    if (!r) return false;
    if (session) { sessionEdit(session, r.lap, r.ms, frameEpoch(r.at)); persistSession(); }
    rlog('edit', { lap: r.lap, lapMs: Math.round(r.ms), detail: `was ${Math.round(r.was.ms)}` });
    renderLaps();
    boardShowLast();
    wkTick();
    updateIgnore();
    return true;
  });
});
/** The latest counted crossing restarted the lap (after a pause). */
function lastIsRestart() {
  const r = counter.restarts[counter.restarts.length - 1];
  const last = counter.laps[counter.laps.length - 1];
  return r !== undefined && (!last || r > last.at);
}
function renderWorkoutSetup() {
  // Only Group ride rides the picked workout (js/rideTypes.js); the Remote page always shows it.
  const show = state === 'setup' && !isActive() && (appMode !== 'track' || usesWorkout(rideType));
  workouts.renderCard(show && !(state === 'setup' && wkCardOver));
  wkEls.wkStrip.hidden = !(wkLive() && isActive());
  wkEls.wkCtl.hidden = !(wkLive() && isActive());
  els.actions.hidden = wkLive() && isActive();
  els.planStrip.hidden = !planShown();
}
workouts = initWorkouts({
  showToast, arm, disarm, storage: localStore(),
  canChange: () => !isActive(),
  onChange: () => { workouts?.renderHome(); renderWorkoutSetup(); if (state === 'setup') drawOverlay(); },
  // The Workouts page from the hub manages the list; Group ride's step picks.
  listMode: () => (appMode !== 'track' ? 'remote' : groupStep ? 'pick' : 'manage'),
  onRide: () => { if (appMode === 'remote') { remoteRide(); return; } setRideType('group'); groupStep = true; showRide(); }, // the builder's Ride: a workout is a Group ride
  onHome: showHome,
});
if (plan) workouts.setPlan(planWorkout(plan));

// ---------- opening pages: the TrackTime hub, Ride type (Group ride: then Workouts), ride settings, the camera ----------
// The ride type picked last stays picked (settings.rideType). Only Group ride
// rides a workout or Free riding, picked on its own step: the Workouts page
// with "‹ Ride type" and Next. The other types time laps like Free riding for now.
// (rideType, groupStep, rideWorkout: in "state" above, as the workouts' first onChange reads them.)
const pg = Object.fromEntries(['home', 'ride', 'homeTag', 'homeModeBtn', 'homeRemoteBack', 'rideRemoteRow', 'rideRemoteText', 'rideRemoteBtn', 'homeNewBtn', 'rideBack', 'rideSub', 'rideCoach', 'rideWarn', 'rideNext',
  'rideSecond', 'rideSecondRow', 'rideTeams', 'rideTeamsRow', 'rideRec', 'rideRecRow', 'rideRecNote', 'rideRiders', 'rideRidersRow', 'rideBoardRow', 'rideBoardText', 'rideBoardBtn', 'rideMoreBtn', 'rideGoBtn', 'rideGoLabel']
  .map((id) => [id, $(id)]));
const cameraOn = () => !!(stream || ncam);
function showHome() {
  if (isActive()) return;
  workouts.closeAll();
  workouts.renderHome();
  const rem = appMode === 'remote';
  pg.homeModeBtn.hidden = true; // the top-right Record / Remote switch does this now
  pg.homeRemoteBack.hidden = !rem;
  $('homeBack').hidden = rem;
  const step = groupStep && !rem;
  setText(pg.homeTag, rem ? 'Pick a workout for the camera phone' : step ? 'Ride free, or pick a workout' : 'Add, change and sort your workouts');
  // Managing, New workout is the page's main button; picking, it sits under the list.
  pg.homeNewBtn.classList.toggle('ghost', rem || step);
  pg.homeNewBtn.classList.toggle('primary', !rem && !step);
  setText($('homeBackLabel'), step ? 'Ride type' : 'TrackTime');
  $('homeNextBtn').hidden = !step;
  pg.ride.hidden = true;
  tabPagesOff();
  pg.home.hidden = false;
  setPages(!rem, 'home');
}
function showRide() {
  pg.home.hidden = true;
  $('rideType').hidden = true;
  setPages(false);
  fillRide();
  els.cameraError.hidden = true;
  pg.ride.hidden = false;
  pg.ride.scrollTop = 0;
}
function fillRide() {
  const wkOn = !!rideWorkout();
  const group = appMode !== 'track' || usesWorkout(rideType);
  setText(pg.rideSub, appMode !== 'track' ? workouts.label() : group ? `Group ride · ${workouts.label()}` : rideTypeName(rideType));
  setText($('rideBackLabel'), group && groupStep ? 'Group ride' : 'Ride type');
  pg.rideCoach.checked = settings.voice === 'coach';
  pg.rideWarn.checked = settings.rideWarnings !== false;
  pg.rideNext.checked = settings.rideNext !== false;
  for (const r of pg.ride.querySelectorAll('[data-wk]')) r.hidden = !wkOn;
  pg.rideTeamsRow.hidden = !group;
  for (const b of pg.rideTeams.querySelectorAll('button')) b.setAttribute('aria-pressed', String(Number(b.dataset.teams) === teamCount()));
  pg.rideSecondRow.hidden = !group || teamCount() < 2;
  pg.rideSecond.checked = !!settings.secondTeam;
  const blocked = recBlocked();
  pg.rideRec.checked = !!settings.rideRecord && !blocked;
  pg.rideRec.disabled = !!blocked;
  pg.rideRecRow.classList.toggle('off', !!blocked);
  setText(pg.rideRecNote, blocked || 'Films the ride while timing; Start becomes Start + record');
  pg.rideRidersRow.hidden = !ridersAvailable();
  pg.rideRiders.checked = settings.riders !== false;
  pg.rideBoardRow.hidden = !els.boardBtn || els.boardBtn.closest('[hidden]') !== null;
  setText(pg.rideBoardText, els.boardStatusText?.textContent || 'Not connected');
  setText(pg.rideBoardBtn, board.state !== 'off' ? 'Disconnect' : 'Connect');
  setText(pg.rideGoLabel, cameraOn() ? 'Done' : DEMO ? 'Pick a video' : 'Turn on camera');
  if (DEMO) $('rideGoIcon').setAttribute('href', cameraOn() ? '#i-camera' : '#i-film');
}
pg.homeNewBtn.addEventListener('click', () => workouts.newWorkout());
pg.rideBack.addEventListener('click', () => (usesWorkout(rideType) && groupStep ? showGroupStep() : showRideType()));
$('homeNextBtn').addEventListener('click', () => showRide());
/** Ride type: what the TrackTime button opens. */
function showRideType() {
  if (isActive() || appMode !== 'track') return;
  workouts.closeAll();
  pg.home.hidden = true; pg.ride.hidden = true;
  tabPagesOff();
  groupStep = false;
  for (const b of $('rideType').querySelectorAll('[data-type]')) b.classList.toggle('last', b.dataset.type === rideType);
  $('rideType').hidden = false;
  $('rideType').scrollTop = 0;
  setPages(true, 'rideType');
}
/** Group ride's step: Free riding or a workout, on the Workouts page. */
function showGroupStep() {
  groupStep = true;
  showHome();
}
$('rideType').addEventListener('click', (e) => {
  const b = e.target.closest('[data-type]');
  if (!b) return;
  setRideType(b.dataset.type);
  if (usesWorkout(rideType)) showGroupStep();
  else showRide();
});
$('rtBack').addEventListener('click', () => showHub());
pg.rideCoach.addEventListener('change', () => {
  settings.voice = pg.rideCoach.checked ? 'coach' : 'auto';
  announcer.mode = settings.voice; save();
  for (const r of els.voice.querySelectorAll('input[name="voice"]')) r.checked = r.value === settings.voice;
});
pg.rideWarn.addEventListener('change', () => { settings.rideWarnings = pg.rideWarn.checked; save(); });
pg.rideNext.addEventListener('change', () => { settings.rideNext = pg.rideNext.checked; save(); });
pg.rideTeams.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-teams]');
  if (!b) return;
  setTeams(Number(b.dataset.teams));
});
pg.rideSecond.addEventListener('change', () => {
  settings.secondTeam = pg.rideSecond.checked; save();
  updateIgnore();
  renderSecond();
});
pg.rideRec.addEventListener('change', () => { settings.rideRecord = pg.rideRec.checked; save(); renderStartLabel(); });
pg.rideRiders.addEventListener('change', () => { settings.riders = pg.rideRiders.checked; save(); });
pg.rideBoardBtn.addEventListener('click', () => { els.boardBtn.click(); setTimeout(fillRide, 1500); });
pg.rideMoreBtn.addEventListener('click', () => {
  pg.ride.hidden = true;
  openSettings({ page: true, back: 'ride' });
});
pg.rideGoBtn.addEventListener('click', () => {
  if (cameraOn()) { pg.ride.hidden = true; return; }
  startCamera(); // Ride settings stays up until the camera runs, and shows its errors
});
/** The ride's voice switches, over the workout's own voice settings. */
function rideDef(def) {
  const off = {};
  if (settings.rideWarnings === false) off.deviation = false;
  if (settings.rideNext === false) Object.assign(off, { nextInterval: false, minutesLeft: false, lapsCountdown: false });
  if (!Object.keys(off).length) return def;
  const quiet = (st) => (st.kind === 'set' ? { ...st, intervals: st.intervals.map(quiet) } : { ...st, voice: { ...st.voice, ...off } });
  return { ...def, voice: { ...def.voice, ...off }, intervals: def.intervals.map(quiet) };
}
/** Start timing, or Record + time when Ride settings asks for video. */
/**
 * Why this phone can't film now (Record video is greyed out with this), or
 * null. Browser: MediaRecorder is checked when recording starts.
 */
function recBlocked() {
  if (DEMO && !native) return 'Off in demo mode: the picture comes from a video file.';
  if (!native) return null;
  if (typeof native.recSupported !== 'function') return 'Needs a newer TrackTime app: install the latest one to record.';
  if (settings.slowmo) return "Off while Slow-motion 120 fps is on (Settings › Camera): the phone can't film and time at 120 at once.";
  try { return native.recSupported() ? null : "This phone can't film while timing (needs Android 10 or newer)."; } catch { return 'Recording is not available in this app.'; }
}
const recordsRide = () => !!settings.rideRecord && !recBlocked();
function renderStartLabel() {
  if (isActive()) return;
  const again = rideDone();
  els.startLabel.textContent = again ? (recordsRide() ? 'Ride again + record' : 'Ride again') : recordsRide() ? 'Start + record' : 'Start timing';
  els.startIcon.setAttribute('href', recordsRide() ? '#i-dot' : '#i-play');
  els.startBtn.classList.toggle('records', recordsRide());
}
workouts.renderHome();

// ---------- hub (this phone times): TrackTime in the middle, Workouts, Sessions, Riders, Settings around it ----------
// The pages before the camera start here and come back here ("‹ TrackTime").
// The TrackTime button opens Ride type, then Ride settings (Group ride: after
// its Workouts step), then the camera. No "Next ride" card: the ride type is picked after TrackTime (owner, Dec 11).
const tb = Object.fromEntries(['hub', 'hubGo', 'hubWkSub', 'hubSessSub', 'hubRidersSub', 'hubSetSub', 'sessPage', 'reviewPage', 'ridersPage'].map((id) => [id, $(id)]));
let tab = 'hub';
function tabPagesOff() {
  if (els.settings.open && els.settings.classList.contains('page')) els.settings.close();
  if (!tb.reviewPage.hidden) tb.reviewPage.dispatchEvent(new Event('tt-leave'));
  tb.hub.hidden = true; tb.sessPage.hidden = true; tb.reviewPage.hidden = true; tb.ridersPage.hidden = true;
  $('rideType').hidden = true;
}
/** The pages before the camera are up (the mode switch shows on them); active: which one. */
function setPages(on, active = tab) {
  document.body.classList.toggle('pages-on', on);
  if (on) tab = active;
}
/** The main screen in TrackTime mode (the Workouts list in Remote mode). */
function showHub() {
  if (isActive()) return;
  if (appMode !== 'track') { showHome(); return; }
  groupStep = false;
  workouts.closeAll();
  pg.ride.hidden = true; pg.home.hidden = true;
  tabPagesOff();
  tb.hub.hidden = false;
  tb.hub.scrollTop = 0;
  setPages(true, 'hub');
  renderHub();
}
/** One of the hub's pages ('home', 'sessions', 'review', 'riders'); quiet: the page fills itself. */
function showTab(name, { quiet = false } = {}) {
  if (appMode !== 'track' || isActive()) return;
  if (name === 'hub') { showHub(); return; }
  if (name === 'home') { groupStep = false; showHome(); return; }
  workouts.closeAll();
  pg.home.hidden = true; pg.ride.hidden = true;
  if (name !== 'review') tabPagesOff();
  else tb.hub.hidden = true;
  tb.sessPage.hidden = name !== 'sessions';
  tb.reviewPage.hidden = name !== 'review';
  tb.ridersPage.hidden = name !== 'riders';
  setPages(true, name);
  if (quiet) return;
  if (name === 'sessions') openSessions();
  if (name === 'riders') renderRidersBook();
}
/** Settings > one group, straight from the main page; its back arrow returns there. */
function openSettingsGroup(sub) {
  showSettingsPage();
  if (!els.settings.open) return;
  showSettingsGroup(sub);
  settingsDirect = true;
}
let settingsDirect = false;
function showSettingsPage() {
  settingsDirect = false;
  if (appMode !== 'track' || isActive()) return;
  workouts.closeAll();
  tabPagesOff();
  pg.home.hidden = true; pg.ride.hidden = true;
  openSettings({ page: true, back: 'hub' });
  setPages(true, 'settings');
}
tb.hub.addEventListener('click', (e) => {
  const b = e.target.closest('[data-go]');
  if (!b) return;
  if (b.dataset.go === 'settings') showSettingsPage();
  else showTab(b.dataset.go);
});
for (const id of ['sessBack', 'rbHubBack']) $(id).addEventListener('click', () => showHub());
$('homeBack').addEventListener('click', () => (groupStep && appMode === 'track' ? showRideType() : showHub()));
function recordTap() {
  if (isActive()) return;
  if (announcer.muted) showToast('The voice is muted. Unmute it with the speaker button on the main page.', 'warn');
  showRideType();
}
tb.hubGo.addEventListener('click', recordTap);
let hubSessions = 0; // ignores answers to an older count when the hub is shown again quickly
/** The hub's lines: a count or state under each section. */
function renderHub() {
  const n = workouts.savedCount();
  setText(tb.hubWkSub, n ? `${n} saved` : 'Build one');
  const known = riderBook?.riders?.length || 0;
  setText(tb.hubRidersSub, !ridersAvailable() ? 'Android app' : settings.riders === false ? 'Off' : known ? `${known} known` : 'None yet');
  setText(tb.hubSetSub, settings.voice === 'coach' ? 'Coach voice on' : 'Timing, camera, voice');
  const ask = ++hubSessions;
  store.listTimings().then((list) => {
    if (ask !== hubSessions) return;
    const unsent = list.filter((x) => x.laps?.length && (!x.sentAt || changedSinceSent(x))).length;
    setText(tb.hubSessSub, unsent ? `${unsent} not sent` : list.length ? `${list.length} kept` : 'None yet');
    tb.hubSessSub.classList.toggle('warn', unsent > 0);
  }).catch(() => { if (ask === hubSessions) { setText(tb.hubSessSub, 'Every timing'); tb.hubSessSub.classList.remove('warn'); } });
}

// ---------- modes: this phone times (TrackTime) or controls one (Remote) ----------
// Chosen every time the app opens; a QR link (#remote=CODE) goes straight to Remote.
const MODE_KEY = 'tracktime.mode.v1';
const md = Object.fromEntries(['modePage', 'modeTrack', 'modeRemote', 'modeTrackLast', 'modeRemoteLast'].map((id) => [id, $(id)]));
let remote = null;           // the coach's remote page (js/remoteView.js)
let host = null;             // this phone as the camera phone (js/remote.js)
const rideBtnText = $('wkRideBtn').lastChild;
function lastMode() { try { return localStorage.getItem(MODE_KEY); } catch { return null; } }
function keepMode(m) { try { localStorage.setItem(MODE_KEY, m); } catch { /* private mode */ } }
function showModes() {
  if (isActive()) return;
  appMode = null;
  remote?.close();
  workouts.closeAll();
  pg.home.hidden = true; pg.ride.hidden = true;
  tabPagesOff(); setPages(false);
  const last = lastMode();
  md.modeTrackLast.hidden = last !== 'track';
  md.modeRemoteLast.hidden = last !== 'remote';
  md.modePage.hidden = false;
}
function enterTrack() {
  appMode = 'track';
  keepMode('track');
  md.modePage.hidden = true;
  rideBtnText.textContent = 'Ride with these numbers';
  renderModeSwitch();
  showHub();
  startHost();
}
function enterRemote(code = null) {
  appMode = 'remote';
  keepMode('remote');
  md.modePage.hidden = true;
  pg.home.hidden = true; pg.ride.hidden = true;
  tabPagesOff(); setPages(false);
  rideBtnText.textContent = 'Send to camera phone';
  renderModeSwitch();
  remote ??= initRemote({
    storage: localStore(), showToast, arm, brokers: linkOverrides(location.search).brokers,
    pickWorkout: () => { remote.close(); showHome(); },
    showModes,
  });
  remote.open(code);
}
/** Remote mode: the workout picked in the list or builder goes to the camera phone. */
function remoteRide() {
  pg.home.hidden = true;
  remote.sendWorkout(workouts.current());
  remote.open();
}
md.modeTrack.addEventListener('click', enterTrack);
md.modeRemote.addEventListener('click', () => enterRemote());
pg.homeModeBtn.addEventListener('click', () => { if (!cameraOn()) showModes(); });
// Top-right Record / Remote switch on the hub, its pages and the Remote page (CSS shows it there).
const modeSwitch = $('modeSwitch');
function renderModeSwitch() {
  for (const b of modeSwitch.querySelectorAll('[data-mode]')) {
    const on = b.dataset.mode === appMode;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', String(on));
  }
}
/** The switch sits in the top row of whichever page is showing (no floating over titles). */
function placeModeSwitch() {
  const set = els.settings;
  const page = set.open && set.classList.contains('page') && !set.classList.contains('over-cam')
    ? set : [tb.hub, pg.home, $('sessPage'), $('ridersPage'), $('remotePage')].find((p) => !p.hidden);
  const host = page?.querySelector('.page-head, .sheet-head');
  if (host && modeSwitch.parentElement !== host) host.append(modeSwitch);
}
{
  const mo = new MutationObserver(placeModeSwitch);
  for (const el of [tb.hub, pg.home, $('sessPage'), $('ridersPage'), $('remotePage'), els.settings]) mo.observe(el, { attributes: true, attributeFilter: ['hidden', 'open', 'class'] });
}
modeSwitch.addEventListener('click', (e) => {
  const b = e.target.closest('[data-mode]');
  if (!b || b.dataset.mode === appMode || isActive() || cameraOn()) return;
  if (b.dataset.mode === 'remote') enterRemote();
  else { remote?.leave(); remote?.close(); enterTrack(); }
  renderModeSwitch();
});
pg.homeRemoteBack.addEventListener('click', () => { pg.home.hidden = true; remote.open(); });
window.addEventListener('hashchange', () => {
  const code = codeFromHash(location.hash);
  if (!code || isActive() || cameraOn()) return;
  try { history.replaceState(null, '', location.pathname + location.search); } catch { /* ignored */ }
  enterRemote(code);
});

// ---------- coach remote: the camera phone's side ----------
const rcEls = Object.fromEntries(['rcPill', 'rcHost', 'rcPairBox', 'rcQr', 'rcPairCode', 'rcPairState', 'rcHostName', 'rcRemotes', 'rcAuto', 'rcAddRemote',
  'rcAsk', 'rcAskText', 'rcHostBtn', 'rcSetText'].map((id) => [id, $(id)]));
let batteryPct = null;
navigator.getBattery?.().then((b) => {
  const read = () => { batteryPct = Math.round(b.level * 100); };
  read(); b.addEventListener('levelchange', read);
}).catch(() => {});
function startHost() {
  if (!host) {
    host = new RemoteHost({
      store: localStore(), brokers: linkOverrides(location.search).brokers,
      getState: remoteState,
      onCommand: remoteCommand,
      onChange: renderRemoteHost,
      onPresence: (r, on) => {
        if (on) showToast(`${r.name} connected: the coach's phone can control this one`);
        else showToast(`${r.name} offline. Timing carries on here.`, 'info');
      },
      onAsk: (r) => {
        if (rcEls.rcAsk.open) return;
        rcEls.rcAskText.textContent = `${r.name} wants to control this phone (workout, start, pause, finish).`;
        rcEls.rcAsk.dataset.rid = r.id;
        rcEls.rcAsk.showModal();
      },
    });
    let lastSig = '';
    setInterval(() => { // the state goes out at once when something the coach sees changed
      const sig = [state, cameraOn(), lapsKey(counter.laps), counter.startTime, wk?.taps.length, wk?.paused, wk?.muted, wk?.live, settings.voice,
        settings.rideRecord, settings.teams, !!recorder, JSON.stringify(workouts.current())?.length, workouts.label(), lastSession?.sentAt].join('|');
      if (sig !== lastSig) { lastSig = sig; host.push(); }
    }, 250);
  }
  host.ensure();
  renderRemoteHost();
}
function remoteState() {
  const laps = counter.laps;
  const active = isActive();
  return {
    mode: cameraOn() ? state : 'off', active, now: Math.round(nowDet()),
    fps: cameraOn() ? rates.app : 0, battery: batteryPct, decimals: settings.decimals,
    voiceCoach: settings.voice === 'coach', teams: teamSetting(), recWanted: !!settings.rideRecord, canRecord: !recBlocked(), rec: !!recorder,
    board: !!els.boardStatus?.classList.contains('ok'),
    pick: active ? null : { def: workouts.current(), label: workouts.label() },
    wk: wk ? { def: wk.def, taps: wk.taps.map((x) => ({ type: x.type, t: Math.round(x.t) })), paused: wk.paused, muted: wk.muted, live: wk.live } : null,
    startTime: counter.startTime === null ? null : Math.round(counter.startTime),
    restarts: counter.restarts.map((t) => Math.round(t)),
    lk: lapsKey(laps), laps: packLaps(laps),
    ended: !active && !!lastSession && laps.length > 0,
    canSend: !active && !!lastSession?.laps.length,
    sent: lastSession?.sent ? { web: lastSession.sent.web || null } : null,
  };
}
async function remoteCommand(cmd) {
  const a = cmd.args && typeof cmd.args === 'object' ? cmd.args : {};
  const no = (note) => ({ ok: false, note });
  rlog('remote', { detail: cmd.type });
  switch (cmd.type) {
    case 'start':
      if (isActive()) return { ok: true };
      if (!cameraOn() || state !== 'setup') return no('The camera phone is not in Set up yet.');
      if (typeof a.record === 'boolean') { settings.rideRecord = a.record; save(); }
      if (recordsRide()) { els.recBtn.click(); return { ok: true }; }
      return startTiming() === false ? no('Could not start timing on the camera phone.') : { ok: true };
    case 'stop':
      if (!isActive()) return { ok: true };
      if (wkLive() && counter.startTime !== null) wkTap('finish'); else stopTiming();
      return { ok: true };
    case 'pause': case 'resume':
      if (!wkLive()) return no('No workout is running.');
      wkSetPaused(cmd.type === 'pause');
      return { ok: true };
    case 'skip':
      if (!wkLive() || wkEls.wkSkip.disabled) return no('Nothing to skip right now.');
      wkTap('skip');
      return { ok: true };
    case 'mute':
      if (!wkLive()) return no('No workout is running.');
      wkSetMuted(!!a.on);
      return { ok: true };
    case 'workout': {
      if (isActive()) return no('Stop timing first, then change the workout.');
      if (!a.def) { workouts.setRemote(null); return { ok: true }; }
      const r = parseWorkout(a.def).workout ? parseWorkout(a.def) : parseWorkout(a.def, { plan: true });
      if (!r.workout) return no(r.error);
      workouts.setRemote(a.def);
      if (!pg.ride.hidden) fillRide();
      return { ok: true };
    }
    case 'voice':
      settings.voice = a.coach ? 'coach' : 'auto';
      announcer.mode = settings.voice; save();
      if (!pg.ride.hidden) fillRide();
      return { ok: true };
    case 'teams':
      if (!Number.isFinite(a.n) || a.n < 1 || a.n > 4) return no('Teams: 1 to 4.');
      setTeams(a.n);
      return { ok: true };
    case 'record':
      settings.rideRecord = !!a.on; save(); renderStartLabel();
      if (!pg.ride.hidden) fillRide();
      return { ok: true };
    case 'send': {
      const s = syncRiders(lastSession);
      if (isActive() || !s?.laps.length) return no('Nothing to send yet.');
      try {
        const answer = await sendSession(s, { api: apiFor(s) });
        s.sentAt = Date.now();
        s.sent = answer;
        await store.saveTiming(s).catch(() => {});
        return { ok: true };
      } catch { return no("Could not send. Check the camera phone's internet and try again."); }
    }
    default: return no('Unknown command.');
  }
}
function remotesLine() {
  if (!host?.remotes.length) return "Control this phone from the coach's phone";
  const on = host.connected().map((r) => r.name);
  return on.length ? `${on.join(', ')} connected` : `${host.remotes.length} remembered · none connected now`;
}
function renderRemoteHost() {
  if (!host) return;
  const on = host.connected(), gone = host.missing();
  rcEls.rcPill.hidden = !on.length && !gone.length;
  rcEls.rcPill.textContent = on.length ? 'Coach ✓' : 'Coach offline';
  rcEls.rcPill.className = on.length ? 'ok' : 'warn';
  setText(pg.rideRemoteText, remotesLine());
  setText(rcEls.rcSetText, remotesLine());
  if (rcEls.rcHost.open) renderRemoteSheet();
}
function renderRemoteSheet() {
  const rows = host.remotes.map((r) => {
    const row = document.createElement('div');
    row.className = 'row';
    const lbl = document.createElement('span');
    lbl.className = 'lbl';
    const b = document.createElement('b'); b.textContent = r.name;
    const sm = document.createElement('small');
    sm.textContent = host.isPresent(r.id) ? 'Connected now' : r.last ? `Last connected ${new Date(r.last).toLocaleString(dateLocale(), { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}` : 'Not connected yet';
    lbl.append(b, sm);
    row.append(lbl);
    if (host.isPresent(r.id)) { const p = document.createElement('span'); p.className = 'rc-on'; p.textContent = 'Live'; row.append(p); }
    const del = document.createElement('button');
    del.type = 'button'; del.className = 'btn sm ghost'; del.textContent = 'Remove';
    del.addEventListener('click', () => {
      const second = arm(del, () => { del.textContent = 'Tap again'; del.classList.add('armed'); }, () => { del.textContent = 'Remove'; del.classList.remove('armed'); });
      if (second) host.remove(r.id);
    });
    row.append(del);
    return row;
  });
  if (!rows.length) {
    const row = document.createElement('div');
    row.className = 'row';
    row.textContent = 'None yet. Tap Add a remote and scan the code with the coach’s phone.';
    rows.push(row);
  }
  const key = JSON.stringify(host.remotes.map((r) => [r.id, r.name, host.isPresent(r.id), r.last]));
  if (rcEls.rcRemotes.dataset.key !== key) { rcEls.rcRemotes.dataset.key = key; rcEls.rcRemotes.replaceChildren(...rows); }
  rcEls.rcAuto.checked = host.book.auto;
  if (host.code) {
    const n = host.remotes.length;
    if (rcEls.rcPairBox.dataset.n !== undefined && Number(rcEls.rcPairBox.dataset.n) < n) {
      rcEls.rcPairState.textContent = `Connected: ${host.remotes[0].name}. Another phone can scan too.`;
      rcEls.rcPairBox.querySelector('.linkstat').classList.add('ok');
    }
    rcEls.rcPairBox.dataset.n = String(n);
  }
}
async function openRemoteSheet() {
  startHost();
  rcEls.rcHostName.value = host.book.name;
  rcEls.rcPairBox.hidden = true;
  renderRemoteSheet();
  if (!rcEls.rcHost.open) rcEls.rcHost.showModal();
}
async function showPairing() {
  const code = host.openPairing();
  rcEls.rcPairBox.hidden = false;
  rcEls.rcPairBox.dataset.n = String(host.remotes.length);
  rcEls.rcPairBox.querySelector('.linkstat').classList.remove('ok');
  rcEls.rcPairState.textContent = "Waiting for the coach's phone…";
  rcEls.rcPairCode.textContent = `${code.slice(0, 3)} ${code.slice(3)}`;
  const url = `${location.origin}${location.pathname}#remote=${code}`;
  rcEls.rcQr.replaceChildren();
  try {
    const { default: qrcode } = await import('./vendor/qrcode.js');
    const q = qrcode(0, 'M');
    q.addData(url);
    q.make();
    rcEls.rcQr.innerHTML = q.createSvgTag({ cellSize: 6, margin: 2, scalable: true });
  } catch { rcEls.rcQr.textContent = url; }
  rcEls.rcPairBox.scrollIntoView({ block: 'nearest' });
}
rcEls.rcAddRemote.addEventListener('click', showPairing);
rcEls.rcHost.addEventListener('close', () => { host?.closePairing(); renderRemoteHost(); });
rcEls.rcHostName.addEventListener('change', () => host.rename(rcEls.rcHostName.value));
rcEls.rcAuto.addEventListener('change', () => host.setAuto(rcEls.rcAuto.checked));
rcEls.rcAsk.addEventListener('close', () => { if (rcEls.rcAsk.returnValue === 'allow') host.allow(rcEls.rcAsk.dataset.rid); });
pg.rideRemoteBtn.addEventListener('click', openRemoteSheet);
rcEls.rcHostBtn.addEventListener('click', () => { els.settings.close(); openRemoteSheet(); });

// ---------- timing sessions (kept in IndexedDB as they go) ----------
let session = null;          // the session being timed
let lastSession = null;      // the last finished session, for "Send to Pacemaker"
function sessionSettings() {
  return {
    ignoreSec: settings.ignoreSec, ignoreAuto: settings.ignoreAuto !== false, decimals: settings.decimals, voice: settings.voice,
    countSingles: !!settings.countSingles, secondTeam: secondOn(), teams: teamCount(), quickLap: quickOn(), restBetweenLaps: settings.restBetweenLaps !== false,
    sayGap: !!settings.sayGap, recorded: !!recorder,
  };
}
function persistSession(s = session) {
  if (!s || s.startedAt === null) return; // nothing worth keeping before the first crossing
  if (s === session && wk && s.workout) markWorkoutLaps(s);
  store.saveTiming(s).catch(() => { /* storage full or blocked: laps still on screen */ });
}
/**
 * Each lap's workout block and target, kept with the session so the review
 * can group laps by block and colour them (session laps and counter laps
 * are in the same order).
 */
function markWorkoutLaps(s) {
  try {
    const ivs = wk.run.intervals;
    s.workout.ivs ||= ivs.map((iv) => ({ label: intervalLine(iv), rest: iv.kind === 'rest' }));
    const byAt = new Map(wkSnap().laps.map((l) => [l.at, l]));
    counter.laps.forEach((c, i) => {
      const w = byAt.get(c.at), l = s.laps[i];
      if (!w || !l || l.lap !== c.lap) return;
      const iv = ivs[w.interval];
      l.iv = w.interval;
      if (iv && iv.kind !== 'rest' && iv.type === 'steady' && Number.isFinite(iv.targetMs)) { l.tgt = iv.targetMs; l.tol = iv.toleranceMs; }
    });
  } catch { /* the laps are kept without blocks */ }
}
/** Ends the current session; keeps it when it has laps, drops it otherwise. */
function finishSession() {
  const s = session;
  if (s && wk && s.workout) markWorkoutLaps(s);
  session = null;
  if (!s) return;
  s.endedAt = Date.now();
  if (s.laps.length) { persistSession(s); lastSession = s; resetSendBtn(); } else {
    store.deleteTiming(s.id).catch(() => {});
  }
}

// Status band: colour + word + icon + step meter, so it reads without colour.
const STATUS = {
  setup: { label: 'Set up', cls: 'st-setup', icon: 'i-setup', step: 1 },
  learning: { label: 'Keep the line clear', cls: 'st-clear', icon: 'i-clear', step: 2 },
  armed: { label: 'Waiting for first rider', cls: 'st-waiting', icon: 'i-wait', step: 3 },
  timing: { label: 'Timing', cls: 'st-timing', icon: 'i-timing', step: 4 },
};
function setState(s) {
  state = s;
  renderStatus();
  const active = isActive();
  if (active) leavePagesForTiming();
  disarm(els.startBtn, () => {});
  els.startLabel.textContent = active ? (recorder ? 'Stop recording' : 'Stop') : '';
  els.startIcon.setAttribute('href', active ? '#i-stop' : '#i-play');
  els.startBtn.classList.remove('records');
  els.startBtn.className = active ? 'btn main stop' : 'btn main primary full';
  els.actions.classList.toggle('timing', active);
  els.recBtn.hidden = true; // Record video in Ride settings decides; Start runs Record + time
  if (!active) renderStartLabel();
  $('camClose').hidden = active;
  if (active && els.camMenu.open) els.camMenu.close();
  els.settingsBtn.className = active ? 'btn main icon ghost' : 'btn ghost';
  els.markBtn.hidden = !(active && recorder);
  if (active) { els.sendNote.hidden = true; els.summary.hidden = true; }
  renderWorkoutSetup();
  if (s === 'timing' && wkLive()) wkTick();
  renderLaps();
  rlog('state', { detail: s });
  drawOverlay();
}
const isActive = () => state === 'learning' || state === 'armed' || state === 'timing';
/** After Stop: the summary is the screen's subject, the set-up rings hide. */
const rideDone = () => state === 'setup' && !els.summary.hidden;
/** The status band: the state, or Stopped after a ride; the workout's block or the ride's laps on the right. */
function renderStatus() {
  const done = rideDone();
  const st = done ? { label: 'Stopped', cls: 'st-stopped', icon: 'i-stop', step: 0 } : STATUS[state] || STATUS.setup;
  let label = st.label, right = '';
  if (done) right = els.sumMeta.textContent;
  else if (state === 'timing' && wkLive() && wk.snap) {
    label = wk.snap.state === 'paused' ? 'Paused' : 'Workout';
    const si = wk.snap.interval, iv = wk.run.intervals[si.index];
    right = wk.snap.state === 'completed' ? 'Done' : iv?.round ? `Round ${iv.round} of ${iv.rounds}` : `Block ${si.index + 1} of ${si.total}`;
  }
  const cls = `status ${st.cls}`;
  if (els.status.className !== cls) els.status.className = cls;
  els.status.dataset.state = done ? 'done' : state;
  setText(els.statusLabel, label);
  if (els.statusIcon.getAttribute('href') !== `#${st.icon}`) els.statusIcon.setAttribute('href', `#${st.icon}`);
  [...els.statusSteps.children].forEach((i, k) => i.classList.toggle('on', k < st.step));
  els.statusSteps.hidden = !!right || done;
  els.statusRight.hidden = !right;
  setText(els.statusRight, right);
}
let wasDone = false;
/** The after-ride sheet: Ride again first, then Review laps and Send, then Close camera. */
function renderDone() {
  const done = rideDone();
  document.body.classList.toggle('ride-done', done);
  els.doneRow.hidden = !done;
  els.doneClose.hidden = !done;
  els.reviewBtn.hidden = !lastSession;
  els.sendBtn.hidden = !lastSession?.laps.length;
  if (!done) els.sendNote.hidden = true;
  renderStartLabel();
  renderStatus();
  if (done !== wasDone) { wasDone = done; drawOverlay(); }
}
/** Timing started (here or from the coach's phone): the camera screen comes to the front. */
function leavePagesForTiming() {
  if (!document.body.classList.contains('pages-on')) return;
  document.body.classList.remove('pages-on');
  for (const id of ['hub', 'home', 'sessPage', 'reviewPage', 'ridersPage']) $(id).hidden = true;
  if (els.settings.open && els.settings.classList.contains('page')) els.settings.close();
}
/** Set up with no laps: a compact top (status + marker hint) and no lap row. */
function renderLayout() {
  const setupEmpty = state === 'setup' && !counter.laps.length;
  els.hud.classList.toggle('compact', setupEmpty);
  hintWanted = setupEmpty;
  els.setupHint.hidden = !setupEmpty || hintOverMarkers;
  // The lap row (Undo + chips) appears with the first lap.
  els.lapStrip.hidden = !els.summary.hidden || !counter.laps.length;
  els.planStrip.hidden = !planShown();
  renderDone();
}

// ---------- camera ----------
/** Ride settings › Turn on camera: the page stays until the picture is up. */
function cameraStarting(on) {
  pg.rideGoBtn.disabled = on;
  setText(pg.rideGoLabel, on ? (DEMO ? 'Opening the video…' : 'Starting camera…') : cameraOn() ? 'Done' : DEMO ? 'Pick a video' : 'Turn on camera');
}
function cameraRunning() {
  cameraStarting(false);
  pg.ride.hidden = true;
  els.hud.hidden = false;
  els.panel.hidden = false;
}
async function startCamera() {
  if (DEMO && !native) { pickDemoVideo(); return; } // the file picker needs this tap
  els.cameraError.hidden = true;
  cameraStarting(true);
  if (native) { startNativeCamera(); return; }
  if (!navigator.mediaDevices?.getUserMedia) {
    showCameraError("This browser can't use the camera", 'Open the app in Safari or Chrome over https.');
    return;
  }
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: cameraConstraints(30) });
    if (wantedFps() > 30) await setCameraFps(60);
  } catch (err) {
    if (err && err.name === 'NotAllowedError') {
      showCameraError('Camera access was blocked', 'Allow the camera for this app in the phone settings, then try again.');
    } else {
      showCameraError("The camera didn't start", `${err && err.name ? err.name : 'Unknown error'}. Close other camera apps and try again.`);
    }
    return;
  }
  els.video.hidden = false;
  els.video.srcObject = stream;
  await els.video.play().catch(() => {});
  cameraRunning();
  stream.getVideoTracks()[0].addEventListener('ended', () => {
    stopTiming();
    els.hud.hidden = true;
    els.panel.hidden = true;
    stream = null;
    els.video.hidden = true;
    showRide();
    showCameraError('The camera stopped', 'Tap the button below to start it again.');
  });
  setState('setup');
  // After Close the browser loop is still waiting on the video element: it carries on with the new stream.
  if (!webLoop) { webLoop = true; scheduleFrame(); }
}
let webLoop = false;
async function startNativeCamera() {
  const cam = new NativeCamera(native);
  try {
    await startNativeWithFallback(cam);
  } catch (err) {
    if (err?.name === 'NotAllowedError') {
      showCameraError('Camera access was blocked', err.permanent
        ? 'Allow the camera for TrackTime in the phone settings (App info > Permissions), then try again.'
        : 'Tap the button below and allow the camera.');
      if (err.permanent) cam.openSettings();
    } else {
      showCameraError("The camera didn't start", `${err?.message || 'Unknown error'}. Close other camera apps and try again.`);
    }
    return;
  }
  ncam = cam;
  applyShutter();
  document.documentElement.classList.add('native-cam');
  cameraRunning();
  setState('setup');
  scheduleFrame();
}
// 720p: plenty for the detector (it works at 960 px). 60 fps when the phone
// offers it, for a finer photo-finish; Record + time always uses 30 fps (half
// the video size). The fps pill shows what the camera really gives.
// "Top frame rate" (a test): ask for the most the camera says it can do.
function wantedFps() {
  if (recorder) return 30;
  if (settings.fpsMax) return 'max';
  return settings.fps60 !== false ? 60 : 30;
}
/** The app camera: 60, or 999 = its fastest range. */
function nativeFps() { return settings.fpsMax ? 999 : 60; }
/** App camera options; slowmo = 120 fps slow-motion (a test; falls back to normal when the phone has none). */
function nativeStart() { return { fps: nativeFps(), slowmo: !!settings.slowmo }; }
function cameraConstraints(fps) {
  return {
    facingMode: { ideal: 'environment' },
    width: { ideal: 1280 }, height: { ideal: 720 },
    frameRate: fps > 30 ? { ideal: fps } : { ideal: 30, max: 30 },
  };
}
/** What the camera gives now and what it says it can do, for Settings and the log. */
let cameraNote = '';
function describeCamera() {
  if (stream?.demo) return `Demo video: ${els.video.videoWidth || '?'}×${els.video.videoHeight || '?'}.`;
  const vt = stream?.getVideoTracks()[0];
  if (!vt) return 'Camera off.';
  const st = safe(() => vt.getSettings()) || {};
  const caps = safe(() => vt.getCapabilities?.()) || {};
  const max = caps.frameRate?.max;
  const now = st.frameRate ? `${Math.round(st.frameRate)} fps` : 'fps unknown';
  return `Camera now: ${st.width || '?'}×${st.height || '?'} at ${now}`
    + `${max ? `; it says up to ${Math.round(max)} fps` : ''}.${cameraNote ? ` ${cameraNote}` : ''}`;
}
/**
 * Asks the running camera for 30 or 60 fps. For 60 it tries 720p, then
 * insists (min 50 fps) at 720p and at 1080p, because some phones only offer
 * 60 fps at one size. A result smaller than 720p goes back to 720p at 30: the
 * detector needs the detail more than the frame rate.
 */
async function setCameraFps(fps) {
  if (fps === 'max') return setCameraMaxFps();
  const vt = stream?.getVideoTracks()[0];
  if (!vt) return;
  const fr = () => safe(() => vt.getSettings().frameRate) || 0;
  const short = () => { const st = safe(() => vt.getSettings()) || {}; return Math.min(st.width || 720, st.height || 720); };
  const apply = async (c) => { try { await vt.applyConstraints(c); return true; } catch (e) { return e?.name || 'refused'; } };
  const base = { facingMode: { ideal: 'environment' } };
  if (fps <= 30) {
    if (fr() && fr() <= 31) return;
    await apply(cameraConstraints(30));
    return;
  }
  if (fr() > 31 && fr() < 65) return;
  const tries = [
    cameraConstraints(60),
    { ...base, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { min: 50, ideal: 60 } },
    { ...base, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { min: 50, ideal: 60 } },
  ];
  const notes = [];
  for (const c of tries) {
    const r = await apply(c);
    if (r !== true) { notes.push(r); continue; }
    if (fr() > 31) break;
  }
  if (fr() > 31 && short() < 700) {
    cameraNote = `60 fps only came at ${short()}p, so it went back to 720p at 30.`;
    await apply(cameraConstraints(30));
  } else if (fr() <= 31) {
    cameraNote = `60 fps was not given${notes.length ? ` (${[...new Set(notes)].join(', ')})` : ''}.`;
    await apply(cameraConstraints(30));
  } else {
    cameraNote = '';
  }
  rlog('detector', { detail: describeCamera() });
}
/**
 * Test: asks for the top rate the camera reports (getCapabilities), at 720p,
 * then 1080p, then any size. Keeps whatever comes, even a smaller picture,
 * and says so in Settings.
 */
async function setCameraMaxFps() {
  const vt = stream?.getVideoTracks()[0];
  if (!vt) return;
  const caps = safe(() => vt.getCapabilities?.()) || {};
  const top = Math.round(caps.frameRate?.max || 0);
  const fr = () => safe(() => vt.getSettings().frameRate) || 0;
  const apply = async (c) => { try { await vt.applyConstraints(c); return true; } catch (e) { return e?.name || 'refused'; } };
  const base = { facingMode: { ideal: 'environment' } };
  if (!top) {
    cameraNote = 'Top rate: the browser does not say what the camera can do; asked for 60.';
    await apply(cameraConstraints(60));
  } else {
    const floor = Math.max(31, Math.floor(top * 0.9));
    const tries = [
      { ...base, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { ideal: top } },
      { ...base, width: { ideal: 1280 }, height: { ideal: 720 }, frameRate: { min: floor, ideal: top } },
      { ...base, width: { ideal: 1920 }, height: { ideal: 1080 }, frameRate: { min: floor, ideal: top } },
      { ...base, frameRate: { min: floor, ideal: top } },
    ];
    const notes = [];
    for (const c of tries) {
      const r = await apply(c);
      if (r !== true) { notes.push(r); continue; }
      if (fr() >= floor) break;
    }
    const got = Math.round(fr());
    cameraNote = got >= floor
      ? `Top rate: asked for ${top}, got ${got}.`
      : `Top rate: asked for ${top}, got ${got}${notes.length ? ` (${[...new Set(notes)].join(', ')})` : ''}.`;
  }
  rlog('detector', { detail: describeCamera() });
}
function showCameraError(title, msg) {
  els.cameraErrorTitle.textContent = title;
  els.cameraErrorText.textContent = msg;
  els.cameraError.hidden = false;
  cameraStarting(false);
  setText(pg.rideGoLabel, DEMO ? 'Pick another video' : 'Try the camera again');
}

/**
 * Close (✕ on the camera screen, outside timing): the camera goes off and the
 * tab pages come back. The line markers and the last session are kept.
 */
function stopCamera() {
  if (isActive() || recorder) return;
  if (ncam) {
    const cam = ncam;
    ncam = null;
    try { cam.stop(); } catch { /* already off */ }
    document.documentElement.classList.remove('native-cam');
  }
  if (stream?.demo) stopDemoVideo();
  if (stream) {
    for (const t of stream.getTracks()) t.stop();
    stream = null;
    els.video.srcObject = null;
    els.video.hidden = true;
  }
  if (els.settings.open) els.settings.close();
  // The ride ends with the camera: it is kept in Sessions, and the next camera starts clean.
  els.summary.hidden = true;
  counter.reset();
  team2.reset();
  renderLaps();
  els.hud.hidden = true;
  els.panel.hidden = true;
  showHub();
}
$('camClose').addEventListener('click', stopCamera);

// ---------- demo: a video file in place of the camera ----------
// The demo build (/demo) picks a video at Ride settings' last step: a Record
// video part, say. It goes through the same detection, laps, voice, workouts,
// photo-finish and summary; lap times come from the video's own clock (rVFC
// mediaTime). Picked with it: the session's log .json (its finish-line markers,
// this run only) and rider frames .jsonl (android/tools/RiderReplay.java output,
// for rider identification as in the Android app).
let demoUrl = null;
let demoRiders = null;       // RecordedRiders when rider frames were picked with the video
let demoName = '';
const demoBar = $('demoBar');
function pickDemoVideo() {
  const input = $('demoFile');
  input.value = '';
  input.click();
}
$('demoFile').addEventListener('change', async (e) => {
  const files = [...e.target.files];
  const file = files.find((f) => f.type.startsWith('video/') || /\.(mp4|webm|mov|m4v|mkv)$/i.test(f.name));
  const logFile = files.find((f) => /\.json$/i.test(f.name));
  const ridersFile = files.find((f) => /\.jsonl$/i.test(f.name));
  if (!file) { showCameraError('No video picked', 'Pick a video file (for example a Record video part), with its log .json if you have it.'); return; }
  if (logFile) {
    try {
      const log = JSON.parse(await logFile.text());
      if (log.info?.line?.top && log.info.line.inner) { settings.line = log.info.line; } // this run only, not saved
    } catch { /* not a TrackTime log: keep the markers */ }
  }
  demoRiders = null;
  if (ridersFile) {
    try { demoRiders = new RecordedRiders(await ridersFile.text()); } catch { showToast('The .jsonl has no rider frames: timing runs without riders', 'info'); }
  }
  startDemoVideo(file);
});
async function startDemoVideo(file) {
  els.cameraError.hidden = true;
  cameraStarting(true);
  if (demoUrl) URL.revokeObjectURL(demoUrl);
  demoUrl = URL.createObjectURL(file);
  demoName = file.name;
  demoLog.length = 0;
  setText($('demoLogCount'), '0');
  $('demoLogVideo').removeAttribute('src');
  $('demoLogVideo').hidden = true;
  // Stands in for the camera stream: no tracks, so the camera controls stay off.
  stream = { demo: true, getVideoTracks: () => [], getTracks: () => [] };
  els.video.srcObject = null;
  els.video.muted = true;
  els.video.loop = false;
  els.video.src = demoUrl;
  els.video.hidden = false;
  try { await els.video.play(); } catch (err) {
    stopDemoVideo();
    stream = null;
    els.video.hidden = true;
    showCameraError("The video didn't play", `${err?.name || 'Unknown error'}. Try an .mp4 file.`);
    return;
  }
  cameraRunning();
  demoBar.hidden = false;
  $('demoBoard').hidden = false;
  simBoard.key = '';
  paintSimBoard();
  renderDemoBar();
  setState('setup');
  if (!webLoop) { webLoop = true; scheduleFrame(); }
}
function stopDemoVideo() {
  els.video.pause();
  els.video.removeAttribute('src');
  els.video.load();
  if (demoUrl) URL.revokeObjectURL(demoUrl);
  demoUrl = null;
  demoRiders = null;
  demoBar.hidden = true;
  $('demoBoard').hidden = true;
}
const mmss = (s) => (Number.isFinite(s) ? `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, '0')}` : '–:––');
function renderDemoBar() {
  if (demoBar.hidden) return;
  const v = els.video, active = isActive();
  setText($('demoTime'), `${mmss(v.currentTime)} / ${mmss(v.duration)}`);
  const seek = $('demoSeek');
  if (document.activeElement !== seek) seek.value = v.duration ? String(Math.round((v.currentTime / v.duration) * 1000)) : '0';
  // A jump in the video's clock would break the lap times: no seeking while timing.
  seek.disabled = active;
  $('demoRestart').disabled = active;
  $('demoPlayIcon').setAttribute('href', v.paused ? '#i-play' : '#i-pause');
  $('demoPlay').setAttribute('aria-label', v.paused ? 'Play the video' : 'Pause the video');
  $('demoName').textContent = demoName;
}
$('demoPlay').addEventListener('click', () => {
  if (els.video.paused) { if (els.video.ended) els.video.currentTime = 0; els.video.play().catch(() => {}); } else els.video.pause();
});
$('demoRestart').addEventListener('click', () => { if (!isActive()) { els.video.currentTime = 0; els.video.play().catch(() => {}); } });
$('demoSeek').addEventListener('input', (e) => {
  if (isActive() || !els.video.duration) return;
  els.video.currentTime = (Number(e.target.value) / 1000) * els.video.duration;
});
for (const ev of ['play', 'pause', 'seeked', 'loadedmetadata']) els.video.addEventListener(ev, () => { if (stream?.demo) renderDemoBar(); });
els.video.addEventListener('ended', () => {
  if (!stream?.demo) return;
  renderDemoBar();
  showToast('The video ended', 'info');
});

/**
 * Demo: rider frames described on a computer by the app's own models
 * (android/tools/RiderReplay.java, one JSON line per frame, times in video ms)
 * stand in for the app's rider plugin, so js/riders.js runs as it does live:
 * leaders after Stop, the review sheet, Send. Frames are handed over as the
 * video reaches them.
 */
class RecordedRiders {
  constructor(text) {
    this.frames = text.split('\n').filter((l) => l.trim()).map((l) => { const o = JSON.parse(l); return o.r || o; })
      .filter((f) => typeof f.t === 'number').sort((a, b) => a.t - b.t);
    if (!this.frames.length) throw new Error('no frames');
    this.i = 0; this.until = Infinity;
  }
  get hasRiders() { return true; }
  ridersStart() {
    // From where the video is now: frames before Start are not this session's.
    this.i = 0; this.until = Infinity;
    while (this.i < this.frames.length && this.frames[this.i].t < lastFrameT) this.i++;
    return true;
  }
  ridersLap() {}
  ridersStop() { this.until = lastFrameT; }
  ridersPull() {
    const out = [], lim = Math.min(this.until, lastFrameT);
    while (this.i < this.frames.length && this.frames[this.i].t <= lim) out.push(this.frames[this.i++]);
    return out;
  }
  ridersInfo() { return { queued: 0, working: 0, recorded: this.frames.length }; }
}

// ---------- demo log: what happened, at which moment of the video ----------
// Every event the Record video log gets (crossings, laps, singles, rests,
// state, edits…) also goes here in demo mode, stamped with the video time.
// The ☰ button on the demo bar opens it; tapping a row plays that moment in a
// second player inside the sheet (paused on that frame), so the main video and the timing go on.
const DEMO_LOG_MAX = 3000;
const DEMO_LOG_SKIP = new Set(['second', 'boardLink']); // once a second / per lap radio noise
/** One log line: to the recording's log (Record video) and, in demo mode, to the demo log. */
function rlog(type, fields = {}) {
  recorder?.log(type, fields);
  if (!demoLog || !stream?.demo || DEMO_LOG_SKIP.has(type)) return;
  // frameT is the video's own clock in demo mode (rVFC mediaTime, ms).
  const vt = typeof fields.frameT === 'number' && timeSource === 'media' ? fields.frameT : Math.round(els.video.currentTime * 1000);
  demoLog.push({ vt, type, ...fields });
  if (demoLog.length > DEMO_LOG_MAX) demoLog.splice(0, demoLog.length - DEMO_LOG_MAX);
  if ($('demoLog').open) appendDemoLogRow(demoLog[demoLog.length - 1], true);
  setText($('demoLogCount'), String(demoLog.length));
}
const mmssT = (ms) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, '0')}.${Math.floor((ms % 1000) / 100)}`;
const LOG_KIND = { lap: 'ok', start: 'ok', single: 'warn', ignored: 'dim', retract: 'warn', relearn: 'warn', undo: 'warn', edit: 'warn', state: 'info' };
function demoLogText(e) {
  const bits = [];
  if (e.lap != null) bits.push(`lap ${e.lap}`);
  if (e.lapMs != null) bits.push(`${(e.lapMs / 1000).toFixed(2)} s`);
  if (e.sinceMs != null) bits.push(`${(e.sinceMs / 1000).toFixed(1)} s after the last`);
  if (e.ignoreMs != null && !e.detail) bits.push(`ignore ${(e.ignoreMs / 1000).toFixed(1)} s`);
  if (e.detail) bits.push(e.detail);
  return bits.join(' · ');
}
function appendDemoLogRow(e, scroll) {
  const list = $('demoLogList');
  const row = document.createElement('button');
  row.type = 'button';
  row.className = `dl-row ${LOG_KIND[e.type] || ''}`;
  row.dataset.vt = String(e.vt);
  const time = document.createElement('span'); time.className = 'dl-t'; time.textContent = mmssT(e.vt);
  const type = document.createElement('b'); type.className = 'dl-type'; type.textContent = e.type;
  const text = document.createElement('span'); text.className = 'dl-text'; text.textContent = demoLogText(e);
  row.append(time, type, text);
  row.setAttribute('translate', 'no');
  const nearBottom = list.scrollHeight - list.scrollTop - list.clientHeight < 40;
  list.append(row);
  if (scroll && nearBottom) list.scrollTop = list.scrollHeight;
}
function renderDemoLog() {
  const list = $('demoLogList');
  list.textContent = '';
  const shown = $('demoLogLaps').checked ? demoLog.filter((e) => ['start', 'lap', 'single', 'ignored', 'retract', 'quick', 'team2', 'undo', 'edit', 'state'].includes(e.type)) : demoLog;
  for (const e of shown) appendDemoLogRow(e, false);
  $('demoLogEmpty').hidden = demoLog.length > 0;
  list.scrollTop = list.scrollHeight;
}
$('demoLogBtn').addEventListener('click', () => {
  const v = $('demoLogVideo');
  if (demoUrl && v.getAttribute('src') !== demoUrl) v.src = demoUrl;
  renderDemoLog();
  $('demoLog').showModal();
});
$('demoLogLaps').addEventListener('change', renderDemoLog);
$('demoLogClose').addEventListener('click', () => { $('demoLogVideo').pause(); $('demoLog').close(); });
$('demoLog').addEventListener('close', () => $('demoLogVideo').pause());
$('demoLogList').addEventListener('click', (e) => {
  const row = e.target.closest('.dl-row');
  if (!row) return;
  for (const r of $('demoLogList').querySelectorAll('.dl-row.sel')) r.classList.remove('sel');
  row.classList.add('sel');
  // The exact frame of the event, paused there (the player's controls step on from it).
  const v = $('demoLogVideo'), at = Number(row.dataset.vt) / 1000;
  v.hidden = false;
  v.pause();
  v.currentTime = at;
  setText($('demoLogAt'), mmssT(Number(row.dataset.vt)));
});
$('demoLogSave').addEventListener('click', () => {
  const blob = new Blob([JSON.stringify({ video: demoName, events: demoLog }, null, 1)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `${(demoName || 'demo').replace(/\.[^.]+$/, '')}-demo-log.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
});

// ---------- demo: a simulated LED time board ----------
// Over the picture, top right: what the real board would show, drawn like the
// firmware (js/boardPreview.js): every text the app sends the board (colour,
// time, riding-line bar), and the waiting dots once the nap time has passed.
// It runs on the video's clock, so pausing the video holds it.
const simBoard = { msg: board.last, at: null, step: 0, key: '' };
{
  const write = board.write.bind(board);
  board.write = (text) => {
    if (DEMO && !String(text).startsWith('!')) { simBoard.msg = String(text); simBoard.at = els.video.currentTime * 1000; paintSimBoard(); }
    return write(text);
  };
}
function paintSimBoard() {
  const cv = $('demoBoard');
  if (!stream?.demo || cv.hidden) return;
  const now = els.video.currentTime * 1000;
  // A rewind to before the last time: the board shows it until the next one.
  const waiting = simBoard.at != null && now >= simBoard.at && isWaiting(simBoard.msg, simBoard.at || 1, board.napSec, now);
  const key = waiting ? `w${simBoard.step % 3}` : `t${simBoard.msg}`;
  if (key === simBoard.key) return;
  simBoard.key = key;
  const frame = waiting ? waitFrame(simBoard.step) : timeFrame(simBoard.msg);
  const g = cv.getContext('2d'), cw = cv.width / BOARD_W, ch = cv.height / BOARD_H;
  g.fillStyle = '#000';
  g.fillRect(0, 0, cv.width, cv.height);
  for (let y = 0; y < BOARD_H; y++) {
    for (let x = 0; x < BOARD_W; x++) {
      const c = frame[y * BOARD_W + x];
      g.fillStyle = c || '#151a1f';
      g.beginPath();
      g.arc((x + 0.5) * cw, (y + 0.5) * ch, (c ? 0.42 : 0.3) * cw, 0, Math.PI * 2);
      g.fill();
    }
  }
}
setInterval(() => { if (!els.video.paused) simBoard.step++; paintSimBoard(); }, 400); // the firmware's dots step every 400 ms

// ---------- frame loop ----------
const hasVFC = 'requestVideoFrameCallback' in HTMLVideoElement.prototype;
function scheduleFrame() {
  if (ncam) requestAnimationFrame(onNativeTick);
  else if (hasVFC) els.video.requestVideoFrameCallback(onFrame);
  else requestAnimationFrame((now) => onFrame(now, null));
}

function frameTime(now, meta) {
  // Pick one clock per session and stick to it; lap times are differences.
  if (!timeSource) {
    if (stream?.demo && typeof meta?.mediaTime === 'number') timeSource = 'media'; // a video file: its own clock
    else if (meta && typeof meta.captureTime === 'number' && meta.captureTime > 0) timeSource = 'capture';
    else if (meta && typeof meta.mediaTime === 'number' && meta.mediaTime > 0) timeSource = 'media';
    else timeSource = 'now';
  }
  if (timeSource === 'capture' && meta?.captureTime) return meta.captureTime;
  if (timeSource === 'media' && typeof meta?.mediaTime === 'number') return meta.mediaTime * 1000;
  return now;
}

// App camera: frames arrive in batches (sensor time + the line samples, read
// natively); each one goes through the same detection as a browser frame.
let nativeSecond = 0;
function onNativeTick(now) {
  if (!ncam) return;
  if (!detector) ncam.spare(-1); // not timing: the app's heavy work may run any time
  const frames = ncam.pull();
  if (now - nativeSecond > 1000) {
    nativeSecond = now;
    const i = ncam.info();
    if (ncam.update(i)) {
      drawOverlay();
      if (detector) { try { prepareDetector({ keepClock: true }); setState('learning'); } catch { /* ignored */ } }
    }
    if (camStats && i.fps && !resting) camStats.minFps = Math.min(camStats.minFps, i.fps);
    if (riderRun && session) pollRiders(lastFrameT);
    els.fps.textContent = `${i.fps || 0} fps · app${resting ? ' · rest' : ''}`;
    if (els.settings.open) fillCamera(i);
    if (recorder) {
      recorder.log('second', {
        fps: i.fps || 0, dropped: i.dropped || 0, detFrames: sec.frames, track: +sec.track.toFixed(3), apron: +sec.apron.toFixed(3),
        learning: !!detector?.learning, ...(resting ? { resting: true } : {}),
        // The app's heavy work: when it may run, jobs waiting, one running.
        ...(i.work ? { work: i.work, workQueued: i.workQueued || 0, ...(i.workRunning ? { working: true } : {}) } : {}),
      });
      sec = { frames: 0, track: 0, apron: 0 };
      showRecInfo();
    }
  }
  if (detector && frames.length) {
    for (const f of frames) {
      if (!detector) break;
      detectFrame(f.t, () => readNative(f.samples));
    }
    drawOverlay();
  }
  scheduleFrame();
}

function onFrame(now, meta) {
  if (!stream) return;
  fpsFrames++;
  noteFrameMeta(now, meta);
  if (now - fpsSince > 1000) {
    const fps = Math.round((fpsFrames * 1000) / (now - fpsSince));
    rates.app = fps;
    // "29/60 fps": the app got 29 of the 60 frames the video showed.
    const of = rates.presented > fps + 3 ? `/${rates.presented}` : '';
    els.fps.textContent = resting ? `${fps}${of} fps · rest` : `${fps}${of} fps${glSampler && !readTimes ? ' · gpu' : ''}`;
    if ($('settings').open) $('camInfo').textContent = `${describeCamera()} Now: ${ratesText()}`;
    fpsFrames = 0; fpsSince = now;
    if (riderRun && session && stream?.demo) pollRiders(lastFrameT);
    if (stream?.demo) renderDemoBar();
    if (recorder) {
      recorder.log('second', {
        fps, cam: rates.capture || undefined, shown: rates.presented || undefined, screen: rates.screen || undefined, detFrames: sec.frames, track: +sec.track.toFixed(3), apron: +sec.apron.toFixed(3),
        learning: !!detector?.learning, ...(resting ? { resting: true } : {}),
      });
      sec = { frames: 0, track: 0, apron: 0 };
      showRecInfo();
    }
  }
  if (detector && els.video.videoWidth) detectFrame(frameTime(now, meta), readFrame);
  // In Set up nothing on the overlay changes between frames (no detector), so
  // it is only redrawn on a drag, a resize or a state change.
  if (detector) drawOverlay();
  scheduleFrame();
}

/** App frame: detector samples, then the photo-finish column as grey. */
function readNative(data) {
  const n = samples.length;
  samples.set(data.subarray(0, n));
  if (!stripCol) return;
  for (let i = 0, m = stripCol.length / 3; i < m; i++) {
    const g = data[n + i];
    stripCol[i * 3] = g; stripCol[i * 3 + 1] = g; stripCol[i * 3 + 2] = g;
  }
}

/** Detection for one frame at time t; read() fills `samples` (and `stripCol`). */
function detectFrame(t, read) {
  const spare = spareUntil(t);
  ncam?.spare(spare);
  if (shouldRest(spare)) {
    // Inside the ignore window nothing can count, so skip the pixel reading
    // and detection (the heavy part) to keep the phone cooler. The camera
    // and any recording keep running.
    if (!resting) {
      resting = true;
      detector.skipGap();
      rlog('rest', { frameT: Math.round(t), detail: `detection paused until ${(RESUME_EARLY_MS / 1000).toFixed(1)} s before the window ends` });
      drawOverlay();
    }
    // The photo-finish still needs the frames just after a crossing: read
    // the pixels, but leave the detector alone (laps stay exactly the same).
    if (finishPending.length) { read(); stripBuf?.push(t, stripCol); }
    lastFrameT = t;
    takeFinishes(t);
    return;
  }
  if (resting) {
    resting = false;
    rlog('resume', { frameT: Math.round(t) });
  }
  read();
  stripBuf?.push(t, stripCol);
  updateQuick(); // the target moves with the workout's blocks
  const relearnsBefore = detector.relearns, singlesBefore = detector.singles.length;
  const hit = detector.push(samples, t);
  lastFrameT = t;
  if (detector.relearns !== relearnsBefore) {
    rlog('relearn', { frameT: t, detail: 'line looked covered for 4 s; re-learned the empty line' });
  }
  if (detector.singles.length !== singlesBefore) {
    const at = detector.singles[detector.singles.length - 1];
    rlog('single', { frameT: at, detail: 'one rider or passer-by, not a team: ignored' });
    if (detector.singles.length > 50) detector.singles.splice(0, 25);
    if (detector.retracted[detector.retracted.length - 1] === at) retractQuick(at);
  }
  if (recorder && detector && !detector.learning) {
    sec.frames++;
    sec.track = Math.max(sec.track, detector.level.track);
    sec.apron = Math.max(sec.apron, detector.level.apron);
  }
  if (state === 'learning' && !detector.learning) setState(counter.startTime === null ? 'armed' : 'timing');
  if (hit !== null) onCrossing(hit);
  lookForSecond(t);
  takeFinishes(t);
}

// Auto ignore time ("Adjust to the pace", on by default): after each counted
// crossing, Undo, Edit or Start the window is worked out again from the
// target of the lap being ridden and the last laps (autoIgnoreMs in
// detector.js). The board's radio naps for the same time. Off: the set time.
function lapTargetMs() {
  if (wk) return fastTargetMs(wk.snap ?? wkSnap(nowDet()));
  if (planMode() && counter.startTime !== null) {
    const p = currentProgress();
    if (!p.block || p.block.kind !== 'ride' || p.target === null) return null;
    return (p.block.range ? Math.min(...p.block.range) : p.target) * 1000;
  }
  return null;
}
function updateIgnore() {
  const baseMs = settings.ignoreSec * 1000;
  let ms = settings.ignoreAuto === false ? baseMs
    : autoIgnoreMs({ baseMs, laps: counter.laps, targetMs: lapTargetMs() });
  // The second team must never be taken for the first one's next lap.
  if (secondOn()) ms = Math.max(ms, SECOND.maxGapMs);
  updateQuick();
  if (ms === counter.ignoreMs) return;
  counter.ignoreMs = ms;
  if (state === 'timing') rlog('ignore', { ignoreMs: ms, detail: `ignore next ${(ms / 1000).toFixed(1)} s` });
  board.nap(Math.floor(ms / 1000)); // whole seconds, rounded down: the radio wakes a little early
}

// Quick lap time ("Quick lap time in workouts", on by default): in a workout
// lap with a target, from QUICK_EARLY_MS before its fast end the next
// crossing counts at its first wheel, without waiting ~0.5 s for the team
// check (LineDetector.quickFrom). The check still runs: when it was one
// rider, the lap is taken back (retractQuick) and the team's crossing counts
// instead, so the laps are the same as without it, only on the board sooner.
const QUICK_EARLY_MS = 2000;
function quickOn() { return settings.quickLap !== false && !settings.countSingles; }
function updateQuick() {
  if (!detector) return;
  const target = quickOn() && wkLive() && !wk.paused && !counter.restartPending && counter.lastTime !== null ? lapTargetMs() : null;
  const from = target ? counter.lastTime + target - QUICK_EARLY_MS : Infinity;
  if (from === detector.quickFrom) return;
  detector.quickFrom = from;
  if (state === 'timing' && from !== Infinity) rlog('quick', { frameT: Math.round(from), detail: `first wheel counts from ${((from - counter.lastTime) / 1000).toFixed(1)} s` });
}
/** The quick crossing at `at` was one rider: take its lap back, the team's crossing counts instead. */
function retractQuick(at) {
  const last = counter.laps[counter.laps.length - 1];
  if (!last || last.at !== at) return; // not a counted lap (ignored, or undone already)
  rlog('retract', { frameT: Math.round(at), lap: last.lap, lapMs: Math.round(last.ms), detail: 'quick lap was one rider: taken back' });
  if (boardLap?.lap === last.lap) boardLap = null;
  undoLastLap({ quiet: true });
  board.show('a|--', true); // not the lap before: the right time follows in a moment
}

// The spare time after a lap: inside the ignore window (see inRestWindow),
// where nothing can count, once the second team (if timed) has been seen.
// Returns when it ends (detection starts again; frame clock); 0 while riders
// may cross; -1 when not timing. Worked out from the lap clock on every
// frame, so Undo, Clear and a changed ignore time take effect at once.
// "Rest between laps" skips detection in it; the app's heavy work (rider
// identification, the stitched photo-finish) waits for it either way
// (ncam.spare), so it never slows the camera while riders cross.
function spareUntil(t) {
  if (!isActive() || !detector) return -1;
  if (state !== 'timing' || detector.learning || detector.quickChecking !== null || teamsWaiting(t)) return 0;
  return restEnd(counter, t);
}
/** "Rest between laps": skip detection in the spare time (until: spareUntil). */
function shouldRest(until) {
  return settings.restBetweenLaps !== false && until > 0;
}

// Reading pixels out of the video is the slow part of each frame. The GPU path
// reads back only the sample pixels; the canvas path copies a strip of the
// frame. Which is faster depends on the phone, so for the first frames both are
// timed (alternating) and the faster one is kept. Both give the same values.
const CALIBRATE_FRAMES = 40;
let readTimes = null; // { gpu: [], canvas: [] } while calibrating

function readCanvas() {
  const box = canvasBox, { x, y, w, h } = box;
  procCtx.drawImage(els.video, x / proc.scale, y / proc.scale, w / proc.scale, h / proc.scale, 0, 0, w, h);
  const img = procCtx.getImageData(0, 0, w, h);
  readSamplesRGBA({ xs: sampler.xs, ys: sampler.ys, box }, img.data, samples);
  if (strip) readStripRGBA(strip, box, img.data, stripCol);
}

function readFrame() {
  if (!glSampler) { readCanvas(); return; }
  const useGpu = !readTimes || readTimes.gpu.length <= readTimes.canvas.length;
  const t0 = performance.now();
  if (useGpu) {
    try { glSampler.read(els.video, samples, strip ? stripCol : null); } catch (err) {
      glSampler = null; readTimes = null;
      rlog('detector', { detail: `GPU sampling failed (${err?.message || err}); using canvas` });
      readCanvas();
      return;
    }
  } else {
    readCanvas();
  }
  if (!readTimes) return;
  readTimes[useGpu ? 'gpu' : 'canvas'].push(performance.now() - t0);
  if (readTimes.gpu.length + readTimes.canvas.length >= CALIBRATE_FRAMES) {
    const med = (a) => [...a].sort((p, q) => p - q)[a.length >> 1];
    const g = med(readTimes.gpu), c = med(readTimes.canvas);
    if (c < g) glSampler = null;
    readTimes = null;
    readerNote = `pixel read: gpu ${g.toFixed(1)} ms, canvas ${c.toFixed(1)} ms -> ${c < g ? 'canvas' : 'gpu'}`;
    rlog('detector', { detail: readerNote });
  }
}

function prepareDetector({ keepClock = false } = {}) {
  const vw = vidW(), vh = vidH();
  const s = 960 / Math.max(vw, vh);
  // Samples are placed on a virtual frame scaled to 960 px on the long side.
  proc = { width: Math.round(vw * s), height: Math.round(vh * s), scale: s };
  sampler = buildSampler(proc.width, proc.height, settings.line);
  samples = new Uint8Array(sampler.sampleCount);
  detector = new LineDetector(sampler, detectorTuning());
  if (!keepClock) { timeSource = null; mediaEpoch = null; }
  try { strip = photoFinishOn ? buildStripLine(proc.width, proc.height, settings.line) : null; } catch { strip = null; }
  stripCol = strip ? new Uint8Array(strip.count * 3) : null;
  stripBuf = strip ? new StripBuffer(strip.count, 600) : null; // 600 frames: 10 s at 60 fps
  finishPending = [];
  canvasBox = strip ? unionBox(sampler.box, strip.box) : sampler.box;
  if (ncam) {
    // The app reads the samples itself, at the same normalised positions,
    // followed by the photo-finish column (grey: the app reads brightness only).
    glSampler = null; readTimes = null; procCtx = null;
    ncam.setSampler(sampler, strip);
    setupBand();
    timeSource = 'native';
    rlog('detector', { detail: `${proc.width}x${proc.height}, ${sampler.sampleCount} samples, ${sampler.rowCount} rows, app camera ${vw}x${vh}` });
    return;
  }
  const canvas = document.createElement('canvas');
  canvas.width = canvasBox.w;
  canvas.height = canvasBox.h;
  procCtx = canvas.getContext('2d', { willReadFrequently: true });
  glSampler = null;
  readTimes = null;
  const forced = new URLSearchParams(location.search).get('sampler'); // 'canvas' or 'gpu' for testing
  if (forced !== 'canvas') {
    try { glSampler = new GLSampler(sampler, strip); } catch { glSampler = null; }
    if (glSampler && forced !== 'gpu') readTimes = { gpu: [], canvas: [] };
  }
  rlog('detector', { detail: `${proc.width}x${proc.height}, ${sampler.sampleCount} samples, ${sampler.rowCount} rows, ${glSampler ? 'gpu' : 'canvas'}, camera ${vw}x${vh}` });
}

// ---------- timing ----------
// Stop takes two taps (same 3 s window as Undo), so a brush with a glove
// does not end an hour of timing.
els.startBtn.addEventListener('click', async () => {
  if (isActive()) {
    const label = recorder ? 'Stop recording' : 'Stop';
    const second = arm(els.startBtn, () => {
      els.startBtn.classList.add('armed');
      els.startLabel.textContent = recorder ? 'Tap again to stop recording' : 'Tap again to stop';
    }, () => { els.startBtn.classList.remove('armed'); els.startLabel.textContent = label; });
    if (second) stopTiming();
    return;
  }
  if (recordsRide()) { els.recBtn.click(); return; }
  if (settings.rideRecord && recBlocked()) showToast(`Timing without video. ${recBlocked()}`, 'info');
  startTiming();
});

function startTiming() {
  if (!vidW()) return false;
  announcer.unlock(); // inside the tap, so phones allow sound
  counter.reset();
  team2.reset();
  boardShowLast();
  finishes.clear(); finishBuilding.clear();
  finishSession();
  const def = rideWorkout();
  wk = null;
  if (def) startWorkout(def);
  updateIgnore();
  // A TrackTime-made workout is sent without a plan; one from a Pacemaker link keeps it.
  session = newSession({ plan: wk && wk.source !== 'plan' ? null : plan, settings: sessionSettings() });
  if (wk) session.workout = { def: wk.def, taps: wk.taps };
  if (appMode === 'track') session.rideType = rideType;
  if (recorder) session.recId = recorder.id; // the video of this session (Sessions tab)
  announcedBlock = 0;
  els.summary.hidden = true;
  renderLaps();
  renderPlan();
  try { prepareDetector(); } catch (e) { els.lapInfo.textContent = e.message; return false; }
  if (ncam) {
    // Meter once on the empty track (it has been metering all through Set up),
    // then hold exposure, focus and white balance for the whole session.
    ncam.lock();
    const i = ncam.info();
    camStats = { minFps: Infinity, dropped0: i.dropped || 0 };
    startRiders(i);
  } else if (stream?.demo && demoRiders) {
    startRiders(null);
  }
  setState('learning');
  requestWakeLock();
  return true;
}

function stopTiming() {
  if (wk) { wk.snap = wkSnap(); wk.live = false; wk.paused = false; }
  takeFinishes(lastFrameT, true);
  detector = null;
  if (ncam) { ncam.unlock(); ncam.setBand(''); band = null; }
  finishSession();
  stopRiders();
  releaseWakeLock();
  if (recorder) stopRecording();
  renderSummary();
  if (stream || ncam) setState('setup');
}

// Session summary after Stop: drawn once, never during timing.
function renderSummary() {
  const laps = counter.laps;
  els.summary.hidden = !laps.length;
  if (!laps.length) return;
  const dec = settings.decimals;
  const results = lapBands();
  const s = summarize(laps, results);
  const total = laps.reduce((n, l) => n + l.ms, 0);
  const snap = wk ? wk.snap ?? wkSnap() : null;
  els.sumTitle.textContent = wk ? `${wk.def.name} ${snap.state === 'completed' ? 'done' : 'stopped'}` : plan ? plan.name : 'Free ride';
  wkEls.sumIntervals.hidden = true; // the full block table is in the session review
  const two = secondTeamLaps();
  const sub = wk ? blockLines(snap, wk.run) : [];
  if (two.length) sub.push(`Second team: average ${formatLap(two.reduce((n, l) => n + l.ms, 0) / two.length, dec)}`);
  els.sumSub.hidden = !sub.length;
  els.sumSub.textContent = sub.join(' · ');
  els.sumMeta.textContent = `${s.count} ${s.count === 1 ? 'lap' : 'laps'} · ${formatDuration(total)}`;
  setStat(els.sumBest, s.best === null ? '–' : formatLap(s.best, dec), '');
  setStat(els.sumAvg, s.average === null ? '–' : formatLap(s.average, dec), '');
  if (s.onTarget) {
    els.sumThirdK.textContent = 'On target';
    setStat(els.sumThird, String(s.onTarget.good), ` / ${s.onTarget.of}`);
  } else {
    els.sumThirdK.textContent = 'Laps';
    setStat(els.sumThird, String(s.count), '');
  }
  els.sumBars.replaceChildren(...s.bars.slice(-60).map((b) => {
    const i = document.createElement('i');
    i.className = `h${b.h}${b.band ? ` b-${b.band}` : ''}`;
    return i;
  }));
  ridersView.renderSummary(lastSession, riderWaiting ? 'Looking at the riders…' : null);
  renderDone();
}
function setStat(el, value, unit) {
  el.textContent = value;
  if (unit) { const u = document.createElement('small'); u.textContent = unit; el.append(u); }
}

function onCrossing(t) {
  if (wkLive() && wk.paused) { rlog('paused', { frameT: Math.round(t) }); return; } // the clocks stand still
  const r = counter.crossing(t);
  if (recorder || demoLog) {
    // Session time of the crossing frame (the detector confirms it a few frames later).
    const fields = recorder ? { ms: Math.round(recorder.now() - (lastFrameT - t)) } : {};
    fields.frameT = Math.round(t);
    if (r.type === 'lap') Object.assign(fields, { lap: r.lap, lapMs: Math.round(r.ms) });
    if (detector?.quickChecking === t) fields.detail = 'quick: first wheel, team check still running';
    if (r.type === 'ignored') fields.sinceMs = Math.round(r.since);
    rlog(r.type, fields);
  }
  if ((r.type === 'start' || r.type === 'lap') && stripBuf) {
    finishPending.push({ key: r.type === 'start' ? 0 : r.lap, at: t, ms: r.type === 'lap' ? r.ms : null, epoch: frameEpoch(t) });
  }
  if ((r.type === 'start' || r.type === 'lap') && riderRun) {
    riderRun.addCrossing(r.type === 'start' ? 0 : r.lap, t);
    riderSource()?.ridersLap(t);
  }
  if (r.type === 'start' || r.type === 'lap') {
    const at = frameEpoch(t);
    lapLink.sendCrossing(at, r.type === 'start' ? 0 : r.lap);
    // Sent even when it reads the same as the last lap (24.3 twice): the board
    // has gone to its waiting screen since, so the time must go out again.
    boardShowLast(true);
    if (r.type === 'lap') boardLap = { lap: r.lap, text: board.last, detectMs: Math.round(lastFrameT - t), linkMs: null };
    if (session) {
      if (r.type === 'start') sessionStart(session, at); else sessionLap(session, r.lap, r.ms, at);
      persistSession();
    }
  }
  if (r.type === 'start') {
    setState('timing');
    els.lapInfo.textContent = 'Clock started';
    announcer.sayStart();
    renderPlan();
  } else if (r.type === 'lap') {
    // In a workout the workout voice says the lap (wkTick), in the coach's words.
    if (!wkLive()) announcer.sayLap(formatLap(r.ms, voiceDecimals()), lapExtras());
    renderLaps();
    renderPlan();
  } else if (r.type === 'restart') {
    els.lapInfo.textContent = 'New lap after the pause';
    renderLaps();
  }
  if (wkLive()) wkTick();
  if (r.type !== 'ignored') updateIgnore();
}

// ---------- second team ----------
// Setting "Second team": the team behind is timed on its own (js/secondTeam.js)
// and hears its lap as it crosses. The first team's laps, the board, the
// laptop stopwatch and Pacemaker know nothing about it.
function groupRide() { return appMode !== 'track' || usesWorkout(rideType); }
function secondOn() { return !!settings.secondTeam && teamCount() > 1; }
/** Teams riding one behind the other (Ride settings "Teams"; group rides only, else 1). */
function teamCount() { return groupRide() ? teamSetting() : 1; }
/** The Teams setting, 1-4 (also what the coach remote shows). */
function teamSetting() { return Math.min(4, Math.max(1, Math.round(settings.teams) || 2)); }
/** Teams set here or from the coach remote. */
function setTeams(n) {
  settings.teams = Math.min(4, Math.max(1, Math.round(n) || 2)); save();
  if (!pg.ride.hidden) fillRide();
  updateIgnore();
  renderSecond();
}
/** The teams behind the latest counted crossing, at their first wheels (js/secondTeam.js teamsBehind). */
function teamsSeen() {
  const lead = counter.lastTime;
  return lead === null || !detector ? [] : teamsBehind(detector.passes, lead, teamCount() - 1);
}
/**
 * True while a team behind can still cross after the first one: the spare
 * time (heavy work, Rest between laps) starts once all have passed.
 */
function teamsWaiting(now) {
  const n = teamCount();
  const lead = counter.lastTime;
  if (n < 2 || lead === null || now < lead || now - lead > teamsSpanMs(n)) return false;
  return teamsSeen().length < n - 1;
}
function secondWaiting(now) { return teamsWaiting(now) && teamsSeen().length === 0; }
function secondTeamLaps() { return secondLaps(leadCrossings(counter), team2.crossings); }
function lookForSecond(now) {
  if (!secondOn() || !detector || state !== 'timing' || (wkLive() && wk.paused)) return;
  if (detector.quickChecking !== null) return; // the lap in front may yet be taken back
  // The second team: the first wheel after the first team has passed (no team check).
  const at = teamsSeen()[0];
  const found = at === undefined ? null : team2.take(at, leadCrossings(counter));
  if (!found) return;
  const { lap } = found;
  rlog('team2', { frameT: Math.round(found.at), detail: `gap ${Math.round(found.gap)}`, ...(lap ? { lap: lap.lap, lapMs: Math.round(lap.ms) } : {}) });
  saySecond(found);
  if (session) { saveSecond(); persistSession(); }
  renderSecond();
}
function saySecond({ at, leadAt, lap }) {
  if (wkLive()) {
    // The same instructions as the first team, with its own lap time.
    wk.voice.add(`second:${Math.round(at)}`, at, wk.muted ? null : secondTeamPhrase(leadAt, lap, wkSnap(), wk.run));
    return;
  }
  if (!lap) return;
  // Free riding: the lap; with a plan and "Say gap to target", its gap to the same target.
  const lead = counter.laps[lap.lap - 1];
  const gap = planMode() && settings.sayGap ? currentProgress().results[lap.lap - 1]?.gap ?? null : null;
  announcer.sayLap(formatLap(lap.ms, voiceDecimals()), {
    after: true, decimals: voiceDecimals(), gap: gap === null ? null : gap + (lap.ms - lead.ms) / 1000,
  });
}
/** Kept with the session; Undo and Edit can change which laps it has. */
function saveSecond() {
  const laps = secondTeamLaps().map((l) => ({ lap: l.lap, ms: Math.round(l.ms), gap: Math.round(l.gap) }));
  if (laps.length) session.second = { laps }; else delete session.second;
}
/** "Second team 24.3 · 3.1 s behind" under the first team's lap. */
function renderSecond() {
  const el = $('secondInfo');
  const gap = secondOn() && isActive() ? team2.gap(leadCrossings(counter)) : null;
  el.hidden = gap === null;
  if (gap === null) return;
  const last = secondTeamLaps().pop();
  const behind = `${(gap / 1000).toFixed(1)} s behind`;
  setText(el, last ? `Second team ${formatLap(last.ms, settings.decimals)} · ${behind}` : `Second team · ${behind}`);
}

// ---------- photo-finish ----------
// Each counted crossing gets a line-scan picture from 1 s before to 2 s after
// it (js/photofinish.js). It is built once the frames after the crossing are
// in (the app's stitched one waits for the spare time after the lap: the app
// holds its frames meanwhile), kept as a JPEG with the timing session
// (IndexedDB 'finishes', so Settings > Sessions > Review can show it later)
// and with a recording. It is only shown: lap times never change from it.
function takeFinishes(t, force = false) {
  if (!finishPending.length || !stripBuf) return;
  const ready = finishPending.filter((p) => force || t >= p.at + PF.afterMs);
  if (!ready.length) return;
  finishPending = finishPending.filter((p) => !ready.includes(p));
  for (const p of ready) buildFinish(p);
}
function buildFinish(p) {
  const pic = stripBuf.picture(p.at - PF.beforeMs, p.at + PF.afterMs);
  const rec = recorder;
  const sid = session?.id; // Stop ends the session before the last pictures are encoded
  const bandNow = band && ncam ? band : null;
  // The one-column picture is made at once (the frames move on); with the app's
  // band the stitched picture replaces it, and it is only the fallback.
  const old = pic ? new Promise((res) => {
    const c = document.createElement('canvas');
    c.width = pic.width; c.height = pic.height;
    c.getContext('2d').putImageData(new ImageData(pic.rgba, pic.width, pic.height), 0, 0);
    c.toBlob((blob) => res(blob ? {
      blob, width: pic.width, height: pic.height, t0: pic.t0 - p.at, stepMs: pic.stepMs,
      frames: pic.frames.map((f) => f + pic.t0 - p.at), rowInner: strip?.rowInner ?? 0,
    } : null), 'image/jpeg', 0.9);
  }) : Promise.resolve(null);
  finishBuilding.add(p);
  const stitched = bandNow ? ncam.bandPicture(p.at - PF.beforeMs, p.at + PF.afterMs).then((r) => {
    if (!r?.ok) { rlog('finish', { detail: `lap ${p.key}: no stitched picture (${r?.why || '?'}), one column per frame instead` }); return null; }
    return {
      blob: new Blob([base64Bytes(r.jpeg)], { type: 'image/jpeg' }), width: r.width, height: r.height,
      t0: r.t0 - p.at, stepMs: r.stepMs, frames: r.frames.map((f) => f + r.t0 - p.at),
      rowInner: bandNow.rowInner, stitched: true, speed: r.speed, gain: r.gain,
    };
  }) : Promise.resolve(null);
  Promise.all([old, stitched]).then(([o, st]) => {
    finishBuilding.delete(p);
    const pick = st || o;
    if (!pick) { if (els.finish.open && finishSrc === liveFinishes && finishKey === p.key) openFinish(p.key); return; }
    // Undo/Clear may have removed this crossing while the picture was made.
    const lapNow = p.key === 0 ? counter.startTime === p.at : counter.laps.some((l) => l.lap === p.key && l.at === p.at);
    if (!lapNow) return;
    const gaps = pick.frames.slice(1).map((f, i) => f - pick.frames[i]).sort((a, b) => a - b);
    const f = { key: p.key, ms: p.ms, at: p.at, epoch: p.epoch, ...pick, frameMs: gaps.length ? gaps[gaps.length >> 1] : null };
    finishes.set(p.key, f);
    if (sid) store.saveFinish(sid, p.key, f).catch(() => { /* storage full: still shown while the page is open */ });
    rec?.addFinish(p.key === 0 ? 'start' : `lap${String(p.key).padStart(3, '0')}`, f.blob);
    renderLaps();
    if (els.finish.open && finishSrc === liveFinishes && finishKey === p.key) openFinish(p.key);
  }).finally(() => finishBuilding.delete(p));
}
/** The app keeps a band across the line of every frame for the stitched photo-finish. */
function setupBand() {
  band = null;
  if (!ncam?.hasBand || !strip) return;
  try {
    const i = ncam.info();
    const b = buildBandLine(vidW(), vidH(), settings.line, bandCols(i.fpsTarget || 60));
    if (ncam.setBand(bandText(b)) === b.rows * b.cols) band = b;
  } catch { band = null; }
  rlog('detector', { detail: band ? `photo-finish band ${band.rows}x${band.cols}, step ${band.step.toFixed(1)} px` : 'photo-finish: one column per frame' });
}
/** Settings › Camera (app) › Shutter (developer options; 1/1000 by default): 1/N s while timing (ISO makes up the light), 0 = as metered. */
function applyShutter() {
  if (!ncam) return;
  ncam.shutter(settings.shutter ? 1e9 / settings.shutter : 0);
}
function dropFinish(key) {
  finishes.delete(key);
  if (session) store.deleteFinish(session.id, key).catch(() => {});
  finishPending = finishPending.filter((p) => p.key !== key);
}

// What the viewer shows: this session's pictures (live), or a saved
// session's from Settings > Sessions > Review.
const liveFinishes = { pics: finishes, laps: () => counter.laps, session: () => (isActive() ? null : lastSession), saved: false };
let finishSrc = liveFinishes;
let finishKey = null;
const finishView = new PhotoFinishViewer($('pfCanvas'), { onCursor: renderFinishReadout });
function finishKeys() {
  // Saved sessions step through every crossing (one without a picture says so).
  const keys = finishSrc.saved ? [0, ...finishSrc.laps().map((l) => l.lap)] : [...finishSrc.pics.keys()];
  return keys.sort((a, b) => a - b);
}
/** A saved session's picture of crossing `key` (pics: Map key -> picture). */
function openSavedFinish(s, key, pics) {
  finishSrc = { pics, laps: () => s.laps, session: () => s, saved: true };
  openFinish(key, finishSrc);
}
async function openFinish(key, src = liveFinishes) {
  finishSrc = src;
  finishKey = key;
  const f = src.pics.get(key);
  const lap = src.laps().find((l) => l.lap === key);
  const lead = leaderOf(src.session(), key);
  $('pfSub').textContent = (key === 0 ? 'Start (first crossing)'
    : `Lap ${key}${lap ? ` · ${formatLap(lap.ms, 2)}` : ''}`) + (lead ? ` · first ${lead.name}${lead.sure ? '' : ' ?'}` : '');
  const keys = finishKeys(), i = keys.indexOf(key);
  $('pfPrev').disabled = i <= 0 && !(i < 0 && keys.some((k) => k < key));
  $('pfNext').disabled = i < 0 ? !keys.some((k) => k > key) : i >= keys.length - 1;
  $('pfEmpty').hidden = !!f;
  $('pfStage').hidden = !f;
  $('pfTools').hidden = !f;
  if (!els.finish.open) els.finish.showModal();
  if (!f) {
    const waiting = !src.saved && [...finishPending, ...finishBuilding].some((p) => p.key === key);
    $('pfEmpty').textContent = waiting ? (band && ncam ? 'Building the picture… it is ready a few seconds after the riders have passed.'
      : 'Building the picture… it is ready 2 s after the crossing.')
      : src.saved ? 'No photo-finish was saved for this crossing. Sessions timed before this version kept none.'
        : 'No photo-finish for this crossing. Pictures are kept from the moment timing started.';
    $('pfRead').textContent = '';
    $('pfNote').textContent = '';
    finishView.clear();
    return;
  }
  let bitmap;
  try { bitmap = await createImageBitmap(f.blob); } catch {
    bitmap = await new Promise((res) => { const im = new Image(); im.onload = () => res(im); im.src = URL.createObjectURL(f.blob); });
  }
  if (finishKey !== key || finishSrc !== src) return;
  finishView.show({ ...f, bitmap });
  const fps = f.frameMs ? Math.round(1000 / f.frameMs) : null;
  $('pfNote').textContent = `${fps ? `${fps} fps: one frame every ${Math.round(f.frameMs)} ms. ` : ''}`
    + 'Time runs left to right; the dashed line is where the lap was timed. '
    + (f.stitched
      ? 'Stitched from the frames: each column shows what was on the line at that moment. Pinch to see the whole group. '
      : 'Between frames the picture blends the two nearest frames. ')
    + 'Moving the cursor never changes the lap time.';
}
function renderFinishReadout(ms) {
  const f = finishSrc.pics.get(finishKey);
  if (!f) { $('pfRead').textContent = ''; return; }
  const sign = ms === 0 ? '±' : ms > 0 ? '+' : '−';
  const off = `${sign}${(Math.abs(ms) / 1000).toFixed(3)} s`;
  const lap = finishSrc.laps().find((l) => l.lap === finishKey);
  const b = document.createElement('b'); b.textContent = off;
  const parts = [b, document.createTextNode(' from the timed crossing')];
  if (lap && Math.abs(ms) >= 1) {
    parts.push(document.createTextNode(` · ${t(`lap to the cursor ${formatLap(lap.ms + ms, 2)}`)}`));
  }
  $('pfRead').replaceChildren(...parts);
}
function stepFinish(d) {
  const keys = finishKeys();
  if (!keys.length) return;
  const i = keys.indexOf(finishKey);
  const next = i >= 0 ? keys[i + d] : (d > 0 ? keys.find((k) => k > finishKey) : [...keys].reverse().find((k) => k < finishKey));
  if (next !== undefined) openFinish(next, finishSrc);
}
$('pfPrev').addEventListener('click', () => stepFinish(-1));
$('pfNext').addEventListener('click', () => stepFinish(1));
$('pfZoomIn').addEventListener('click', () => finishView.zoom(0.5));
$('pfZoomOut').addEventListener('click', () => finishView.zoom(2));
$('pfFit').addEventListener('click', () => finishView.fit());
$('pfFlip').addEventListener('click', () => {
  settings.pfFlip = !settings.pfFlip; save();
  $('pfFlip').setAttribute('aria-pressed', String(!!settings.pfFlip));
  finishView.setFlip(settings.pfFlip);
});
$('pfFlip').setAttribute('aria-pressed', String(!!settings.pfFlip));
finishView.setFlip(!!settings.pfFlip);
els.laps.addEventListener('click', (e) => {
  const li = e.target.closest('li[data-lap]');
  if (li && photoFinishOn) openFinish(Number(li.dataset.lap));
});
els.lastLap.addEventListener('click', () => {
  const last = counter.laps[counter.laps.length - 1];
  if (last && photoFinishOn) openFinish(last.lap);
});

// "Say gap to target": the gap of the lap just finished, and "next block" when
// the plan moved on. Nothing extra without a plan or with the setting off.
function lapExtras() {
  const p = currentProgress();
  if (!p || !settings.sayGap) return {};
  const last = p.results[p.results.length - 1];
  const nextBlock = !p.done && p.index > announcedBlock;
  announcedBlock = Math.max(announcedBlock, p.index);
  return { gap: last?.gap ?? null, decimals: voiceDecimals(), nextBlock };
}

// Undo takes two taps and says which lap it will remove.
function resetUndo() {
  els.undoBtn.classList.remove('armed');
  els.undoLabel.textContent = 'Undo';
  els.undoSub.textContent = '';
}
els.undoBtn.addEventListener('click', () => {
  const last = counter.laps[counter.laps.length - 1];
  const restart = lastIsRestart();
  const second = arm(els.undoBtn, () => {
    els.undoBtn.classList.add('armed');
    els.undoLabel.textContent = 'Tap again';
    els.undoSub.textContent = restart ? 'Undo new lap' : last ? `Undo ${formatLap(last.ms, settings.decimals)}` : 'Undo start';
  }, resetUndo);
  if (!second) return;
  resetUndo();
  undoLastLap();
});
/** Takes back the last crossing (Undo, or Remove this lap on Fix last). */
function undoLastLap({ quiet = false } = {}) {
  const undone = counter.undoLast();
  if (undone?.restart) {
    // The crossing after a pause: it is waited for again.
    rlog('undo', { detail: 'restart' });
    renderLaps();
    wkTick();
    updateIgnore();
    return;
  }
  dropFinish(undone ? undone.lap : 0);
  riderRun?.dropCrossing(undone ? undone.lap : 0);
  if (session) { sessionUndo(session); persistSession(); }
  if (planMode()) announcedBlock = currentProgress().index;
  renderPlan();
  wkTick();
  updateIgnore();
  if (!quiet) rlog('undo', { lap: undone?.lap, detail: undone ? 'lap' : 'start' });
  if (counter.startTime === null && (state === 'timing')) setState('armed');
  if (!quiet) boardShowLast();
  renderLaps();
  if (!els.summary.hidden) renderSummary();
}

/** The target a workout lap was checked against ("24.0", "23.5–24.5"), or ''. */
function againstText(lap) {
  const w = wkSnap().laps.find((l) => l.at === lap.at);
  if (!w?.check) return '';
  if (w.check.targetMs) return formatLap(w.check.targetMs, 1);
  const iv = wk.run.intervals[w.interval];
  if (iv?.rangeMs) return `${formatLap(iv.rangeMs[0], 1)}–${formatLap(iv.rangeMs[1], 1)}`;
  return iv?.targetMs ? formatLap(iv.targetMs, 1) : '';
}
const MAX_CHIPS = 12; // more never fit on the row
function renderLaps() {
  const laps = counter.laps;
  const dec = settings.decimals;
  els.undoBtn.disabled = laps.length === 0;
  if (!laps.length) disarm(els.undoBtn, resetUndo);
  const results = lapBands();
  renderLayout();
  renderSecond();
  if (session?.second) saveSecond();
  // A workout fixes the last lap from one button on the right (change it or remove it); Undo stays for the rest.
  wkEls.editLapBtn.hidden = !wkLive() || !laps.length || lastIsRestart();
  els.undoBtn.hidden = !wkEls.editLapBtn.hidden;
  if (!laps.length) {
    els.lastLap.className = `lastlap empty${dec === 2 ? ' dp2' : ''}`;
    els.lastLap.textContent = '--.-';
    els.lapTag.hidden = true;
    els.lapInfo.textContent = counter.startTime !== null ? 'Clock started'
      : state === 'learning' ? 'Learning the empty line…'
        : state === 'armed' ? 'The first crossing starts the clock.' : '';
    els.laps.replaceChildren();
    return;
  }
  const last = laps[laps.length - 1];
  const best = Math.min(...laps.map((l) => l.ms));
  const lastResult = results[laps.length - 1];
  els.lastLap.className = `lastlap${dec === 2 ? ' dp2' : ''}${lastResult?.band ? ` b-${lastResult.band}` : ''}`;
  els.lastLap.textContent = formatLap(last.ms, dec);
  // Tag: the band in words and a mark (plan), or "New best" without a plan.
  let tag = bandTag(lastResult, dec);
  if (!tag && !planMode() && !wk && laps.length > 1 && last.ms === best) tag = { band: 'best', text: 'New best' };
  els.lapTag.hidden = !tag;
  if (tag) { els.lapTag.className = `tag b-${tag.band}`; els.lapTag.textContent = tag.text; }
  const prev = laps[laps.length - 2];
  const delta = prev ? ` · ${last.ms <= prev.ms ? '−' : '+'}${(Math.abs(last.ms - prev.ms) / 1000).toFixed(dec)}` : '';
  // In a workout the line says what the lap was measured against.
  const against = wk ? againstText(last) : '';
  els.lapInfo.textContent = against ? `Lap ${last.lap} · against ${against} · best ${formatLap(best, dec)}`
    : `Lap ${last.lap} · best ${formatLap(best, dec)}${lastResult?.break ? ' · break' : delta}`;
  els.laps.replaceChildren(...laps.slice(-MAX_CHIPS).reverse().map((l, k) => {
    const li = document.createElement('li');
    const r = results[l.lap - 1];
    const t = bandTag(r, dec);
    li.className = `chip${k === 0 ? ' latest' : ''}${l.ms === best ? ' best' : ''}${r?.band ? ` c-${r.band}` : ''}`;
    li.dataset.lap = String(l.lap);
    if (finishes.has(l.lap)) li.classList.add('pf');
    const n = document.createElement('span');
    n.className = 'n';
    n.textContent = String(l.lap);
    if (t?.mark) { const em = document.createElement('em'); em.textContent = t.mark; n.append(em); }
    const time = document.createElement('span');
    time.className = 't';
    time.textContent = formatLap(l.ms, dec);
    li.append(n, time);
    if (l.ms === best && laps.length > 1) {
      const b = document.createElement('span');
      b.className = 'bst'; b.textContent = 'Best';
      li.append(b);
    }
    return li;
  }));
}

// ---------- overlay: markers and live line state ----------
const octx = els.overlay.getContext('2d');
function contentRect() {
  const W = els.overlay.clientWidth, H = els.overlay.clientHeight;
  const vw = vidW() || 1080, vh = vidH() || 1920;
  const s = Math.min(W / vw, H / vh);
  return { x: (W - vw * s) / 2, y: (H - vh * s) / 2, w: vw * s, h: vh * s };
}
const toScreen = (p, r) => ({ x: r.x + p.x * r.w, y: r.y + p.y * r.h });

function drawOverlay() {
  const c = els.overlay, dpr = window.devicePixelRatio || 1;
  const W = c.clientWidth, H = c.clientHeight;
  if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) {
    c.width = Math.round(W * dpr); c.height = Math.round(H * dpr);
  }
  octx.setTransform(dpr, 0, 0, dpr, 0, 0);
  octx.clearRect(0, 0, W, H);
  if (state === 'off' || rideDone()) return;
  const r = contentRect();
  const a = toScreen(settings.line.top, r), b = toScreen(settings.line.inner, r);
  const dx = b.x - a.x, dy = b.y - a.y;
  const apronEnd = { x: b.x + dx * 0.27, y: b.y + dy * 0.27 };
  const lvl = detector && !detector.learning ? detector.level : { track: 0, apron: 0 };
  const covered = lvl.track > 0.08;

  octx.lineCap = 'round';
  // neutral zone part
  octx.setLineDash([7, 7]);
  octx.globalAlpha = lvl.apron > 0.05 ? 1 : 0.65;
  octx.strokeStyle = colors.amber;
  octx.lineWidth = 3;
  octx.beginPath(); octx.moveTo(b.x, b.y); octx.lineTo(apronEnd.x, apronEnd.y); octx.stroke();
  octx.setLineDash([]);
  octx.globalAlpha = 1;
  // track part: blue when clear, red while something covers it
  octx.strokeStyle = covered ? colors.red : colors.blue;
  octx.lineWidth = covered ? 4 : 3;
  octx.beginPath(); octx.moveTo(a.x, a.y); octx.lineTo(b.x, b.y); octx.stroke();

  const editable = state === 'setup';
  let free = null;
  if (editable) {
    keepHintOffMarkers(Math.min(a.y, b.y));
    keepPlanOffMarkers(Math.max(a.y, b.y));
    free = freeBand();
  }
  chips.top = drawHandle(a, 1, t('Top of track'), editable, W, free);
  chips.inner = drawHandle(b, 2, t('Inner edge'), editable, W, free);
}

// Same for the plan strip at the bottom: in Set up it steps aside while a
// ring is under it (there is nothing to read on it before timing anyway) and
// comes back when both rings are above it. It always shows while timing.
function keepPlanOffMarkers(bottomY) {
  // The workout card (or the Ride a workout button) does the same.
  const cardEl = document.getElementById('wkCard'), pickEl = document.getElementById('wkPickBtn');
  const wc = !cardEl.hidden ? cardEl : (!pickEl.hidden ? pickEl : null);
  if (wc) wkCardTop = edges(wc).top;
  if (wkCardTop) {
    const over = bottomY + 34 * mk > wkCardTop - 6;
    if (over !== wkCardOver) { wkCardOver = over; renderWorkoutSetup(); }
  }
  if (!plan || !els.summary.hidden) return;
  if (!els.planStrip.hidden) planTop = edges(els.planStrip).top;
  if (!planTop) return;
  const over = bottomY + 34 * mk > planTop - 6;
  if (over !== planOverMarkers) {
    planOverMarkers = over;
    els.planStrip.hidden = !planShown();
  }
}
/**
 * The picture band between the top card and the bottom buttons. Label chips
 * are kept inside it, so even a ring that sits under a card or a button has a
 * handle you can reach. Read only on Set up draws (drags, state changes).
 */
function freeBand() {
  // The HUD and the panel include their faded edges, which also dim the picture.
  return { top: edges(els.hud).bottom + 2, bottom: edges(els.panel).top - 2 };
}

// The Set up hint card sits under the status card. When a ring (or its label)
// would be underneath it, the card steps aside so the ring stays visible; it
// comes back once both rings are below it. Its bottom edge is measured only
// when it is showing and cached, so drawing never forces a layout.
let hintWanted = false, hintOverMarkers = false, hintBottom = 0;
function keepHintOffMarkers(topY) {
  if (!hintWanted) return;
  if (!els.setupHint.hidden) hintBottom = edges(els.setupHint).bottom;
  if (!hintBottom) return;
  const over = topY - 34 * mk < hintBottom + 6;
  if (over !== hintOverMarkers) {
    hintOverMarkers = over;
    els.setupHint.hidden = over;
  }
}

// Overlay colours come from the CSS tokens, read once (and again when the
// high-contrast setting changes), never per frame.
const colors = {};
// Ring and label size: follows the UI size, never below 0.7 so they stay easy to grab.
let mk = 1;
function readColors() {
  const cs = getComputedStyle(document.body);
  for (const k of ['blue', 'red', 'amber', 'text', 'bg']) colors[k] = cs.getPropertyValue(`--tt-${k}`).trim();
  mk = Math.min(1, Math.max(0.7, parseFloat(cs.getPropertyValue('--tt-ui-scale')) || 1));
}
/** An element's top and bottom in overlay pixels. Measured on screen, so it is
 *  right whatever the UI zoom (--tt-ui-scale) is. Only read on Set up draws. */
function edges(el) {
  const r = screenRect(el), o = screenRect(els.overlay);
  return { top: r.top - o.top, bottom: r.bottom - o.top };
}
readColors();

function drawHandle(p, n, label, editable, W, free) {
  if (!editable) {
    // Locked while timing: a small dot, so the line stays visible.
    octx.beginPath(); octx.arc(p.x, p.y, 6, 0, Math.PI * 2);
    octx.fillStyle = '#fff'; octx.fill();
    octx.lineWidth = 2; octx.strokeStyle = '#0a1622'; octx.stroke();
    return null;
  }
  // Halo marks the drag target; the ring is hollow-ish so the black line shows through.
  const k = mk;
  octx.globalAlpha = 0.7;
  octx.beginPath(); octx.arc(p.x, p.y, 30 * k, 0, Math.PI * 2);
  octx.lineWidth = 2; octx.strokeStyle = colors.blue; octx.stroke();
  octx.globalAlpha = 1;
  octx.beginPath(); octx.arc(p.x, p.y, 22 * k, 0, Math.PI * 2);
  octx.fillStyle = 'rgba(10,22,34,0.45)'; octx.fill();
  octx.lineWidth = 3 * k; octx.strokeStyle = '#fff'; octx.stroke();
  octx.fillStyle = '#fff';
  octx.textAlign = 'center'; octx.textBaseline = 'middle';
  octx.font = `800 ${Math.round(17 * k)}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
  octx.fillText(String(n), p.x, p.y + 1);
  // Label chip beside the marker (on the left when it would run off screen).
  octx.font = `700 ${Math.round(14 * k)}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
  const w = octx.measureText(label).width + 33 * k, h = 28 * k, gap = 38 * k;
  const x = p.x + gap + w > W - 4 ? p.x - gap - w : p.x + gap;
  let y = p.y - h / 2;
  if (free && free.bottom - free.top > h) y = Math.min(Math.max(y, free.top), free.bottom - h);
  const cy = y + h / 2;
  if (Math.abs(cy - p.y) > 4) {
    // The chip was pulled into view: a thin tether shows which ring it moves.
    octx.beginPath(); octx.moveTo(p.x + Math.sign(x - p.x) * 22 * k, p.y); octx.lineTo(x < p.x ? x + w : x, cy);
    octx.lineWidth = 2; octx.strokeStyle = 'rgba(255,255,255,0.6)'; octx.stroke();
  }
  octx.beginPath();
  if (octx.roundRect) octx.roundRect(x, y, w, h, 8 * k); else octx.rect(x, y, w, h);
  octx.fillStyle = 'rgba(10,22,34,0.92)'; octx.fill();
  octx.lineWidth = 1; octx.strokeStyle = 'rgba(255,255,255,0.25)'; octx.stroke();
  // Grip dots: the label is a handle too, so a finger on it leaves the ring in view.
  octx.fillStyle = 'rgba(255,255,255,0.55)';
  for (let i = 0; i < 3; i++) for (let j = 0; j < 2; j++) octx.fillRect(x + (9 + j * 5) * k, cy + (-6 + i * 5) * k, 2.5 * k, 2.5 * k);
  octx.fillStyle = '#fff';
  octx.textAlign = 'left';
  octx.fillText(label, x + 23 * k, cy + 1);
  return { x, y, w, h };
}

// A ring can be dragged by the ring itself or by its label chip. The grab
// offset is kept, so the ring moves with the finger without jumping under it.
const chips = { top: null, inner: null };
let dragging = null, grab = { x: 0, y: 0 };
const onChip = (c, pt) => c && pt.x > c.x - 8 && pt.x < c.x + c.w + 8 && pt.y > c.y - 10 && pt.y < c.y + c.h + 10;
els.overlay.addEventListener('pointerdown', (e) => {
  if (state !== 'setup' || rideDone()) return;
  const r = contentRect();
  const pt = { x: e.offsetX, y: e.offsetY };
  // Rings first (closest wins), then the labels.
  let key = null, best = 36;
  for (const k of ['top', 'inner']) {
    const s = toScreen(settings.line[k], r);
    const d = Math.hypot(s.x - pt.x, s.y - pt.y);
    if (d < best) { best = d; key = k; }
  }
  if (!key) key = ['top', 'inner'].find((k) => onChip(chips[k], pt)) || null;
  if (!key) return;
  const s = toScreen(settings.line[key], r);
  grab = { x: pt.x - s.x, y: pt.y - s.y };
  dragging = key;
  els.overlay.setPointerCapture(e.pointerId);
});
els.overlay.addEventListener('pointermove', (e) => {
  if (!dragging) return;
  const r = contentRect();
  settings.line[dragging] = {
    x: Math.min(1, Math.max(0, (e.offsetX - grab.x - r.x) / r.w)),
    y: Math.min(1, Math.max(0, (e.offsetY - grab.y - r.y) / r.h)),
  };
  drawOverlay();
});
const endDrag = () => { if (dragging) { dragging = null; save(); } };
els.overlay.addEventListener('pointerup', endDrag);
els.overlay.addEventListener('pointercancel', endDrag);
window.addEventListener('resize', () => {
  // Measure the hint again at the new size.
  hintBottom = 0; hintOverMarkers = false; els.setupHint.hidden = !hintWanted;
  planTop = 0; planOverMarkers = false; els.planStrip.hidden = !planShown();
  drawOverlay();
});
els.video.addEventListener('resize', drawOverlay);
els.video.addEventListener('loadedmetadata', drawOverlay);

function detectorTuning() {
  // "Count single riders" turns off the team check (for solo efforts). The
  // app's exact frame times make placing a crossing between frames worth it.
  const t = { ...DEFAULT_TUNING, subFrame: !!ncam };
  if (settings.countSingles) t.groupMinCoverMs = 0;
  return t;
}

// ---------- settings dialog ----------
function fillSettings() {
  els.ignoreSec.value = settings.ignoreSec;
  els.ignoreAuto.checked = settings.ignoreAuto !== false;
  renderDecimals();
  for (const r of els.voice.querySelectorAll('input[name="voice"]')) r.checked = r.value === settings.voice;
  els.highContrast.checked = document.body.classList.contains('hc');
  els.recordSound.checked = !!settings.recordSound;
  $('devMode').checked = !!settings.dev;
  els.countSingles.checked = !!settings.countSingles;
  $('quickLap').checked = settings.quickLap !== false;
  els.stopwatchCode.value = settings.stopwatchCode;
  els.boardBright.value = settings.boardBrightness ?? 60;
  renderBoard({ state: board.state, name: board.device?.name || '', detail: '', text: board.last });
  els.restBetweenLaps.checked = settings.restBetweenLaps !== false;
  els.sayGap.checked = !!settings.sayGap;
  els.fps60.checked = settings.fps60 !== false;
  els.fpsMax.checked = !!settings.fpsMax;
  els.slowmo.checked = !!settings.slowmo;
  fillRidersSettings();
  if (!native) $('camInfo').textContent = `${describeCamera()} Now: ${ratesText()}`;
}
/** Settings: a sheet over the camera, or a page of its own from the hub (page: true). */
function openSettings({ page = false, back = null } = {}) {
  settingsDirect = false;
  fillSettings();
  settingsBackTo = back;
  showSettingsGroup(null);
  if (native) fillCamera();
  if (els.settings.open) els.settings.close();
  // From the camera it is the same page as from the hub, over the camera (modal).
  const overCamera = back === 'camera';
  els.settings.classList.toggle('page', page || overCamera);
  els.settings.classList.toggle('over-cam', overCamera);
  rideGroupsTo(overCamera);
  if (page && !overCamera) els.settings.show(); else els.settings.showModal();
  els.settingsBtn.setAttribute('aria-expanded', String(!page));
}
let settingsBackTo = null; // the page's back arrow returns to 'ride' (Ride settings), 'camera' or 'hub' (TrackTime)
els.settingsBtn.addEventListener('click', () => openSettings({ back: 'camera' }));
$('settingsBack').addEventListener('click', () => {
  if (els.settings.dataset.sub && !settingsDirect) { showSettingsGroup(null); return; }
  settingsDirect = false;
  els.settings.close();
  if (settingsBackTo === 'ride') showRide();
  else if (settingsBackTo === 'hub') showHub();
});
// Settings is a short index: one line per group with its current value; a tap opens that group alone.
const SET_TITLES = { timing: 'Timing', voice: 'Voice', camera: photoFinishOn ? 'Camera and photo-finish' : 'Camera', riders: 'Riders', board: 'Time board', remote: 'Coach remote', stopwatch: 'Laptop stopwatch', display: 'Display', storage: 'Storage', about: 'About' };
const APP_V = new URL(import.meta.url).searchParams.get('v') || '';
function showSettingsGroup(sub) {
  const d = els.settings;
  if (sub) d.dataset.sub = sub; else delete d.dataset.sub;
  $('settingsTitle').textContent = sub ? SET_TITLES[sub] : 'Settings';
  const back = $('settingsBack');
  back.hidden = !sub && !settingsBackTo;
  back.setAttribute('aria-label', sub ? 'Back to Settings' : settingsBackTo === 'camera' ? 'Back to the camera' : settingsBackTo === 'hub' ? 'Back to TrackTime' : 'Back to Ride settings');
  if (sub === 'storage') fillStorage();
  if (!sub) renderSettingsIndex();
  d.querySelector('.sheet-body').scrollTop = 0;
}
$('setIndex').addEventListener('click', (e) => {
  const b = e.target.closest('[data-go]');
  if (b) showSettingsGroup(b.dataset.go);
});
function renderSettingsIndex() {
  const sum = (k, t) => setText($(`sum-${k}`), t);
  const ig = settings.ignoreAuto !== false ? `Ignore up to ${settings.ignoreSec} s · follows the pace` : `Ignore ${settings.ignoreSec} s`;
  sum('timing', `${ig} · ${settings.decimals === 2 ? '2 decimals' : '1 decimal'}${settings.countSingles ? ' · single riders count' : ''}`);
  const voices = { coach: 'Coach voice', auto: 'Automatic voice', phone: 'Phone voice', clips: 'Recorded clips' };
  sum('voice', `${voices[settings.voice] || 'Automatic voice'} · gap to target ${settings.sayGap ? 'on' : 'off'}`);
  sum('camera', native
    ? `${settings.slowmo ? 'Slow-motion 120 fps' : '60 fps'}${settings.dev ? ` · shutter ${settings.shutter ? `1/${settings.shutter}` : 'auto'}` : ''}`
    : settings.fps60 !== false ? '60 fps when the phone offers it' : '30 fps');
  const ridersRow = els.settings.querySelector('[data-go="riders"]');
  ridersRow.hidden = !ridersAvailable();
  if (!ridersRow.hidden) {
    const n = riderBook.riders.length;
    sum('riders', `${settings.riders !== false ? 'Recognise riders' : 'Off'} · ${n ? `${n} known` : 'none known yet'}`);
  }
  const bs = board.state;
  sum('board', `${bs === 'on' ? 'Connected' : bs === 'connecting' ? 'Connecting…' : bs === 'lost' ? 'Lost, reconnecting' : 'Not connected'} · brightness ${settings.boardBrightness ?? 60}`);
  sum('remote', $('rcSetText').textContent || 'Nobody paired yet');
  sum('stopwatch', settings.stopwatchCode ? `Code ${settings.stopwatchCode}${els.linkStatus.classList.contains('ok') ? ' · connected' : ''}` : 'Off');
  sum('display', `High contrast ${document.body.classList.contains('hc') ? 'on' : 'off'} · ${LANGS[currentLang()]}`);
  sum('about', `Version ${APP_V} · developer options ${settings.dev ? 'on' : 'off'}`);
  sum('storage', 'Video files and saved sessions');
  storageLine().then((t) => { if (t) sum('storage', t); });
}
async function storageLine() {
  try {
    const est = await navigator.storage?.estimate?.();
    return est?.quota ? `Using ${formatBytes(est.usage || 0)} of ${formatBytes(est.quota)}` : '';
  } catch { return ''; }
}
function fillStorage() {
  setText($('storageText'), 'Video files, sessions and photo-finish pictures.');
  storageLine().then((t) => { if (t) setText($('storageText'), `${t} the browser allows: video files, sessions and photo-finish pictures.`); });
}
$('storageVideosBtn').addEventListener('click', () => openRecordings(null, null, { back: () => fillStorage() }));
setText($('aboutVersion'), `Version ${APP_V}${native ? ' · Android app' : ''}. Lap timing from the phone camera.`);
els.settings.addEventListener('close', () => {
  els.settingsBtn.setAttribute('aria-expanded', 'false');
  els.settings.classList.remove('page', 'over-cam');
  rideGroupsTo(false);
});
/**
 * Over the camera, Settings starts with the Ride settings switches (voice,
 * warnings, Record video, riders): the same controls, moved in while it is open.
 */
function rideGroupsTo(inSettings) {
  const g = $('rideGroups'), slot = $('setRideSlot');
  slot.hidden = !inSettings;
  if (inSettings) {
    fillRide();
    if (isActive() || recorder) {
      pg.rideRec.disabled = true;
      pg.rideRecRow.classList.add('off');
      setText(pg.rideRecNote, 'Change it after Stop.');
    }
    if (g.parentElement !== slot) slot.append(g);
  } else if (g.parentElement !== pg.ride) {
    pg.ride.insertBefore(g, pg.rideMoreBtn);
  }
}
els.ignoreSec.addEventListener('change', () => {
  const v = Math.round(Number(els.ignoreSec.value));
  settings.ignoreSec = Number.isFinite(v) ? Math.min(60, Math.max(3, v)) : 14;
  els.ignoreSec.value = settings.ignoreSec;
  updateIgnore();
  save();
});
els.ignoreAuto.addEventListener('change', () => {
  settings.ignoreAuto = els.ignoreAuto.checked;
  updateIgnore();
  save();
});
els.stopwatchCode.addEventListener('change', () => {
  settings.stopwatchCode = normalizeCode(els.stopwatchCode.value);
  els.stopwatchCode.value = settings.stopwatchCode;
  lapLink.setCode(settings.stopwatchCode);
  save();
});
// iPhone without Bluetooth in the browser: the steps, and the link to open there.
$('boardIphone').hidden = !applePhone || boardSupported();
$('boardIphoneCopy').addEventListener('click', async () => {
  const url = location.origin + location.pathname;
  try { await navigator.clipboard.writeText(url); showToast('Link copied. Paste it in Bluefy.', 'ok'); } catch { showToast(url, 'info'); }
});
if (!photoFinishOn) {
  setText($('setCameraName'), 'Camera');
  setText($('gFinish'), 'Camera');
  setText($('fps60Note'), 'More exact lap times when the phone offers it. Record + time always uses 30 fps.');
}
els.boardBtn.addEventListener('click', async () => {
  if (board.state !== 'off') { board.disconnect(); return; }
  els.boardStatus.hidden = false;
  els.boardStatusText.textContent = 'Opening the Bluetooth list…';
  if (!boardSupported()) {
    els.boardStatus.hidden = false;
    els.boardStatusText.textContent = native
      ? 'This version of the app has no Bluetooth yet. Install the newest TrackTime app.'
      : applePhone ? 'No Bluetooth in this browser yet. Follow the steps below.'
      : 'No Bluetooth in this browser. Use Chrome on Android, or in Brave turn on brave://flags/#brave-web-bluetooth-api.';
    return;
  }
  try {
    await board.connect();
    board.brightness(settings.boardBrightness ?? 60);
  } catch (e) {
    if (e?.name === 'NotFoundError' && /cancel/i.test(e.message || '')) return; // picker closed
    els.boardStatus.hidden = false;
    els.boardStatusText.textContent = /adapter|not available|disabled/i.test(e?.message || '')
      ? applePhone ? 'Bluetooth is off or not allowed. Turn it on in the iPhone settings, allow it for this browser, then try again.'
      : 'Bluetooth is off or not allowed. Turn on Bluetooth (and Location on Android), give Chrome the Nearby devices permission, then try again.'
      : `Could not connect: ${e?.name || ''} ${e?.message || e}`;
  }
});
els.boardBright.addEventListener('change', () => {
  settings.boardBrightness = Math.min(255, Math.max(10, Math.round(Number(els.boardBright.value)) || 60));
  board.brightness(settings.boardBrightness);
  save();
});
// Number stepper: −/+ around the same number field.
function stepIgnore(d) {
  els.ignoreSec.value = String((Number(els.ignoreSec.value) || settings.ignoreSec) + d);
  els.ignoreSec.dispatchEvent(new Event('change'));
}
els.ignoreDown.addEventListener('click', () => stepIgnore(-1));
els.ignoreUp.addEventListener('click', () => stepIgnore(1));
// Decimals: two-button segmented control.
function renderDecimals() {
  for (const b of els.decimals.querySelectorAll('button')) b.setAttribute('aria-pressed', String(Number(b.dataset.dec) === settings.decimals));
}
els.decimals.addEventListener('click', (e) => {
  const b = e.target.closest('button[data-dec]');
  if (!b) return;
  settings.decimals = Number(b.dataset.dec);
  save(); renderDecimals(); renderLaps();
  if (!els.summary.hidden) renderSummary();
});
els.voice.addEventListener('change', (e) => {
  if (e.target.name !== 'voice') return;
  settings.voice = e.target.value; announcer.mode = settings.voice; save();
  pg.rideCoach.checked = settings.voice === 'coach';
});
// High contrast: the setting when set, otherwise the system's "more contrast".
const moreContrast = window.matchMedia?.('(prefers-contrast: more)');
function applyContrast() {
  const on = typeof settings.highContrast === 'boolean' ? settings.highContrast : !!moreContrast?.matches;
  document.body.classList.toggle('hc', on);
  readColors();
  drawOverlay();
}
moreContrast?.addEventListener?.('change', applyContrast);
// Language: Automatic (Telegram's, else the phone's), English or Ukrainian.
const langPick = $('lang');
const showLang = () => { for (const r of langPick.querySelectorAll('input')) r.checked = r.value === langSetting(); };
showLang();
langPick.addEventListener('change', (e) => { if (e.target.name === 'lang') setLangSetting(e.target.value); });
onLangChange(() => {
  announcer.lang = speechLang();
  showLang();
  renderSettingsIndex();
  drawOverlay();
});
els.highContrast.addEventListener('change', () => { settings.highContrast = els.highContrast.checked; save(); applyContrast(); });
applyContrast();
// Developer options: test switches, frame rates and Save data stay hidden
// (class dev-only) until this is on. A test switch left on still shows.
const applyDev = () => document.body.classList.toggle('dev', !!settings.dev);
$('devMode').addEventListener('change', (e) => { settings.dev = e.target.checked; save(); applyDev(); });
applyDev();
els.testVoiceBtn.addEventListener('click', () => testVoice());
async function testVoice() {
  await announcer.unlock();
  // A random lap between 14.0 and 25.9 s, so repeated taps play different digits.
  const ms = 14000 + Math.floor(Math.random() * 120) * 100;
  const text = formatLap(ms, voiceDecimals());
  const muted = announcer.muted;
  announcer.muted = false; // a test is heard even when muted (it is all queued at once)
  announcer.sayLap(text);
  announcer._muted = muted;
}
// The main page's board and speaker strips.
devices = initDevices({
  board, announcer, settings, save, boardSupported, applePhone,
  fw: {
    offer: () => (board.canUpdate() && !(native && !nativeCanUpdate()) ? updateOffer(board.info, fwLatest?.version ?? null) : 'none'),
    latest: () => fwLatest?.version ?? null,
    job: () => fwJob,
    start: () => fwStartLatest(),
  },
  openGroup: (sub) => openSettingsGroup(sub),
  setMuted: (on) => { if (wkLive()) wkSetMuted(on); else announcer.muted = on; },
  testVoice,
  connectBoard: () => { if (board.state === 'off') els.boardBtn.click(); },
  setBrightness: (v, keep) => {
    board.brightness(v);
    if (!keep) return;
    settings.boardBrightness = Math.min(255, Math.max(10, Math.round(v)));
    els.boardBright.value = settings.boardBrightness;
    save();
  },
  showToast, cameraOn,
});
// ---------- camera ⋯ menu: settings, lap times, markers, close ----------
/** Leaves the after-ride sheet for Set up, so the rings can be dragged. */
function showMarkers() {
  els.summary.hidden = true;
  renderLaps();
  drawOverlay();
}
function openCamMenu() {
  const active = isActive(), laps = counter.laps.length;
  $('markersBtn').hidden = active || !rideDone();
  els.resetMarkersBtn.hidden = active;
  els.clearBtn.hidden = !laps;
  els.copyBtn.disabled = !laps;
  els.copyNote.textContent = laps ? `${laps} ${laps === 1 ? 'lap' : 'laps'}, to paste in a message` : 'No laps yet';
  $('menuClose').hidden = active || !!recorder;
  resetClear();
  els.camMenu.showModal();
}
els.camMore.addEventListener('click', openCamMenu);
$('menuSettings').addEventListener('click', () => { els.camMenu.close(); openSettings({ back: 'camera' }); });
$('menuClose').addEventListener('click', () => { els.camMenu.close(); stopCamera(); });
$('markersBtn').addEventListener('click', () => { els.camMenu.close(); showMarkers(); });
els.resetMarkersBtn.addEventListener('click', () => {
  settings.line = structuredClone(DEFAULT_LINE); save();
  els.camMenu.close();
  if (rideDone()) showMarkers(); else drawOverlay();
  showToast('Markers back in the middle: drag them onto the line', 'info');
});
const resetClear = () => { els.clearBtn.classList.remove('armed'); $('clearLabel').textContent = 'Clear laps'; };
els.clearBtn.addEventListener('click', () => {
  const second = arm(els.clearBtn, () => {
    els.clearBtn.classList.add('armed');
    $('clearLabel').textContent = 'Tap again to clear';
  }, resetClear);
  if (!second) return;
  resetClear();
  els.camMenu.close();
  rlog('clear');
  counter.reset();
  team2.reset();
  boardShowLast();
  finishes.clear(); finishPending = []; finishBuilding.clear();
  // Laps timed so far stay in Settings > Sessions; timing carries on as a new session.
  if (session) { finishSession(); session = newSession({ plan, settings: sessionSettings() }); }
  announcedBlock = 0;
  renderPlan();
  updateIgnore();
  els.summary.hidden = true;
  if (state === 'timing') setState('armed');
  renderLaps();
});
els.copyBtn.addEventListener('click', async () => {
  const dec = settings.decimals;
  const date = new Date().toLocaleDateString(dateLocale(), { day: 'numeric', month: 'short', year: 'numeric' });
  const text = [t(`TrackTime, ${date}`), ...counter.laps.map((l) => t(`Lap ${l.lap}: ${formatLap(l.ms, dec)}`))].join('\n');
  try {
    await navigator.clipboard.writeText(text);
    els.camMenu.close();
    showToast('Lap times copied');
  } catch {
    els.copyNote.textContent = 'This browser would not copy: Sessions can share them';
  }
});
// After-ride sheet: Review laps opens this session in Sessions (the camera closes); Close camera.
els.reviewBtn.addEventListener('click', () => {
  const id = lastSession?.id;
  stopCamera();
  if (id) openSessionReview(id);
});
els.doneClose.addEventListener('click', stopCamera);

// ---------- keep the screen on ----------
async function requestWakeLock() {
  try { wakeLock = await navigator.wakeLock?.request('screen'); } catch { wakeLock = null; }
}
function releaseWakeLock() {
  try { wakeLock?.release(); } catch { /* ignored */ }
  wakeLock = null;
}
document.addEventListener('visibilitychange', () => {
  rlog('visibility', { detail: document.visibilityState });
  if (document.visibilityState !== 'visible') { recorder?.flush(); return; }
  if (detector) {
    requestWakeLock();
    // Frames were missed while hidden; re-learn the empty line, keep the clock.
    try { prepareDetector({ keepClock: true }); setState('learning'); } catch { /* ignored */ }
  }
});

// ---------- Android app ----------
function setupNative() {
  if (!native) { renderOpenInApp(); return; }
  // A Pacemaker plan handed over by the "Open in app" button (at launch, or
  // while the app is already open).
  const take = () => {
    let h = '';
    try { h = native.takeLaunchHash() || ''; } catch { /* ignored */ }
    if (h) location.hash = h;
  };
  window.__ttNativeIntent = take;
  take();
  els.nativeGroup.hidden = false;
  // Photo-finish: the app camera runs at 60 fps (or its top rate, as a test).
  els.fps60.closest('label').hidden = true;
  $('camInfo').classList.remove('dev-only');
  $('camInfo').textContent = 'Always on in the app: tap a lap time (or the big last lap) to see the picture of that crossing.';
}
// In Chrome on Android, with a plan: a button that hands the plan to the app.
function renderOpenInApp() {
  const show = !native && !!plan && /Android/i.test(navigator.userAgent);
  els.openAppBtn.hidden = !show;
  if (show) els.openAppBtn.href = openInAppLink(planToHash(plan), location.origin + location.pathname);
}
function fillCamera(i = ncam?.info()) {
  if (!i) return;
  if (!ncam) { els.camRate.textContent = 'Turn on the camera to see it.'; return; }
  let rate = `${i.fps || 0} fps now, target ${i.fpsTarget ?? '?'}`;
  if (i.mode === 'slowmo') rate += ` · ${i.slowmoNote}; camera gives ${i.camFps ?? '?'}/s, handled ${i.doneFps ?? '?'}/s, ${i.workMs ?? '?'} ms per frame (longest ${i.maxMs ?? '?'}); ${i.frameQueue ? 'frame queue' : `no frame queue${i.inputNote ? ` (${i.inputNote})` : ''}`}; locks exposure by itself`;
  else if (settings.slowmo) rate += ` · slow-motion not used: ${i.slowmoNote || i.error || (i.version >= 5 ? 'did not start' : 'update the app')}`;
  if (settings.fpsMax) rate += ` · camera ranges: ${i.fpsRanges || '?'} · slow-motion: ${i.highSpeed || (i.version >= 3 ? 'none' : 'update the app to see')}`;
  if (camStats) {
    const low = Number.isFinite(camStats.minFps) ? camStats.minFps : i.fps;
    rate += ` · since Start: lowest ${low}, ${Math.max(0, (i.dropped || 0) - camStats.dropped0)} frames dropped`;
  }
  if (!i.manualSensor && i.mode !== 'slowmo') rate += ' · this camera has no manual exposure';
  if (i.workQueued) rate += ` · rider and photo-finish work waits for a quiet line (${i.workQueued} to do)`;
  setText(els.camRate, rate);
  setText(els.camExposure, exposureText(i));
}
function nudgeExposure(d) {
  if (!ncam) return;
  ncam.nudge(d);
  // The picture of the empty line changes with the exposure: learn it again
  // (the lap clock keeps running).
  if (detector) { try { prepareDetector({ keepClock: true }); setState('learning'); } catch { /* ignored */ } }
  setTimeout(() => fillCamera(), 300);
}
function renderShutter() {
  for (const b of $('shutter').querySelectorAll('button')) b.setAttribute('aria-pressed', String(Number(b.dataset.sh) === (settings.shutter || 0)));
}
$('shutter').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-sh]');
  if (!b) return;
  settings.shutter = Number(b.dataset.sh); save();
  renderShutter();
  applyShutter();
  // A new shutter changes the picture of the empty line while timing: learn it again.
  if (detector && ncam?.info().locked) { try { prepareDetector({ keepClock: true }); setState('learning'); } catch { /* ignored */ } }
  setTimeout(() => fillCamera(), 300);
});
renderShutter();
els.expDarker.addEventListener('click', () => nudgeExposure(-1));
els.expBrighter.addEventListener('click', () => nudgeExposure(1));

// ---------- riders (app) ----------
// The app describes the riders near the line around each counted crossing
// (TrackCameraPlugin); js/riders.js decides who is who. Nothing is said or
// asked during timing: after Stop the summary shows each lap's leader and the
// review sheet takes corrections before Send to Pacemaker. The riders (their
// colours and names) are kept for the next session.
const RIDERS_KEY = 'tracktime.riders.v1';
let riderBook = loadRiderBook();
let riderRun = null;        // this session's (or, after Stop, the last session's) rider matching
let riderWaiting = false;   // after Stop, until the app has described the last frames
let riderWaitTimer = null;
/** Who describes the frames: the app's camera, or (demo) rider frames picked with the video. */
const riderSource = () => ncam || (stream?.demo ? demoRiders : null);
const ridersAvailable = () => !!native && (() => { try { return native.version() >= RIDERS_MIN; } catch { return false; } })();

function loadRiderBook() {
  try { return bookFromJSON(JSON.parse(localStorage.getItem(RIDERS_KEY))); } catch { return new RiderBook(); }
}
function saveRiderBook() {
  // Full: fewer samples per look (the riders stay, a little less exact) before giving up.
  for (const samples of [Infinity, 6, 3]) {
    try { localStorage.setItem(RIDERS_KEY, JSON.stringify(bookToJSON(riderBook, samples))); return; } catch { /* full or private */ }
  }
  showToast('No room left on the phone to keep the riders. Remove kits or riders you don\'t need.', 'warn');
}

function startRiders(info) {
  clearTimeout(riderWaitTimer);
  riderWaiting = false;
  riderRun = null;
  const src = riderSource();
  if (!src?.hasRiders || settings.riders === false) return;
  if (ncam && modelsState().state === 'missing') { showToast('Rider models are not downloaded: Settings > Riders', 'info'); return; }
  // About 30 frames a second is enough for the models: every 2nd at 60 fps, every 4th at 120.
  const every = Math.max(1, Math.round((info?.fpsTarget || 60) / 30));
  if (src.ridersStart(settings.line, every)) {
    riderRun = new RiderRun(settings.line, riderBook);
    riderRun.sessionId = session?.id;
  }
}

/** Frames the app has described: into their crossing windows; windows that are complete get matched. */
function pollRiders(now) {
  const src = riderSource();
  if (!riderRun || !src) return true;
  const info = src.ridersInfo();              // first: idle now means every frame so far is in the pull below
  riderRun.addFrames(src.ridersPull());
  if (info.queued || info.working || measuring) return false;
  const run = riderRun, todo = run.pickUpTo(now).filter((c) => c.wheel === undefined);
  if (todo.length) { // their wheels first; the next poll matches them
    measuring = measureWheels(todo.map((c) => [c, c.thumb])).finally(() => { measuring = null; });
    return false;
  }
  run.finishUpTo(now);
  return true;
}

/** How closed the wheels are in a rider's picture (js/wheels.js), null when they can't be seen. */
let wheelCtx = null, measuring = null;
async function measureWheel(thumb) {
  try {
    const img = new Image();
    img.src = thumb;
    await img.decode();
    const w = img.naturalWidth, hh = img.naturalHeight;
    wheelCtx ||= document.createElement('canvas').getContext('2d', { willReadFrequently: true });
    wheelCtx.canvas.width = w; wheelCtx.canvas.height = hh;
    wheelCtx.drawImage(img, 0, 0);
    return wheelFill(wheelCtx.getImageData(0, 0, w, hh).data, w, hh);
  } catch { return null; }
}
/** Fills in `wheel` for [crossing or sample, picture] pairs, one picture per turn of the page (a few ms each). */
async function measureWheels(pairs, stop = () => false) {
  for (const [x, thumb] of pairs) {
    if (stop()) return false;
    x.wheel = thumb ? await measureWheel(thumb) : null;
    if (thumb) await new Promise((r) => { setTimeout(r); });
  }
  return true;
}

/** Riders kept before wheels were measured: once, from the pictures saved sessions still have. Never while timing. */
async function measureKeptRiders() {
  const book = riderBook;
  if (session || !book.riders.some((r) => r.looks.some((l) => l.samples.some((s) => s.wheel === undefined)))) return;
  let list;
  try { list = (await store.listTimings()).map(syncRiders); } catch { return; }
  const done = await measureWheels(wheelsToMeasure(book, list).map((x) => [x.sample, x.thumb]), () => !!session || book !== riderBook);
  if (book !== riderBook) return;
  for (const r of book.riders) for (const l of r.looks) l.centroid = null;
  saveRiderBook();
  if (done && !tb.ridersPage.hidden) renderRidersBook();
}
setTimeout(measureKeptRiders, 3000);

function stopRiders() {
  const src = riderSource();
  if (!riderRun || !src) return;
  src.ridersStop();
  const s = lastSession;
  if (!s || s.id !== riderRun.sessionId) { riderRun = null; return; }
  riderWaiting = true;
  const started = Date.now();
  const step = () => {
    const idle = pollRiders(Infinity);
    if (!idle && Date.now() - started < 120000) { riderWaitTimer = setTimeout(step, 500); return; }
    riderRun.finishAll();
    riderWaiting = false;
    attachRiders(s);
    riderRun = null; // from here on corrections go to s.riders (js/riders.js correctSaved)
    if (!els.summary.hidden) ridersView.renderSummary(lastSession);
    if (els.riders.open && ridersView.session === s) ridersView.render();
    refreshReview(s);
  };
  step();
}

/** The last session's riders, from the run: into the session (saved) and the book (kept). */
function attachRiders(s) {
  if (!riderRun || !s) return;
  s.riders = riderRun.summary([0, ...s.laps.map((l) => l.lap)]);
  try { s.riders.stats = riderSource()?.ridersInfo() || null; } catch { /* only for checking afterwards */ }
  persistSession(s);
  saveRiderBook();
}

/** Names, merges and moved pictures from the Riders book into a saved session; kept when they changed. */
function syncRiders(s) {
  if (!s?.riders) return s;
  const named = syncSaved(s.riders, riderBook), moved = syncRides(s.riders, riderBook, s.id);
  if (moved) s.editedAt = Date.now(); // a sent session says it changed since
  if (named || moved) persistSession(s);
  return s;
}

/** A saved session whose riders changed because pictures in the riders book did. */
function saveRides(s) {
  s.editedAt = Date.now(); // a sent session says it changed since
  if (lastSession?.id === s.id) lastSession.riders = s.riders;
  persistSession(s);
}

const ridersView = new RidersView({
  sync: syncRiders,
  arm,
  savedSessions: () => store.listTimings(),
  book: () => riderBook,
  decimals: () => settings.decimals,
  changed: (s) => {
    s.editedAt = Date.now(); // a sent session says it changed since
    persistSession(s);
    saveRiderBook();
    if (s === lastSession && !els.summary.hidden) ridersView.renderSummary(lastSession, riderWaiting ? 'Looking at the riders…' : null);
  },
  saveSession: saveRides,
  closed: (s) => refreshReview(s),
});

// The rider models are downloaded by the app (not in the APK): see TrackCameraPlugin.modelsDownload.
const modelsApi = () => { try { return native && native.version() >= MODELS_MIN ? native : null; } catch { return null; } };
function modelsState() {
  const api = modelsApi();
  if (!api) return { state: 'ready' }; // an older app still carries them
  try { return JSON.parse(api.modelsInfo()); } catch { return { state: 'missing' }; }
}
let modelsTimer = 0;
function fillModelsRow() {
  const api = modelsApi();
  els.ridersModelsRow.hidden = !api;
  if (!api) return;
  const m = modelsState(), mb = (b) => Math.round((b || 0) / 1048576);
  const busy = m.state === 'downloading';
  setText(els.ridersModelsText, busy ? `Downloading… ${mb(m.done)} of ${mb(m.total) || '21'} MB`
    : m.state === 'error' ? `Download failed: ${m.error || 'no connection'}`
    : m.state === 'ready' ? 'Downloaded' : 'Not downloaded yet (21 MB, needs internet)');
  setText(els.ridersModelsBtn, m.state === 'ready' ? 'Check for update' : m.state === 'error' ? 'Try again' : 'Download');
  els.ridersModelsBtn.disabled = busy;
  clearTimeout(modelsTimer);
  if (busy) modelsTimer = setTimeout(fillModelsRow, 500);
}
els.ridersModelsBtn.addEventListener('click', () => { try { modelsApi()?.modelsDownload(); } catch { /* shown by the state */ } fillModelsRow(); });

function fillRidersSettings() {
  fillModelsRow();
  els.ridersGroup.hidden = !ridersAvailable();
  els.ridersOn.checked = settings.riders !== false;
  const n = riderBook.riders.length;
  els.ridersKnown.textContent = n ? `${n} kept from earlier sessions: ${riderBook.riders.slice(0, 6).map((r) => r.name).join(', ')}${n > 6 ? '…' : ''}` : 'None yet';
  els.ridersForget.disabled = !n;
}
els.ridersOn.addEventListener('change', () => { settings.riders = els.ridersOn.checked; save(); });
function forgetRiders() {
  riderBook = new RiderBook();
  try { localStorage.removeItem(RIDERS_KEY); } catch { /* ignored */ }
  fillRidersSettings();
}
els.ridersForget.addEventListener('click', forgetRiders);

// ---------- Telegram mini app ----------
function setupTelegram() {
  const tg = window.Telegram?.WebApp;
  if (!tg || !tg.initData) return;
  try {
    tg.ready();
    tg.expand();
    tg.disableVerticalSwipes?.();
    tg.setHeaderColor?.('#0a1622');
    tg.setBackgroundColor?.('#0a1622');
  } catch { /* older Telegram versions */ }
}
window.addEventListener('load', setupTelegram);

// ---------- back: the phone's back gesture, browser Back, Telegram's back arrow ----------
// One step back, the way the screen's own back goes: a sheet closes (or goes
// back inside itself), Settings and the pages follow their "‹" link (section ->
// TrackTime; Ride settings -> Group ride step -> Ride type -> TrackTime), the
// camera closes like ✕. Never while timing or recording: back stays and says so.
// On the main screen (TrackTime hub, the Remote page, the mode page) back leaves.
// Wiring per place in js/backNav.js; the Android app asks window.ttBack().
const BACK_LINKS = ['rvBack', 'rbBack', 'rbHubBack', 'sessBack', 'homeRemoteBack', 'homeBack', 'rideBack', 'rtBack', 'rcPairBack', 'rcBack'];
const shownEl = (el) => !!el && !el.hidden && el.closest('[hidden]') === null;
let dialogSeq = 0;
const dialogOpenedAt = new Map(); // the newest open sheet is the one on top
/** One step back (dry: only say whether there is one). */
function backStep(dry = false) {
  const open = [...document.querySelectorAll('dialog[open]')].sort((a, b) => (dialogOpenedAt.get(b) || 0) - (dialogOpenedAt.get(a) || 0));
  const dlg = open[0];
  if (dlg) {
    if (dry) return true;
    const inner = dlg.querySelector('#settingsBack, #ridersBack, [data-back]');
    if (shownEl(inner)) inner.click();
    else {
      dlg.close();
      // Settings as a page from the hub has no other way back.
      if (dlg === els.settings && !cameraOn() && !shownEl(tb.hub)) showHub();
    }
    return true;
  }
  if (shownEl(pg.ride) && (cameraOn() || pg.rideGoBtn.disabled)) {
    // Ride settings over a running camera: back is Done. While the camera starts: wait.
    if (!dry && cameraOn()) pg.ride.hidden = true;
    return true;
  }
  // The Workouts page: an open ⋯ or rename closes before the page goes back.
  if (shownEl(pg.home) && workouts.backInList(dry)) return true;
  const link = BACK_LINKS.map($).find(shownEl);
  if (link) { if (!dry) link.click(); return true; }
  if (cameraOn()) {
    if (dry) return true;
    // Like ✕, which is hidden while timing or recording: the ride is never lost to back.
    if (isActive() || recorder) showToast(recorder ? 'Recording: tap Stop first, then go back.' : 'Timing: tap Stop first, then go back.', 'info');
    else stopCamera();
    return true;
  }
  return false;
}
let backNav = null;
let backSyncQueued = false;
function syncBack() {
  if (!backNav || backSyncQueued) return;
  backSyncQueued = true;
  queueMicrotask(() => { backSyncQueued = false; backNav.sync(); });
}
function setupBack() {
  const tg = window.Telegram?.WebApp;
  const mode = native ? 'native' : tg?.initData && tg.BackButton ? 'telegram' : 'browser';
  backNav = initBack({ win: window, mode, tg, step: () => backStep(), canStep: () => backStep(true) });
  const mo = new MutationObserver((list) => {
    for (const m of list) if (m.attributeName === 'open' && m.target.open) dialogOpenedAt.set(m.target, ++dialogSeq);
    syncBack();
  });
  const watch = [...document.querySelectorAll('section.page, dialog'), els.panel, ...BACK_LINKS.map($)].filter(Boolean);
  for (const el of watch) mo.observe(el, { attributes: true, attributeFilter: ['hidden', 'open'] });
  for (const d of document.querySelectorAll('dialog[open]')) dialogOpenedAt.set(d, ++dialogSeq);
}
window.addEventListener('load', setupBack);

// ---------- offline ----------
if ('serviceWorker' in navigator && location.protocol === 'https:') {
  navigator.serviceWorker.register('sw.js').catch(() => {});
}

// ---------- record + log ----------
els.recordSound.addEventListener('change', () => { settings.recordSound = els.recordSound.checked; save(); });
els.restBetweenLaps.addEventListener('change', () => { settings.restBetweenLaps = els.restBetweenLaps.checked; save(); });
els.sayGap.addEventListener('change', () => { settings.sayGap = els.sayGap.checked; save(); });
els.fps60.addEventListener('change', async () => {
  settings.fps60 = els.fps60.checked; save();
  if (stream && !isActive()) await setCameraFps(wantedFps());
  $('camInfo').textContent = `${describeCamera()} Now: ${ratesText()}`;
});
els.fpsMax.addEventListener('change', async () => {
  settings.fpsMax = els.fpsMax.checked; save();
  if (isActive()) return; // takes effect at the next Stop
  if (ncam) { await restartNativeCamera(); return; }
  if (stream) await setCameraFps(wantedFps());
  $('camInfo').textContent = `${describeCamera()} Now: ${ratesText()}`;
});
els.slowmo.addEventListener('change', async () => {
  settings.slowmo = els.slowmo.checked; save();
  renderStartLabel(); // no video in slow-motion: Start says so
  if (!pg.ride.hidden) fillRide();
  if (ncam && !isActive()) await restartNativeCamera();
  else fillCamera();
});
// The app picks its rate and mode when the camera starts: start it again.
async function restartNativeCamera() {
  ncam.stop();
  await new Promise((r) => setTimeout(r, 400));
  await startNativeWithFallback(ncam);
  if (detector) { try { prepareDetector({ keepClock: true }); setState('learning'); } catch { /* ignored */ } }
  drawOverlay();
  fillCamera();
}
/** Slow-motion that fails to start falls back to the normal camera (the note says why). */
async function startNativeWithFallback(cam) {
  try {
    return await cam.start(nativeStart());
  } catch (err) {
    if (!settings.slowmo || err?.name === 'NotAllowedError') throw err;
    cam.stop();
    await new Promise((r) => setTimeout(r, 400));
    return cam.start({ fps: nativeFps() });
  }
}
$('quickLap').addEventListener('change', (e) => { settings.quickLap = e.target.checked; save(); updateQuick(); });
els.countSingles.addEventListener('change', () => {
  settings.countSingles = els.countSingles.checked;
  save();
  if (detector) detector.t = detectorTuning();
  updateQuick();
});

els.recBtn.addEventListener('click', async () => {
  if (ncam) { startNativeRecording(); return; }
  if (!stream || !els.video.videoWidth || recorder) return;
  if (!('MediaRecorder' in window)) {
    els.lapInfo.textContent = 'This browser cannot record video. Update the phone, or use Start timing.';
    return;
  }
  announcer.unlock(); // keep this inside the tap
  els.recBtn.disabled = true;
  try {
    const tracks = [...stream.getVideoTracks()];
    if (settings.recordSound) {
      try {
        const mic = await navigator.mediaDevices.getUserMedia({
          audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: true },
        });
        micTrack = mic.getAudioTracks()[0] || null;
        if (micTrack) tracks.push(micTrack);
      } catch { micTrack = null; }
    }
    await setCameraFps(30); // recordings stay at 30 fps (half the size)
    const vt = stream.getVideoTracks()[0];
    recorder = new SessionRecorder(new MediaStream(tracks), {
      settings: { ignoreSec: settings.ignoreSec, decimals: settings.decimals, voice: settings.voice, recordSound: !!micTrack, restBetweenLaps: settings.restBetweenLaps !== false },
      line: settings.line,
      tuning: detectorTuning(),
      camera: safe(() => vt.getSettings()),
      cameraLabel: vt.label,
      video: { width: els.video.videoWidth, height: els.video.videoHeight },
      screen: { w: innerWidth, h: innerHeight, dpr: devicePixelRatio },
      userAgent: navigator.userAgent,
      timeNote: 'ms = milliseconds since the first video part started (approximate to ~0.1 s). '
        + 'part_time_s = seconds into that video part. frameT = detector clock; lap times are differences of frameT.',
    }, partMinutesOverride());
    recorder.onchange = showRecInfo;
    await recorder.start();
    if (!recorder.recording) throw new Error(recorder.rec.problems.map((p) => p.msg).join('; ') || 'recorder did not start');
    snapshotSetup().then((b) => b && recorder?.setSetupImage(b));
    if (!startTiming()) { await stopRecording({ show: false }); return; }
    showRecInfo();
  } catch (e) {
    els.lapInfo.textContent = `Recording did not start (${e?.message || e}). You can still use Start timing.`;
    if (recorder) { try { await recorder.stop(); } catch { /* ignored */ } }
    recorder = null;
    stopMic();
    setCameraFps(wantedFps());
  } finally {
    els.recBtn.disabled = false;
  }
});

// Record + time in the Android app: the app films 720p at the timing rate
// (60 fps) into Movies/TrackTime; the log is kept here as in the browser.
async function startNativeRecording() {
  if (recorder || !ncam || !vidW()) return;
  announcer.unlock(); // keep this inside the tap
  els.recBtn.disabled = true;
  els.lapInfo.textContent = 'Starting the video…';
  try {
    const i = ncam.info();
    recorder = new NativeSessionRecorder(native, {
      settings: { ignoreSec: settings.ignoreSec, decimals: settings.decimals, voice: settings.voice, recordSound: false, restBetweenLaps: settings.restBetweenLaps !== false },
      line: settings.line,
      tuning: detectorTuning(),
      camera: { app: true, fps: i.fpsTarget, ranges: i.fpsRanges, exposureNs: i.exposureNs, iso: i.iso, mode: i.mode },
      video: { width: vidW(), height: vidH() },
      screen: { w: innerWidth, h: innerHeight, dpr: devicePixelRatio },
      userAgent: navigator.userAgent,
      timeNote: 'Filmed by the Android app. ms = milliseconds since Record + time was tapped; each part\'s startMs comes from the app '
        + '(about ±0.05 s). part_time_s = seconds into that video part. frameT = camera sensor clock (ms); lap times are differences of frameT.',
    }, partMinutesOverride());
    recorder.onchange = showRecInfo;
    await recorder.start(); // restarts the camera for a moment with the video added
    if (!recorder.recording) throw new Error(recorder.rec.problems.map((p) => p.msg).join('; ') || 'video did not start');
    ncam.snapshot().then((b) => b && snapshotSetup(b)).then((b) => b && recorder?.setSetupImage(b));
    if (!startTiming()) { await stopRecording({ show: false }); return; }
    showRecInfo();
  } catch (e) {
    els.lapInfo.textContent = `Recording did not start (${e?.message || e}). You can still use Start timing.`;
    if (recorder) { try { await recorder.stop(); } catch { /* ignored */ } }
    recorder = null;
    els.recInfo.hidden = true;
  } finally {
    els.recBtn.disabled = false;
  }
}

// ?part=0.5 makes video parts 30 s long, for testing the switch between parts.
function partMinutesOverride() {
  const v = Number(new URLSearchParams(location.search).get('part'));
  return v > 0 ? { partMinutes: v } : {};
}

function safe(fn) { try { return fn(); } catch { return null; } }
function stopMic() { try { micTrack?.stop(); } catch { /* ignored */ } micTrack = null; }

els.markBtn.addEventListener('click', () => {
  if (!recorder) return;
  recorder.log('mark', { detail: `mark ${recorder.rec.log.events.filter((e) => e.type === 'mark').length + 1}` });
  try { navigator.vibrate?.(40); } catch { /* ignored */ }
  els.markBtn.classList.add('flash');
  setTimeout(() => els.markBtn.classList.remove('flash'), 120);
  showRecInfo();
});

function showRecInfo() {
  if (!recorder) { els.recInfo.hidden = true; return; }
  const s = Math.floor(recorder.now() / 1000);
  const marks = recorder.rec.log.events.filter((e) => e.type === 'mark').length;
  const mm = String(Math.floor(s / 60)).padStart(2, '0'), ss = String(s % 60).padStart(2, '0');
  const warn = recorder.rec.problems.length ? ' · !' : '';
  els.recInfo.textContent = `● REC ${mm}:${ss} · ${formatBytes(recorder.bytes)}${marks ? ` · ${marks} marks` : ''}${warn}`;
  els.recInfo.hidden = false;
}

async function stopRecording({ show = true } = {}) {
  const r = recorder;
  recorder = null;
  els.recInfo.hidden = true;
  els.markBtn.hidden = true;
  if (!r) return;
  r.log('laps', { detail: counter.laps.map((l) => (l.ms / 1000).toFixed(2)).join(' ') });
  const rec = await r.stop();
  stopMic();
  if (show) openRecordings(rec.id, r.memChunks);
  if (!ncam) setCameraFps(wantedFps());
}

/** Setup photo with the line drawn in: from the video, or from a JPEG the app took. */
async function snapshotSetup(jpeg = null) {
  try {
    const v = jpeg ? await createImageBitmap(jpeg) : els.video;
    const vw = jpeg ? v.width : v.videoWidth, vh = jpeg ? v.height : v.videoHeight;
    const s = Math.min(1, 1280 / Math.max(vw, vh));
    const c = document.createElement('canvas');
    c.width = Math.round(vw * s); c.height = Math.round(vh * s);
    const g = c.getContext('2d');
    g.drawImage(v, 0, 0, c.width, c.height);
    const a = { x: settings.line.top.x * c.width, y: settings.line.top.y * c.height };
    const b = { x: settings.line.inner.x * c.width, y: settings.line.inner.y * c.height };
    g.lineWidth = 2; g.strokeStyle = 'rgba(62,155,255,0.9)';
    g.beginPath(); g.moveTo(a.x, a.y); g.lineTo(b.x, b.y); g.stroke();
    for (const p of [a, b]) { g.beginPath(); g.arc(p.x, p.y, 8, 0, Math.PI * 2); g.stroke(); }
    return await new Promise((res) => c.toBlob(res, 'image/jpeg', 0.85));
  } catch { return null; }
}

initLists({
  arm,
  recordingId: () => recorder?.id,
  lastSession: () => lastSession,
  openSessions: () => showTab('sessions'),
});
initSessions({
  arm,
  recordingId: () => recorder?.id,
  sessionId: () => session?.id,
  lastSession: () => lastSession,
  forgetLastSession: (id) => {
    if (lastSession?.id === id) { lastSession = null; els.sendBtn.hidden = true; els.sendNote.hidden = true; }
  },
  decimals: () => settings.decimals,
  ridersWaiting: (s) => riderWaiting && s === lastSession,
  livePictures: (s) => (s === lastSession && !session && finishes.size ? finishes : null),
  openFinish: openSavedFinish,
  openRiders: (s, key, rider) => ridersView.open(s, key, rider),
  book: () => riderBook,
  syncRiders,
  riderBook: () => bookToJSON(riderBook),
  showPage: (name) => showTab(name === 'review' ? 'review' : 'sessions', { quiet: true }),
});
initRidersBook({
  arm,
  book: () => riderBook,
  saved: () => { saveRiderBook(); fillRidersSettings(); },
  forgetAll: forgetRiders,
  available: ridersAvailable,
  on: () => settings.riders !== false,
  setOn: (v) => { settings.riders = !!v; save(); },
  saveSession: saveRides,
  openSession: (id, rider) => openSessionReview(id, {
    label: riderBook.byId(rider)?.name || 'Riders',
    back: () => { showTab('riders'); if (riderBook.byId(rider)) openRiderPage(rider); },
  }),
});


const bootCode = codeFromHash(location.hash);
const bootPlan = !!planFromHash(location.hash);
if (bootCode) try { history.replaceState(null, '', location.pathname + location.search); } catch { /* ignored */ }
readPlanLink();
setupNative();
if (bootCode) enterRemote(bootCode);
else if (bootPlan) enterTrack(); // a Pacemaker plan link: this phone times
// No mode page: the last mode used (Record the first time); the top-right switch changes it.
else if (lastMode() === 'remote') enterRemote();
else enterTrack();
renderPlan();
renderLaps();
