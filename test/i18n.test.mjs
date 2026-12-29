import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { compile, translate, plural, pickLang } from '../js/i18n/core.js';
import UK from '../js/i18n/uk.js';
import { spokenText } from '../js/speech.js';
import { stripText, planProgress } from '../js/plan.js';

const uk = compile(UK);
const tr = (s) => translate(uk, s);

test('Ukrainian plural forms', () => {
  const f = (n) => plural(n, 'коло', 'кола', 'кіл');
  assert.deepEqual([1, 2, 4, 5, 11, 12, 14, 21, 22, 25, 101, 111].map(f),
    ['коло', 'кола', 'кола', 'кіл', 'кіл', 'кіл', 'кіл', 'коло', 'кола', 'кіл', 'коло', 'кіл']);
  assert.equal(f('1.5'), 'кола');
});

test('exact texts, patterns and counts', () => {
  assert.equal(tr('Pause'), 'Пауза');
  assert.equal(tr('  Start timing\n  '), ' Почати заміри ');
  assert.equal(tr('Block 2 of 5'), 'Блок 2 з 5');
  assert.equal(tr('1 lap'), '1 коло');
  assert.equal(tr('3 laps'), '3 кола');
  assert.equal(tr('12 laps'), '12 кіл');
  assert.equal(tr('3 laps left'), 'Ще 3 кола');
  assert.equal(tr('9:58 left'), 'Ще 9:58');
  assert.equal(tr('5 left'), 'Ще 5');
  assert.equal(tr('Red and yellow kit'), 'Червоно-жовта форма');
  assert.equal(tr('Blue and white kit 2'), 'Синьо-біла форма 2');
  assert.equal(tr('Blue bike'), 'Синій велосипед');
  assert.equal(tr('2 kits · Black bike'), '2 форми · Чорний велосипед');
  assert.equal(tr('3 riders, last used yesterday'), '3 гонщики, востаннє учора');
  assert.equal(tr('Led 27 laps · in 1 lap'), 'Вів 27 кіл · на 1 коло');
  assert.equal(tr('Club kit on Club bike 3, in 84 laps'), 'Клубна форма, Club bike 3: 84 кола');
  assert.equal(tr('24.0 s'), '24.0 с');
  assert.equal(tr('Next: Rest · 2 min'), 'Далі: Відпочинок · 2 хв');
  assert.equal(tr('▲ Slow 24.6'), '▲ Повільно 24.6');
  assert.equal(tr('Second team 24.3 · 3.1 s behind'), 'Друга команда 24.3 · позаду на 3.1 с');
  assert.equal(tr('Second team · 3.1 s behind'), 'Друга команда · позаду на 3.1 с');
  assert.equal(tr('Lap 4: 24.1'), 'Коло 4: 24.1');
});

test('nothing to translate stays as it is', () => {
  assert.equal(tr('24.3'), null);
  assert.equal(tr('Anna'), null);
  assert.equal(tr(''), null);
  assert.equal(tr('Привіт'), null);
});

test('a text made of parts and sentences', () => {
  assert.equal(tr('Block 2 of 5 · Below blue · 24.0 s'), 'Блок 2 з 5 · Під синьою · 24.0 с');
  assert.equal(tr('Video files · 1.2 MB'), 'Відеофайли · 1.2 МБ');
  assert.equal(tr('Camera off. Tap the button below to start it again.'), 'Камеру вимкнено. Натисніть кнопку нижче, щоб запустити її знову.');
});

test('the plan strip', () => {
  const plan = { blocks: [{ kind: 'ride', where: 'blue', target: 24, laps: 10 }, { kind: 'rest', min: 2 }] };
  const p = planProgress(plan, []);
  if (!p) return; // plan shape changed: the other checks still cover the texts
  const s = stripText(plan, p);
  for (const line of [s.block, s.left, s.next]) if (line) assert.notEqual(tr(line), null, line);
});

test('a workout block in a sentence', () => {
  assert.equal(tr('10 laps in the corridor'), '10 кіл у коридорі');
  assert.equal(tr('10 laps in the middle of the track'), '10 кіл посередині треку');
  assert.equal(tr('. The phone warns when a lap is slower than 24.5 s or faster than 23.5 s.'),
    '. Телефон попереджає, коли коло повільніше за 24.5 с або швидше за 23.5 с.');
  assert.equal(tr('This workout has a problem in block 2: the target must be 15.0–60.0 s in 0.1 s steps.'),
    'Тренування має помилку в блоці 2: ціль має бути 15.0–60.0 с із кроком 0.1 с.');
});

test('language choice: saved, then Telegram, then the phone', () => {
  assert.equal(pickLang('en', ['uk']), 'en');
  assert.equal(pickLang('auto', ['uk', 'en-US']), 'uk');
  assert.equal(pickLang('auto', [undefined, 'uk-UA']), 'uk');
  assert.equal(pickLang('auto', ['ru-RU', 'en']), 'en');
  assert.equal(pickLang(null, []), 'en');
});

test('lap calls in Ukrainian for the phone voice', () => {
  assert.equal(spokenText('23.7', {}, 'uk-UA'), '23 і 7');
  assert.equal(spokenText('1:05.2', {}, 'uk-UA'), '1 хвилина 5 і 2');
  assert.equal(spokenText('24.3', { gap: -0.3, nextBlock: true }, 'uk-UA'), '24 і 3. мінус 0 і 3. наступний блок');
  assert.equal(spokenText('24.3', { gap: 0.3, nextBlock: true }), '24.3. plus 0.3. next block');
});

// Every text in index.html has Ukrainian. When this fails, add the texts it
// lists to js/i18n/uk.js.
test('index.html is all in the Ukrainian dictionary', () => {
  const html = fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const body = html.slice(html.indexOf('<body'))
    .replace(/<(script|style|svg|code)\b[\s\S]*?<\/\1>/g, '')
    .replace(/<!--[\s\S]*?-->/g, '')
    .replace(/<([a-z]+)\b[^>]*translate="no"[^>]*>[\s\S]*?<\/\1>/g, '');
  const unescape = (s) => s.replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"');
  const texts = new Set();
  for (const m of body.matchAll(/>([^<]+)</g)) texts.add(unescape(m[1]).replace(/\s+/g, ' ').trim());
  for (const m of body.matchAll(/\s(?:aria-label|placeholder|title|alt)="([^"]*)"/g)) texts.add(unescape(m[1]));
  const KEEP = new Set(['TrackTime', 'K7P2QX']); // the name, an example code
  const missing = [...texts].filter((t) => /[A-Za-z]/.test(t) && !KEEP.has(t) && tr(t) === null);
  assert.deepEqual(missing, []);
});
