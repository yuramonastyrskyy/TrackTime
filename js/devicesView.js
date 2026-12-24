// Main page: the time board and speaker strips (spec: "Main page: time board
// and speaker" doc). The board strip mirrors the board (js/boardPreview.js),
// connects it, sets brightness, tests it and offers firmware updates; the
// speaker strip says where the voice goes, sets the volume, tests the voice,
// mutes it and, in the Android app, opens Bluetooth settings to pair a speaker
// (window.TrackTimeAudio, TrackAudioPlugin.java).
//
// ctx: { board, announcer, settings, save, boardSupported(), applePhone, fw: { offer(), latest(), job(), start() },
//        openGroup(sub), setMuted(on), testVoice(), connectBoard(), setBrightness(v), showToast(text, kind), cameraOn() }

import { timeFrame, waitFrame, updateFrame, isWaiting, blankFrame, BOARD_W, BOARD_H } from './boardPreview.js';

const $ = (id) => document.getElementById(id);
const setText = (el, t) => { if (el && el.textContent !== t) el.textContent = t; };

/** The app's audio bridge (TrackAudioPlugin), if this page runs inside the app. */
export const nativeAudio = (w = globalThis) => {
  const n = w?.TrackTimeAudio;
  try { return n && typeof n.version === 'function' && n.version() >= 1 ? n : null; } catch { return null; }
};

export function initDevices(ctx) {
  const { board, announcer, settings } = ctx;
  const el = Object.fromEntries(['hub', 'devBoard', 'devBoardPanel', 'devBoardOver', 'devBoardStatus', 'devBoardStatusText', 'devBoardUpd',
    'devBoardProg', 'devBoardNote', 'devBoardBrightRow', 'devBoardBright', 'devBoardTest', 'devBoardConnect',
    'devSpk', 'devSpkMute', 'devSpkMuteIcon', 'devSpkStatus', 'devSpkStatusText', 'devSpkNote', 'devSpkVol', 'devSpkTest', 'devSpkPair'].map((id) => [id, $(id)]));
  if (!el.devBoard) return { render() {} };
  const audio = nativeAudio();
  let out = null;          // the app's audio output {type, name, volume}
  let lostSpeaker = false; // a Bluetooth speaker went away
  let step = 0;

  // ---------- board ----------
  const g = el.devBoardPanel.getContext('2d');
  function paint(frame, { dim = false } = {}) {
    const cw = el.devBoardPanel.width / BOARD_W, ch = el.devBoardPanel.height / BOARD_H;
    g.fillStyle = '#000';
    g.fillRect(0, 0, el.devBoardPanel.width, el.devBoardPanel.height);
    for (let y = 0; y < BOARD_H; y++) {
      for (let x = 0; x < BOARD_W; x++) {
        const c = frame[y * BOARD_W + x];
        g.fillStyle = c || '#151a1f';
        g.globalAlpha = c && dim ? 0.5 : 1;
        g.beginPath();
        g.arc((x + 0.5) * cw, (y + 0.5) * ch, (c ? 0.42 : 0.32) * cw, 0, Math.PI * 2);
        g.fill();
      }
    }
    g.globalAlpha = 1;
  }
  let lastPaint = '';
  function boardFrame() {
    const s = board.state;
    const job = ctx.fw.job();
    if (job) return ['upd' + Math.round(job.p * 100), () => updateFrame(job.p * 100)];
    if (s === 'on') {
      const msg = board.showing ?? board.last;
      if (!board.testing && isWaiting(msg, board.shownAt, board.napSec, Date.now())) return ['wait' + (step % 3), () => waitFrame(step)];
      return ['t' + msg, () => timeFrame(msg)];
    }
    if (s === 'lost') return ['lost' + board.last, () => timeFrame(board.last, { connected: false })];
    return ['blank', blankFrame];
  }
  function renderBoard() {
    const s = board.state;
    const job = ctx.fw.job();
    const supported = ctx.boardSupported();
    const on = s === 'on';
    const [key, make] = boardFrame();
    if (key + s !== lastPaint) { lastPaint = key + s; paint(make(), { dim: s === 'lost' }); }
    el.devBoard.classList.toggle('on', on);
    el.devBoard.classList.toggle('dim', s === 'lost');
    el.devBoardOver.hidden = on || s === 'lost' || !!job;
    setText(el.devBoardOver, !supported ? 'No Bluetooth' : s === 'connecting' ? 'Connecting…' : 'Not connected');
    const st = el.devBoardStatus;
    st.className = `dev-st${on && !job ? ' on' : ''}${job || s === 'connecting' || s === 'lost' ? ' busy' : ''}`;
    setText(el.devBoardStatusText, !supported ? 'Not here'
      : job ? `Updating ${Math.round(job.p * 100)}%`
        : on ? 'Connected' : s === 'connecting' ? 'Connecting…' : s === 'lost' ? 'Lost, reconnecting…' : 'Off');
    const setUp = !supported && ctx.applePhone; // Settings says how to get Bluetooth on an iPhone
    const note = setUp ? 'iPhone needs a free Bluetooth browser for this.'
      : !supported ? 'Needs the TrackTime app or Chrome on Android.'
      : job ? 'Keep the phone close. About a minute.'
        : s === 'lost' ? 'It reconnects by itself.'
          : s === 'off' ? 'Shows each lap at the finish line.' : '';
    el.devBoardNote.hidden = !note;
    setText(el.devBoardNote, note);
    el.devBoardProg.hidden = !job;
    if (job) el.devBoardProg.firstElementChild.style.width = `${Math.round(job.p * 100)}%`;
    const latest = ctx.fw.latest();
    el.devBoardUpd.hidden = !(on && !job && ctx.fw.offer() === 'update' && latest);
    if (latest) setText(el.devBoardUpd, `Update to version ${latest}`);
    el.devBoardBrightRow.hidden = !on || !!job;
    if (document.activeElement !== el.devBoardBright) el.devBoardBright.value = String(settings.boardBrightness ?? 60);
    el.devBoardTest.hidden = !on || !!job;
    el.devBoardTest.disabled = board.testing;
    setText(el.devBoardConnect, setUp ? 'How to connect' : 'Connect');
    el.devBoardConnect.hidden = (!supported && !setUp) || on || s === 'lost' || !!job;
    el.devBoardConnect.disabled = s === 'connecting';
  }

  // ---------- speaker ----------
  function readOut() {
    if (!audio) return;
    try {
      const o = JSON.parse(audio.output());
      if (out?.type === 'bt' && o.type !== 'bt') lostSpeaker = true;
      if (o.type === 'bt') lostSpeaker = false;
      out = o;
    } catch { /* keep the last */ }
  }
  function renderSpk() {
    const muted = announcer.muted;
    el.devSpk.classList.toggle('muted', muted);
    el.devSpkMuteIcon.setAttribute('href', muted ? '#i-mute' : '#i-speaker');
    el.devSpkMute.setAttribute('aria-label', muted ? 'Unmute' : 'Mute');
    const bt = out?.type === 'bt';
    const where = !audio ? 'Phone audio'
      : bt ? (out.name || 'Bluetooth speaker')
        : out?.type === 'wired' ? 'Headphones' : out?.type === 'usb' ? 'USB audio' : 'Phone speaker';
    const warn = !!audio && lostSpeaker && !bt;
    el.devSpk.classList.toggle('on', bt && !muted);
    el.devSpkStatus.className = `dev-st${muted ? '' : warn ? ' warn' : bt ? ' on' : ''}`;
    setText(el.devSpkStatusText, muted ? 'Muted' : warn ? 'Speaker lost, using the phone' : where);
    const note = muted ? 'Tap the speaker button to unmute.' : '';
    el.devSpkNote.hidden = !note;
    setText(el.devSpkNote, note);
    const vol = audio ? Math.round((out?.volume ?? 1) * 100) : Math.round((settings.voiceVolume ?? 1) * 100);
    if (document.activeElement !== el.devSpkVol) el.devSpkVol.value = String(vol);
    el.devSpkVol.closest('label').hidden = muted;
    el.devSpkTest.hidden = muted;
    el.devSpkPair.hidden = !audio || bt || muted;
  }

  function render() { renderBoard(); renderSpk(); }

  // ---------- wiring ----------
  el.hub.addEventListener('click', (e) => {
    const b = e.target.closest('[data-dev-open]');
    if (b) ctx.openGroup(b.dataset.devOpen);
  });
  el.devBoardConnect.addEventListener('click', () => (!ctx.boardSupported() && ctx.applePhone ? ctx.openGroup('board') : ctx.connectBoard()));
  el.devBoardTest.addEventListener('click', () => { board.test(); renderBoard(); setTimeout(renderBoard, 3100); });
  el.devBoardBright.addEventListener('input', () => ctx.setBrightness(Number(el.devBoardBright.value), false));
  el.devBoardBright.addEventListener('change', () => ctx.setBrightness(Number(el.devBoardBright.value), true));
  el.devBoardUpd.addEventListener('click', () => ctx.fw.start());
  el.devSpkMute.addEventListener('click', () => { ctx.setMuted(!announcer.muted); renderSpk(); });
  el.devSpkTest.addEventListener('click', () => ctx.testVoice());
  el.devSpkPair.addEventListener('click', () => audio?.bluetoothSettings());
  el.devSpkVol.addEventListener('input', () => {
    const v = Number(el.devSpkVol.value) / 100;
    if (audio) { audio.setVolume(v); if (out) out.volume = v; } else { announcer.volume = v; }
  });
  el.devSpkVol.addEventListener('change', () => {
    if (audio) return;
    settings.voiceVolume = Number(el.devSpkVol.value) / 100;
    ctx.save();
  });
  announcer.onSpeaking = (on) => el.devSpk.classList.toggle('speaking', on && !announcer.muted);
  board.onShow = () => { if (!el.hub.hidden) renderBoard(); };
  // The app tells us when an output comes or goes: a speaker that drops during a ride gets a warning.
  globalThis.__ttAudio = (o) => {
    const was = out?.type;
    if (audio) readOut(); else if (o) out = o;
    if (was === 'bt' && out?.type !== 'bt') {
      lostSpeaker = true;
      if (ctx.cameraOn()) ctx.showToast('Speaker lost: the voice now comes from the phone.', 'warn');
    }
    if (!el.hub.hidden) renderSpk();
  };
  if (!audio) announcer.volume = settings.voiceVolume ?? 1;
  readOut();
  // While the main page shows: the waiting dots step, the volume follows the phone's buttons.
  setInterval(() => {
    if (el.hub.hidden) return;
    step++;
    if (step % 5 === 0) readOut();
    render();
  }, 400);
  render();
  return { render };
}
