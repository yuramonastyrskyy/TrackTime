// Speaks lap times. Two ways:
//  - "phone": the phone's own text-to-speech (speechSynthesis). Natural voice,
//    but missing in some in-app browsers (for example Telegram on Android).
//  - "clips": short recorded words from audio/<lang>/ played back to back with
//    Web Audio. Works everywhere once the user has tapped a button.
//  - "coach": the coach's voice (audio/coach/). She calls a lap as units +
//    tenths, dropping the tens: 23.7 -> "три-сім". Every call 00..99 is a
//    whole clip in an AI clone of her voice (scripts/coach-voice/, with her
//    consent); if one is missing, two digit clips cut from her recording are
//    joined (aN = said first, bN = said second), then the English clips.
//    The gap to target is said the same way ("плюс" + "ноль-три").
// "auto" uses the phone voice when it has one, otherwise the clips.

import { plural } from './i18n/core.js';

export class Announcer {
  constructor({ mode = 'auto', lang = 'en-US', clipsBase = 'audio/en/', coachBase = 'audio/coach/' } = {}) {
    this.mode = mode;
    this.lang = lang;
    this.clipsBase = clipsBase;
    this.coachBase = coachBase;
    this.ctx = null;
    this.buffers = new Map();
    this.loading = null;
  }

  /** Must be called from a tap/click so phones allow sound. */
  async unlock() {
    if (!this.ctx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC) this.ctx = new AC();
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      try { await this.ctx.resume(); } catch { /* ignored */ }
    }
    if (this.ctx) {
      // A tiny silent buffer finishes unlocking audio on iOS.
      const b = this.ctx.createBuffer(1, 1, 22050);
      const src = this.ctx.createBufferSource();
      src.buffer = b; src.connect(this.ctx.destination); src.start();
    }
    if (this.hasPhoneVoice()) {
      try {
        const u = new SpeechSynthesisUtterance(' ');
        u.volume = 0;
        speechSynthesis.speak(u);
      } catch { /* ignored */ }
    }
    this.loading ??= this.loadClips();
    return this.loading;
  }

  hasPhoneVoice() {
    return typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance === 'function';
  }

  usingPhoneVoice() {
    if (this.mode === 'phone') return this.hasPhoneVoice();
    if (this.mode === 'clips' || this.mode === 'coach') return false;
    if (!this.hasPhoneVoice()) return false;
    const voices = speechSynthesis.getVoices();
    // Some in-app browsers expose the API but have no voices at all.
    return voices.length === 0 ? true : voices.some((v) => v.lang && v.lang.toLowerCase().startsWith(this.lang.slice(0, 2).toLowerCase()));
  }

  async loadClips() {
    if (!this.ctx) return;
    const names = [...Array(100).keys()].map(String).concat(['point', 'minute', 'start', 'plus', 'minus', 'nextblock']);
    const files = names.map((n) => [n, `${this.clipsBase}${n}.m4a`]);
    for (const n of COACH_CLIPS) files.push([`coach/${n}`, `${this.coachBase}${n}.m4a`]);
    await Promise.all(files.map(async ([key, url]) => {
      try {
        const res = await fetch(url);
        if (!res.ok) return;
        const data = await res.arrayBuffer();
        const buf = await new Promise((ok, fail) => this.ctx.decodeAudioData(data, ok, fail));
        this.buffers.set(key, buf);
      } catch { /* a missing clip is skipped */ }
    }));
  }

  sayStart() {
    if (this.mode === 'coach') { this.playClips([this.coachWord('start')]); return; }
    this.speak(this.lang.startsWith('uk') ? 'старт' : 'start', ['start']);
  }

  /**
   * text is what is shown, e.g. "17.4" or "1:05.2".
   * Optional extras: gap (seconds to target, said as "plus 0.3" / "minus 0.2"
   * after a short pause) and nextBlock (adds "next block"). after: wait for
   * what is being said instead of cutting it off (the second team's lap).
   */
  sayLap(text, { gap = null, decimals = 1, nextBlock = false, after = false } = {}) {
    const opts = { gap, decimals, nextBlock };
    if (this.mode === 'coach') { this.playClips(this.coachKeys(text).concat(this.coachExtras(opts)), after); return; }
    this.speak(spokenText(text, opts, this.lang), wordsFor(text).concat(extraWords(opts)), after);
  }

  /** Buffer keys for the coach's call, falling back to English digits she hasn't recorded. */
  coachKeys(text) {
    const [first, second] = coachDigitsFor(text);
    if (this.buffers.has(`coach/${first}${second}`)) return [`coach/${first}${second}`];
    const pick = (pos, d) => [`coach/${pos}${d}`, `coach/${pos === 'a' ? 'b' : 'a'}${d}`, String(d)]
      .find((k) => this.buffers.has(k)) ?? String(d);
    return [pick('a', first), pick('b', second)];
  }

  /** The coach's word clip (start, plus, minus, nextblock), or the English one if she has none. */
  coachWord(word) {
    return this.buffers.has(`coach/${word}`) ? `coach/${word}` : word;
  }

  /**
   * Extras in the coach's voice: the gap is said like a lap call,
   * 0.3 slow -> "плюс" + "ноль-три"; then "наступний блок".
   */
  coachExtras({ gap = null, decimals = 1, nextBlock = false } = {}) {
    const out = [];
    if (gap !== null && Number.isFinite(gap)) {
      const abs = Math.abs(gap).toFixed(decimals);
      out.push(PAUSE, this.coachWord(gap < 0 && Number(abs) !== 0 ? 'minus' : 'plus'), ...this.coachKeys(abs));
    }
    if (nextBlock) out.push(PAUSE, this.coachWord('nextblock'));
    return out;
  }

  /**
   * Mute (main page, workout strip): nothing is said until unmuted. volume:
   * 0..1 on top of the phone's own volume. onSpeaking(on): the voice started
   * or stopped (the speaker picture's wave).
   */
  set muted(on) { this._muted = !!on; if (on) this.stopParts(); }
  get muted() { return !!this._muted; }
  set volume(v) { this._volume = Math.max(0, Math.min(1, Number(v))); if (this.out) this.out.gain.value = VOICE_BOOST * this._volume; }
  get volume() { return this._volume ?? 1; }
  speaking(secs) {
    clearTimeout(this.speakTimer);
    this.onSpeaking?.(true);
    this.speakTimer = setTimeout(() => this.onSpeaking?.(false), Math.max(300, secs * 1000));
  }

  speak(text, words, after = false) {
    if (this.muted) return;
    if (this.usingPhoneVoice()) {
      try {
        if (!after) speechSynthesis.cancel(); // otherwise it queues by itself
        const u = new SpeechSynthesisUtterance(text);
        u.lang = this.lang;
        u.rate = 1.1;
        u.volume = this.volume;
        u.onstart = () => this.speaking(10);
        u.onend = () => this.speaking(0);
        speechSynthesis.speak(u);
        return;
      } catch { /* fall back to clips */ }
    }
    this.playClips(words, after);
  }

  /** Plays clips back to back (after: once the ones playing end); returns how many seconds until they end. */
  playClips(words, after = false) {
    if (!this.ctx || this.muted) return 0;
    let t = this.ctx.currentTime + 0.03;
    if (after && this.current?.length) t = Math.max(t, (this.clipsEnd ?? 0) + 0.15);
    else {
      if (this.current) this.current.forEach((s) => { try { s.stop(); } catch { /* ignored */ } });
      this.current = [];
    }
    for (const w of words) {
      if (w === PAUSE) { t += 0.25; continue; }
      const buf = this.buffers.get(w);
      if (!buf) continue;
      const src = this.ctx.createBufferSource();
      src.buffer = buf;
      src.connect(this.output());
      src.start(t);
      this.current.push(src);
      t += buf.duration + 0.02;
    }
    this.clipsEnd = t;
    const secs = t - this.ctx.currentTime;
    if (this.current.length) this.speaking(secs);
    return secs;
  }

  /**
   * Where clips play into: a boost (VOICE_BOOST) into a compressor that holds
   * the peaks down, so the voice is louder than the files alone allow (they
   * are already near full scale) without clipping. Built once per context.
   */
  output() {
    if (this.out?.context === this.ctx) return this.out;
    this.out = voiceChain(this.ctx, VOICE_BOOST * this.volume);
    return this.out;
  }

  /**
   * Loads more coach clips by name (audio/coach/<name>.m4a) for the workout
   * voice (they are in the offline cache, COACH in sw.js). A missing one is
   * skipped and its words go to the phone's voice instead.
   */
  async loadCoachWords(names) {
    await this.loading;
    if (!this.ctx) return;
    await Promise.all(names.filter((n) => !this.buffers.has(`coach/${n}`)).map(async (n) => {
      try {
        const res = await fetch(`${this.coachBase}${n}.m4a`);
        if (!res.ok) return;
        const data = await res.arrayBuffer();
        const buf = await new Promise((ok, fail) => this.ctx.decodeAudioData(data, ok, fail));
        this.buffers.set(`coach/${n}`, buf);
      } catch { /* missing: the phone's voice says it */ }
    }));
  }

  /** True when the phone has a Ukrainian voice (or does not list its voices). */
  hasUkrainianVoice() {
    if (!this.hasPhoneVoice()) return false;
    const voices = speechSynthesis.getVoices();
    return voices.length === 0 || voices.some((v) => v.lang && v.lang.toLowerCase().startsWith('uk'));
  }

  /**
   * Says a workout phrase, parts { key, text } (js/workoutVoice.js), and
   * resolves when it has finished. In the coach's clips when all of them are
   * there; otherwise the whole phrase in the phone's Ukrainian voice; with
   * neither, the clips there are. Resolves at once when nothing can be said,
   * and after 10 s at most, so a stuck sound never holds up the next one.
   */
  playParts(parts) {
    this.stopParts();
    return new Promise((resolve) => {
      let timer = null;
      const done = () => {
        if (this.partsDone !== done) return;
        this.partsDone = null;
        clearTimeout(timer);
        resolve();
      };
      this.partsDone = done;
      timer = setTimeout(done, 10000);
      try {
        const allClips = parts.every((p) => p.key && this.buffers.has(p.key));
        if (this.muted) { done(); return; }
        if (!allClips && this.hasUkrainianVoice()) {
          const u = new SpeechSynthesisUtterance(parts.map((p) => p.text).join(' '));
          u.lang = 'uk-UA';
          u.rate = 1.1;
          u.volume = this.volume;
          u.onstart = () => this.speaking(10);
          u.onend = () => { this.speaking(0); done(); };
          u.onerror = done;
          speechSynthesis.cancel();
          speechSynthesis.speak(u);
          return;
        }
        const secs = this.playClips(parts.filter((p) => p.key && this.buffers.has(p.key)).map((p) => p.key));
        if (!secs) { done(); return; }
        clearTimeout(timer);
        timer = setTimeout(done, secs * 1000 + 50);
      } catch { done(); }
    });
  }

  /** Cuts off a workout phrase being said. */
  stopParts() {
    if (this.current) this.current.forEach((s) => { try { s.stop(); } catch { /* ignored */ } });
    this.current = [];
    if (this.hasPhoneVoice()) { try { speechSynthesis.cancel(); } catch { /* ignored */ } }
    this.partsDone?.();
  }
}

export const PAUSE = '_';

/** How much louder clips play than their files: 2.5x is about +8 dB. */
export const VOICE_BOOST = 2.5;

/** Gain then a fast, hard compressor (close to a limiter); returns the input node. */
export function voiceChain(ctx, boost = VOICE_BOOST) {
  const gain = ctx.createGain();
  gain.gain.value = boost;
  const comp = ctx.createDynamicsCompressor();
  comp.threshold.value = -12;
  comp.knee.value = 6;
  comp.ratio.value = 12;
  comp.attack.value = 0.002;
  comp.release.value = 0.15;
  gain.connect(comp);
  comp.connect(ctx.destination);
  return gain;
}

/** Clip words said after the lap time: [PAUSE, "plus", "0", "point", "3", PAUSE, "nextblock"]. */
export function extraWords({ gap = null, decimals = 1, nextBlock = false } = {}) {
  const out = [];
  if (gap !== null && Number.isFinite(gap)) {
    const abs = Math.abs(gap).toFixed(decimals);
    const sign = gap < 0 && Number(abs) !== 0 ? 'minus' : 'plus';
    out.push(PAUSE, sign, ...wordsFor(abs));
  }
  if (nextBlock) out.push(PAUSE, 'nextblock');
  return out;
}

/**
 * What the phone voice says for the same extras: "24.3. plus 0.3. next block";
 * in Ukrainian (lang 'uk-UA') "24 і 3. плюс 0 і 3. наступний блок".
 */
export function spokenText(text, { gap = null, decimals = 1, nextBlock = false } = {}, lang = 'en-US') {
  const uk = lang.toLowerCase().startsWith('uk');
  const time = uk ? ukTime : (x) => x;
  let out = time(text);
  if (gap !== null && Number.isFinite(gap)) {
    const abs = Math.abs(gap).toFixed(decimals);
    const minus = gap < 0 && Number(abs) !== 0;
    out += `. ${uk ? (minus ? 'мінус' : 'плюс') : (minus ? 'minus' : 'plus')} ${time(abs)}`;
  }
  if (nextBlock) out += uk ? '. наступний блок' : '. next block';
  return out;
}

/** A lap time as a Ukrainian rider says it: "23.7" -> "23 і 7"; "1:05.2" -> "1 хвилина 5 і 2". */
function ukTime(text) {
  let rest = text, out = '';
  const colon = rest.indexOf(':');
  if (colon >= 0) {
    const m = Number(rest.slice(0, colon));
    out = `${m} ${plural(m, 'хвилина', 'хвилини', 'хвилин')} `;
    rest = rest.slice(colon + 1);
  }
  const [whole, frac] = rest.split('.');
  return `${out}${Number(whole)}${frac ? ` і ${frac}` : ''}`;
}

// Coach clips (audio/coach/): whole calls 00..99 and the words, generated in
// her cloned voice (scripts/coach-voice/), plus the older digit clips cut from
// her recording, a0..a9 (said first) and b0..b9 (said second), as a fallback.
// "шість" was never recorded on its own, so there is no a6/b6.
export const COACH_WORDS = ['start', 'plus', 'minus', 'nextblock'];
export const COACH_CLIPS = [...Array(100).keys()].map((n) => String(n).padStart(2, '0'))
  .concat(COACH_WORDS)
  .concat([0, 1, 2, 3, 4, 5, 7, 8, 9].flatMap((d) => [`a${d}`, `b${d}`]));

/** The coach's call: units digit and tenths digit. "23.7" -> [3,7]; "1:05.2" -> [5,2]; "18" -> [8,0]. */
export function coachDigitsFor(text) {
  let rest = text;
  const colon = rest.indexOf(':');
  if (colon >= 0) rest = rest.slice(colon + 1);
  const [whole, frac = ''] = rest.split('.');
  return [Number(whole) % 10, Number(frac[0] ?? 0)];
}

/** "17.4" -> ["17","point","4"]; "1:05.2" -> ["1","minute","5","point","2"]. */
export function wordsFor(text) {
  const out = [];
  let rest = text;
  const colon = rest.indexOf(':');
  if (colon >= 0) {
    out.push(String(Number(rest.slice(0, colon))), 'minute');
    rest = rest.slice(colon + 1);
  }
  const [whole, frac] = rest.split('.');
  out.push(String(Number(whole) % 100));
  if (frac) {
    out.push('point');
    for (const d of frac) out.push(d);
  }
  return out;
}
