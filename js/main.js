// Screens, settings, input and the frame loop. The game rules live in game.js.
import { GameAudio } from './audio.js';
import { ElevenError, listVoices } from './eleven.js';
import { Game } from './game.js';
import { JOINT, cleanName } from './lines.js';
import { CameraError, Tracker, listCameras } from './pose.js';
import { MOVES as PRACTICE, Practice } from './practice.js';
import { shipped } from './shipped.js';
import { Stage } from './stage.js';
import { Mentor } from './voice.js';
import { loadDragon } from './dragon.js';
import { loadWizards } from './wizard.js';
import { loadCastle } from './world.js';

const $ = (id) => document.getElementById(id);
const reducedMotion = matchMedia('(prefers-reduced-motion: reduce)');

/* ---------- saved settings ---------- */

const STORE = 'potterrun.v1';
const settings = {
  v: 5, name: '', name2: '', count: 1, pace: 'gentle', relaxed: false, practiceFirst: true, showMoves: false, musicSource: 'auto', key: '', keepKey: false, elevenVoice: '', systemVoice: '', camera: '', best: 0,
  sens: { jump: 1, duck: 1, step: 1, run: 1, spell: 1, shield: 1, flap: 1 }, music: 0.28, effects: 0.8, voice: 1,
};
try {
  const saved = JSON.parse(localStorage.getItem(STORE) ?? '{}');
  if (!(saved.v >= 2)) {
    // From the English version: the music is mixed anew, and an English voice is no use here.
    for (const k of ['music', 'systemVoice']) delete saved[k];
  }
  if (!(saved.v >= 3)) delete saved.musicSource; // music now comes with the game
  delete saved.friendly; // runs can be lost now, unless the calm mode is switched on
  Object.assign(settings, saved, { v: 5, sens: { ...settings.sens, ...saved.sens } });
} catch { /* unreadable settings: start fresh */ }
function save() {
  const { key, ...rest } = settings;
  try { localStorage.setItem(STORE, JSON.stringify(settings.keepKey ? settings : { ...rest, key: '' })); } catch { /* private window */ }
}

/* ---------- pieces ---------- */

const [files] = await Promise.all([shipped(), loadWizards(), loadDragon(), loadCastle()]).catch((err) => {
  $('loading').textContent = 'Gambarnya gagal dimuat. Muat ulang halaman ini.';
  throw err;
});
settings.name ||= files.name;
const audio = new GameAudio();
const voice = new Mentor(audio);
audio.busy = () => screen === 'run';
const stage = new Stage($('view'));
const game = new Game(stage, audio, voice);
const tracker = new Tracker($('video'), $('skeleton'));
let screen = 'loading', withCamera = false, elevenVoices = [], paused = false, awaySince = 0, wakeLock = null, lesson = null, counter = null;

function show(name) {
  screen = name;
  document.body.dataset.screen = name;
  for (const id of ['title', 'ready', 'hud', 'over']) $(id).hidden = id !== (name === 'run' ? 'hud' : name);
  $('cam').hidden = !(withCamera && ['ready', 'count', 'run', 'over'].includes(name));
}
const joined = (list) => list.join(JOINT);
const gameSetup = () => game.setup({ count: settings.count, pace: settings.pace, relaxed: settings.relaxed });

const names = () => {
  const first = cleanName(settings.name) || 'Penyihir';
  return settings.count === 2 ? [first, cleanName(settings.name2) || 'Teman'] : [first];
};

/* ---------- start screen ---------- */

function fillForm() {
  $('name').value = settings.name;
  $('name2').value = settings.name2;
  $('key').value = settings.key;
  $('key-keep').checked = settings.keepKey;
  document.querySelector(`[name=count][value="${settings.count}"]`).checked = true;
  $('name2-field').hidden = settings.count !== 2;
  document.querySelector(`[name=pace][value="${settings.pace}"]`).checked = true;
  $('relaxed').checked = settings.relaxed;
  $('show-moves').checked = settings.showMoves;
  $('practice-first').checked = settings.practiceFirst;
  $('music').value = settings.musicSource;
  for (const k of Object.keys(settings.sens)) $(`s-${k}`).value = settings.sens[k];
  for (const k of ['music', 'effects', 'voice']) $(`v-${k}`).value = settings[k];
}

function readForm() {
  settings.name = $('name').value.trim();
  settings.name2 = $('name2').value.trim();
  settings.key = $('key').value.trim();
  save();
}

$('name').addEventListener('input', () => { $('name-error').textContent = ''; $('name').removeAttribute('aria-invalid'); });
$('key').addEventListener('input', () => { $('key-status').textContent = ''; elevenVoices = []; settings.elevenVoice = ''; });
$('key-keep').addEventListener('change', (e) => { settings.keepKey = e.target.checked; readForm(); });
for (const r of document.getElementsByName('count')) {
  r.addEventListener('change', () => {
    settings.count = Number(r.value);
    $('name2-field').hidden = settings.count !== 2;
    save();
    gameSetup();
    game.title();
  });
}

async function checkKey() {
  const key = $('key').value.trim(), status = $('key-status');
  if (!key) { status.textContent = 'Tempel API key dulu, atau biarkan kosong untuk memakai rekaman bawaan.'; return; }
  $('key-check').disabled = true;
  status.textContent = 'Menanyakan daftar suara ke ElevenLabs';
  try {
    await loadVoices(key);
    const picked = elevenVoices.find((v) => v.id === settings.elevenVoice);
    status.textContent = `API key cocok. ${picked ? `Kak Sihir memakai suara "${picked.name}".` : 'Kak Sihir memakai suara bawaan dan sekarang bisa menyebut nama.'} Bisa diganti di Pengaturan.`;
    readForm();
  } catch (err) {
    elevenVoices = [];
    status.textContent = err.message;
  }
  $('key-check').disabled = false;
}
async function loadVoices(key) {
  elevenVoices = await listVoices(key);
  // '' is the voice of the recordings that come with the game
  if (!elevenVoices.some((v) => v.id === settings.elevenVoice)) settings.elevenVoice = files.voice ? '' : elevenVoices[0].id;
}
$('key-check').addEventListener('click', checkKey);

function nameMissing() {
  if (cleanName($('name').value)) return false;
  $('name-error').textContent = 'Isi nama dulu, supaya Kak Sihir tahu siapa yang disemangati.';
  $('name').setAttribute('aria-invalid', 'true');
  $('name').focus();
  return true;
}

// Everything Kak Sihir will say is ready in memory when this is done. Nothing is fetched
// or recorded while the children run.
async function prepareSound() {
  $('ready-note').textContent = '';
  await audio.start();
  audio.setVolumes({ music: settings.music, effects: settings.effects });
  await audio.loadShipped();
  audio.source = settings.musicSource === 'auto' ? 'shipped' : settings.musicSource;
  let key = settings.key;
  if (key && !settings.elevenVoice && !files.voice) {
    try { await loadVoices(key); save(); } catch (err) {
      key = '';
      voice.onproblem(`${err.message} Kak Sihir memakai suara laptop dulu.`);
    }
  }
  voice.use({ names: names(), key, voiceId: settings.elevenVoice, systemVoice: settings.systemVoice, volume: settings.voice });
  navigator.storage?.persist?.();
  const hurry = setTimeout(() => { $('brew-skip').hidden = false; }, 12000);
  await Promise.race([voice.prepare(showBrew), new Promise((r) => { stopWaiting = r; })]);
  clearTimeout(hurry);
  hideBrew();
  if (voice.key && audio.source === 'eleven' && !audio.tracks.eleven) {
    // The first time, the orchestra takes a while to make. The built-in one plays until the next run.
    const made = audio.loadTrack(voice.key).catch((err) => {
      if (!(err instanceof ElevenError)) console.error(err);
      note(`${err instanceof ElevenError ? err.message : 'Musik ElevenLabs belum bisa dibuat.'} Musik bawaan yang dimainkan.`);
    });
    if (await audio.hasTrack()) await Promise.race([made, new Promise((r) => { setTimeout(r, 3000); })]);
  }
}
let stopWaiting = () => {};
function showBrew(done, total) {
  if ($('brew').hidden) $('brew-skip').hidden = true;
  $('brew').hidden = false;
  $('title').inert = $('ready').inert = true;
  $('brew-bar').firstElementChild.style.transform = `scaleX(${done / total})`;
  $('brew-bar').setAttribute('aria-valuenow', Math.round((done / total) * 100));
}
function hideBrew() {
  $('brew').hidden = true;
  $('title').inert = $('ready').inert = false;
}
$('brew-skip').addEventListener('click', () => { voice.skip(); stopWaiting(); });

function note(message) {
  for (const id of ['key-status', 'ready-note', 'sound-status']) $(id).textContent = message;
  console.warn(message);
}
voice.onproblem = note;

async function leaveTitle() {
  readForm();
  document.documentElement.requestFullscreen?.().catch(() => { /* fullscreen is a nicety */ });
  navigator.wakeLock?.request('screen').then((lock) => { wakeLock = lock; }, () => {});
}

$('title').addEventListener('submit', (e) => {
  e.preventDefault();
  if (nameMissing()) return;
  leaveTitle();
  startCamera();
});
$('keyboard').addEventListener('click', () => {
  if (nameMissing()) return;
  leaveTitle();
  startKeyboard();
});

async function startKeyboard() {
  withCamera = false;
  tracker.stop();
  await prepareSound();
  if (screen === 'title') beginCountdown();
}

function toTitle() {
  paused = false;
  lesson = counter = practice = null;
  badge();
  $('count').textContent = '';
  tracker.stop();
  withCamera = false;
  voice.stop();
  audio.stopMusic();
  audio.resume();
  wakeLock?.release().catch(() => {});
  wakeLock = null;
  gameSetup();
  game.title();
  show('title');
  $('name').focus();
}

/* ---------- getting ready ---------- */

async function startCamera() {
  withCamera = true;
  checking = false; // the camera now belongs to the game, whatever the settings still do while closing
  lesson = practice = null;
  badge();
  release();
  show('ready');
  $('ready-status').textContent = 'Menyalakan kamera. Kalau Chrome bertanya, pilih Izinkan.';
  $('cam-note').textContent = '';
  $('skip').disabled = $('practice').disabled = true;
  showSteps();
  try {
    await Promise.all([prepareSound(), tracker.start({ count: settings.count, sens: settings.sens, deviceId: settings.camera, names: names() })]);
  } catch (err) {
    if (screen !== 'ready') return;
    tracker.stop();
    hideBrew();
    if (!(err instanceof CameraError)) console.error(err);
    $('problem-text').textContent = err instanceof CameraError ? err.message : `Ada yang salah saat memulai (${err.message}).`;
    $('problem').showModal();
    return;
  }
  if (screen !== 'ready') { tracker.stop(); return; }
  $('skip').disabled = $('practice').disabled = false;
  audio.playMusic();
  beginStep('stand');
}

// Raising both hands starts the game. Before that the six movements can be practised, or have to
// be, depending on the settings. js/practice.js keeps the score.
let practice = null;
const SHOWN = { run: 'Lari di Tempat!', jump: 'Lompat!', duck: 'Nunduk / Jongkok!', left: 'Geser Kiri!', right: 'Geser Kanan!', spell: 'Tembak Sihir!', shield: 'Protego! (Tangan X)' };
const STEP_LINE = { run: 'start', jump: 'jump', duck: 'duck', step: 'right', spell: 'spell', shield: 'cross' };
const DID_LINE = { run: 'didRun', jump: 'didJump', duck: 'didDuck', step: 'didStep', spell: 'didSpell', shield: 'didShield' };

function showSteps() {
  const now = !lesson ? null : lesson.name === 'practice' ? practice.move : lesson.name;
  $('steps').classList.toggle('all', Boolean(practice));
  $('ready-title').textContent = practice ? `Ayo Latihan Gerakan, ${joined(names())}!` : `Siap-siap, ${joined(names())}!`;
  $('tally').hidden = !practice;
  $('tally').firstElementChild.textContent = `${practice?.count ?? 0}/${PRACTICE.length}`;
  $('practice').textContent = practice ? 'Ulangi Latihan' : 'Latihan gerakan dulu';
  for (const li of $('steps').children) {
    const name = li.dataset.step, move = PRACTICE.includes(name);
    li.classList.toggle('optional', move && !practice);
    li.classList.toggle('done', move ? Boolean(practice?.done(name)) : name === 'stand' && now === 'hands');
    li.classList.toggle('missed', Boolean(move && practice?.missed(name)));
    if (name === now) li.setAttribute('aria-current', 'step'); else li.removeAttribute('aria-current');
  }
  for (const [side, at] of [['left', 0], ['right', 2]]) $('steps').querySelector(`.${side}`).classList.toggle('got', Boolean(practice?.sides.every((s) => s.has(at))));
}

function beginStep(name) {
  lesson = { name, t: 0, hold: 0, blurry: 0, told: false };
  if (name === 'hands') { showSteps(); if (!practice || practice.count < PRACTICE.length) voice.say('hands'); }
  else showSteps();
}
function beginPractice() {
  voice.stop();
  practice = new Practice(tracker.players.length);
  badge();
  beginStep('practice');
  voice.say('practice', { then: STEP_LINE.run });
}
$('practice').addEventListener('click', () => { $('practice').blur(); beginPractice(); }); // or the next Space would press it again

// The banner on the camera picture. Gold with a tick: this one counted.
let badgeTimer;
function badge(text = '', counted = false) {
  const el = $('caught-move');
  clearTimeout(badgeTimer);
  if (el.textContent !== text) el.textContent = text;
  el.classList.toggle('counted', counted);
  document.querySelector('#cam .glass').classList.toggle('counted', counted);
  if (text) badgeTimer = setTimeout(badge, counted ? 2600 : 1400);
}

// Player i made a movement on the getting-ready screen, by camera or by key.
function practised(i, move, side) {
  if (!practice || !lesson) return;
  const late = practice.armed, result = move === 'run' ? practice.running(i, side) : practice.saw(i, move, side);
  if (move === 'run' && !result) return;
  const what = SHOWN[move === 'step' ? (side ? 'right' : 'left') : move], who = settings.count === 2 ? `, ${names()[i]}` : '';
  // A movement that is not asked for never covers up the one that has just counted
  if (result || !$('caught-move').classList.contains('counted')) badge(`Gerakan Terdeteksi${who}: ${what}`, Boolean(result));
  if (!result) return;
  audio.star(result === 'side' ? 1 : i * 2 + 3);
  showSteps();
  if (late) return;
  if (result === 'all') voice.say(DID_LINE[move]);
  else if (result === 'side' && practice.sides.every((s) => s.has(side))) { voice.stop(); voice.say(side ? 'left' : 'right'); }
}

// How close the player is to the movement asked for, 0..1
function practiceLevel(move) {
  return Math.max(0, ...tracker.players.map((p, i) => {
    if (practice.marks[move][i]) return 1;
    if (move === 'run') return practice.runLevel(i);
    if (move === 'step') return (practice.sides[i].size + Math.min(1, readings(p.motion).step[2])) / 2;
    return tracker.seen(i) ? readings(p.motion)[move][2] : 0;
  }));
}

function stepReady(dt) {
  if (!lesson) return;
  lesson.t += dt;
  const status = $('ready-status'), who = names(), here = tracker.players.map((_, i) => tracker.seen(i));
  const missing = who.filter((_, i) => !here[i]);
  const whole = tracker.players.every((p, i) => here[i] && p.wholeBody);
  if (lesson.name === 'stand') {
    if (missing.length) status.textContent = missing.length === who.length ? 'Mencari kamu. Berdirilah di depan kamera.' : `Mencari ${joined(missing)}. Berdirilah berdampingan.`;
    else if (!whole) status.textContent = 'Hampir! Mundur sedikit sampai kepala dan lutut terlihat.';
    else status.textContent = settings.count === 2 ? `${who[0]} di kiri, ${who[1]} di kanan. Diam sebentar, ya.` : 'Nah, kelihatan! Diam sebentar, ya.';
    lesson.hold = whole ? lesson.hold + dt : Math.max(0, lesson.hold - dt * 2);
    if (lesson.hold > 1.2) { tracker.recenter(); audio.star(2); if (settings.practiceFirst) beginPractice(); else beginStep('hands'); }
    return;
  }
  if (practice) {
    tracker.players.forEach((p, i) => { if (held.has(i) || (here[i] && p.motion.energy > 0.45)) practised(i, 'run', dt); });
  }
  if (lesson.name === 'hands') {
    status.textContent = missing.length ? `Ayo kembali ke depan kamera, ${joined(missing)}.` : 'Angkat kedua tangan tinggi-tinggi untuk mulai!';
    if (lesson.t > 11) { lesson.t = 0; voice.say('hands'); }
    return;
  }
  const move = practice.move, waiting = who.filter((_, i) => !practice.marks[move][i]);
  // A jump or a crouch leaves the picture for a moment. Only somebody who stays too close is told.
  lesson.blurry = !missing.length && !whole ? lesson.blurry + dt : 0;
  const text = missing.length ? `Ayo kembali ke depan kamera, ${joined(missing)}.`
    : lesson.blurry > 2 ? 'Mundur sedikit sampai kepala dan lutut terlihat.'
      : waiting.length ? `Giliranmu, ${joined(waiting)}!` : 'Hebat!';
  if (status.textContent !== text) status.textContent = text;
  $('steps').querySelector(`[data-step="${move}"]`).style.setProperty('--level', practiceLevel(move).toFixed(2));
  if (waiting.length && !lesson.told && practice.t > practice.patience / 2) { // half the time is over: say it once more
    lesson.told = true;
    if (move !== 'step' || !practice.sides.some((s) => s.size)) voice.say(STEP_LINE[move]);
  }
  if (!practice.tick(dt, { present: !missing.length, speaking: Boolean(voice.speaking) })) return;
  lesson.told = false;
  if (!practice.armed) { showSteps(); voice.say(STEP_LINE[practice.move]); return; }
  if (practice.count === PRACTICE.length && !voice.say('ready', { then: 'hands' })) voice.say('hands');
  beginStep('hands');
}

// May raised hands start the run now?
const handsStart = () => Boolean(lesson) && (lesson.name === 'hands' || (!practice && !settings.practiceFirst));
function handsRaised() {
  if (!handsStart()) { if (practice && !$('caught-move').textContent) badge('Selesaikan latihan dulu, ya!'); return false; }
  audio.spell();
  beginCountdown();
  return true;
}

/* ---------- three, two, one ---------- */

function beginCountdown() {
  lesson = practice = null;
  badge();
  if (withCamera) tracker.recenter();
  voice.stop();
  gameSetup();
  game.title();
  show('count');
  audio.playMusic();
  counter = { t: 0, shown: null };
}
function stepCount(dt) {
  if (!counter) return;
  counter.t += dt;
  const left = 3 - Math.floor(counter.t / 0.9);
  if (left === counter.shown) return;
  counter.shown = left;
  $('count').textContent = left > 0 ? left : '';
  audio.tick(left <= 0);
  if (left <= 0) startRun();
}
$('skip').addEventListener('click', beginCountdown);
$('ready-back').addEventListener('click', toTitle);

$('problem-retry').addEventListener('click', () => { $('problem').close(); startCamera(); });
$('problem-keyboard').addEventListener('click', () => { $('problem').close(); startKeyboard(); });
$('problem-back').addEventListener('click', () => { $('problem').close(); toTitle(); });
$('problem').addEventListener('cancel', (e) => { e.preventDefault(); $('problem').close(); toTitle(); });

/* ---------- the run ---------- */

function startRun() {
  counter = null;
  paused = false;
  $('count').textContent = '';
  $('cam-note').textContent = '';
  gameSetup();
  names().forEach((n, i) => { $(`p${i}`).querySelector('.who').textContent = n; });
  $('p1').hidden = $('spell1').hidden = settings.count !== 2;
  release();
  $('hud').classList.toggle('two', settings.count === 2);
  show('run');
  game.begin();
  document.activeElement?.blur();
}

const HEART = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 21.5C5 16 1.5 12.3 1.5 7.9 1.5 4.7 4 2.5 6.9 2.5c2 0 3.9 1 5.1 2.9 1.2-1.9 3.1-2.9 5.1-2.9 2.9 0 5.4 2.2 5.4 5.4 0 4.4-3.5 8.1-10.5 13.6z"/></svg>';
const shown = {};
game.events.hud = ({ players, wand, hearts, maxHearts, progress }) => {
  players.forEach((p, i) => {
    const charge = Math.round(p.charge * 50) / 50;
    if (shown[`spell${i}`] !== charge) {
      shown[`spell${i}`] = charge;
      const el = $(`spell${i}`);
      el.style.setProperty('--charge', charge);
      el.classList.toggle('full', charge === 1);
      el.setAttribute('aria-valuenow', Math.round(charge * 100));
    }
    if (shown[i] === p.stars) return;
    const el = $(`p${i}`), up = p.stars > (shown[i] ?? 0);
    shown[i] = p.stars;
    el.querySelector('strong').textContent = p.stars;
    if (up) { el.classList.remove('pop'); void el.offsetWidth; el.classList.add('pop'); }
  });
  if (shown.wand !== wand) {
    shown.wand = wand;
    $('wand').firstElementChild.style.transform = `scaleX(${wand})`;
    $('wand').setAttribute('aria-valuenow', Math.round(wand * 100));
  }
  const way = Math.round(progress * 500) / 500;
  if (shown.way !== way) {
    shown.way = way;
    $('path').style.setProperty('--done', way);
    $('path').setAttribute('aria-valuenow', Math.round(way * 100));
  }
  const key = `${hearts}/${maxHearts}`;
  if (shown.hearts !== key) {
    shown.hearts = key;
    $('hearts').hidden = !maxHearts;
    $('hearts').setAttribute('aria-label', `Sisa ${hearts} dari ${maxHearts} hati`);
    $('hearts').innerHTML = Array.from({ length: maxHearts }, (_, i) => (i < hearts ? HEART : HEART.replace('<svg', '<svg class="lost"'))).join('');
  }
};
const MOVES = { jump: 'Lompat!', left: 'Geser Kiri!', right: 'Geser Kanan!', spell: 'Ayunkan Tangan!', duck: 'Menunduk!', shield: 'Silangkan Tangan!', flap: 'Kepakkan Tangan!' };
game.events.cue = (i, move) => {
  const el = $(`cue${i}`);
  el.hidden = true;
  if (!move) return;
  el.dataset.move = move;
  el.lastElementChild.textContent = MOVES[move];
  el.hidden = false;
  $('place').classList.remove('show');
};
// Shown while nobody runs: he still jogs gently, and running makes him faster. Kak Sihir says it too.
game.events.still = (on) => {
  $('still').textContent = withCamera ? 'Lari di tempat supaya lebih cepat!' : settings.count === 2 ? 'Tahan ↑ atau W supaya lebih cepat!' : 'Tahan ↑ supaya lebih cepat!';
  $('still').hidden = !on;
  if (on) $('place').classList.remove('show');
};
let placeTimer;
game.events.zone = (name) => {
  $('place').textContent = name;
  $('place').classList.add('show');
  clearTimeout(placeTimer);
  placeTimer = setTimeout(() => $('place').classList.remove('show'), 2800);
};
voice.onsay = (text) => {
  $('says').lastElementChild.textContent = text;
  $('says').classList.toggle('show', Boolean(text));
};

tracker.events.jump = (i) => {
  if (screen === 'ready') { practised(i, 'jump'); return; }
  if (!paused) game.jump(i);
};
tracker.events.lane = (i, lane) => {
  if (screen === 'ready' && lane !== 1) practised(i, 'step', lane);
  if (screen === 'run' && !paused) game.setLane(i, lane);
};
tracker.events.spell = (i) => {
  if (screen === 'ready') { practised(i, 'spell'); return; }
  if (screen === 'run' && !paused) game.cast(i);
};
tracker.events.duck = (i) => {
  if (screen === 'ready') { practised(i, 'duck'); return; }
  if (screen === 'run' && !paused) game.duck(i);
};
tracker.events.shield = (i) => {
  if (screen === 'ready') { practised(i, 'shield'); return; }
  if (screen === 'run' && !paused) game.shield(i);
};
tracker.onlost = () => {
  if ($('settings').open && checking) { stopCheck('Kamera terlepas atau dimatikan.'); return; }
  if (!['ready', 'count', 'run'].includes(screen)) return;
  counter = null;
  $('count').textContent = '';
  $('problem-text').textContent = 'Kamera terlepas atau dimatikan.';
  if (screen === 'run') { paused = true; voice.stop(); audio.stopMusic(); }
  if (!$('problem').open) $('problem').showModal();
};

function stepTracking(dt) {
  if (!withCamera || !tracker.running) return;
  const seen = tracker.players.map((_, i) => tracker.seen(i, 1.6));
  if (screen === 'run' && !paused) {
    awaySince = seen.some(Boolean) || held.size ? 0 : awaySince + dt;
    if (awaySince > 2.2 && game.mode === 'run') { pause('away'); voice.say('away'); }
    $('cam-note').textContent = seen.every(Boolean) ? '' : `${joined(names().filter((_, i) => !seen[i]))} di mana?`;
  } else if (paused === 'away' && tracker.players.some((_, i) => tracker.seen(i, 0.4))) {
    awaySince -= dt;
    if (awaySince < 0.9) { resume(); voice.say('run'); }
  }
  // Raising both hands presses the main button from across the room.
  const hands = tracker.players.some((p, i) => tracker.seen(i, 0.4) && p.motion.handsUp > 0.7);
  if (!hands) handsUsed = false;
  else if (!handsUsed) {
    // Hands that go up a little early simply count once the moment comes.
    handsUsed = true;
    if (screen === 'ready') handsUsed = handsRaised();
    else if (screen === 'over' && game.overFor > 3) { audio.spell(); beginCountdown(); }
    else if (paused === 'button' && !$('settings').open) resume();
    else handsUsed = false;
  }
}
let handsUsed = false; // one raise, one press

// Who is running: by the camera, or because a key is held down.
const held = new Set(), low = new Set(), guard = new Set(); // players whose key for running, ducking or the shield is down
function stepRunning() {
  if (screen !== 'run' || paused) return;
  game.players.forEach((g, i) => {
    const key = held.has(i), m = withCamera && tracker.seen(i, 0.5) ? tracker.players[i].motion : null;
    g.energy = Math.max(key ? 1 : 0, m?.energy ?? 0);
    g.flap = Math.max(key ? 1 : 0, m?.flapEnergy ?? 0); // on the broom the running key flies
    g.crouch = low.has(i) || Boolean(m?.ducking);
    g.guarding = guard.has(i) || Boolean(m?.crossed);
    g.absent = withCamera && !key && !tracker.seen(i, 1.6);
  });
}

/* ---------- what the camera reads, for tuning ---------- */

const LANES = ['kiri', 'tengah', 'kanan'];
const decimal = new Intl.NumberFormat('id-ID', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
// [words, is it happening, how close is it 0..1] for each movement
function readings(m) {
  return {
    run: [m.running ? `${decimal.format(m.cadence)} langkah/dtk` : 'diam', m.running, m.level / 2],
    jump: [m.sinceJump < 0.6 ? 'lompat!' : '', m.sinceJump < 0.6, m.riseLevel],
    step: [LANES[m.lane], m.lane !== 1, (Math.abs(m.offset) * m.sens.step) / m.stepSize],
    duck: [m.ducking ? 'menunduk!' : '', m.ducking, m.duckLevel],
    spell: [m.sinceSpell < 0.6 ? 'sihir!' : '', m.sinceSpell < 0.6, m.spellLevel],
    shield: [m.crossed ? 'tangan bersilang!' : '', m.crossed, m.crossLevel],
    flap: [m.flapping ? `${decimal.format(m.flapRate)} kepakan/dtk` : '', m.flapping, m.flapLevel / 2],
  };
}
let checking = false; // the camera runs only for the settings
function stepReadings() {
  const live = tracker.running && tracker.players.length > 0, open = $('settings').open;
  $('cam-moves').hidden = !(settings.showMoves && withCamera && screen === 'run');
  $('check').classList.toggle('live', live && open);
  if (!live) return;
  if (!$('cam-moves').hidden) {
    const box = $('cam-moves');
    if (box.children.length !== tracker.players.length) box.innerHTML = `<p>${'<span></span>'.repeat(7)}</p>`.repeat(tracker.players.length);
    tracker.players.forEach((p, i) => {
      const r = readings(p.motion);
      [[r.run, r.run[0]], [r.jump, 'Lompat'], [r.duck, 'Tunduk'], [r.step, r.step[0]], [r.spell, 'Sihir'], [r.shield, 'Silang'], [r.flap, 'Kepak']].forEach(([[, on], text], k) => {
        const el = box.children[i].children[k];
        if (el.textContent !== text) el.textContent = text;
        el.classList.toggle('on', on);
      });
    });
  }
  if (!open) return;
  tracker.paint($('check-view'));
  // With two players the meters follow whoever is moving most.
  const busy = (m) => m.level + m.spellLevel + m.duckLevel + m.crossLevel;
  const m = tracker.players.map((p) => p.motion).sort((a, b) => busy(b) - busy(a))[0];
  for (const [k, [text, on, level]] of Object.entries(readings(m))) {
    const el = $(`m-${k}`);
    el.classList.toggle('on', on);
    el.firstElementChild.style.transform = `scaleX(${on ? 1 : Math.min(1, level).toFixed(2)})`;
    if (el.lastElementChild.textContent !== text) el.lastElementChild.textContent = text;
  }
}
$('check-camera').addEventListener('click', async () => {
  const status = $('check-status');
  $('check-camera').disabled = checking = true;
  status.textContent = 'Menyalakan kamera. Kalau Chrome bertanya, pilih Izinkan.';
  try {
    await tracker.start({ count: settings.count, sens: settings.sens, deviceId: settings.camera, names: names() });
    if ($('settings').open) { status.textContent = 'Mundur sampai kepala dan lutut terlihat, lalu coba setiap gerakan.'; fillCameras(); } else stopCheck();
  } catch (err) {
    if (!(err instanceof CameraError)) console.error(err);
    stopCheck(err.message);
  }
  $('check-camera').disabled = false;
});
function stopCheck(message = '') {
  if (checking) tracker.stop();
  checking = false;
  $('check-status').textContent = message;
}

/* ---------- pausing ---------- */

function pause(why = 'button') {
  if (screen !== 'run' || paused || game.mode === 'over') return;
  paused = why;
  release();
  if (why === 'button') { voice.stop(); audio.pause(); }
  $('paused-title').textContent = why === 'away' ? 'Lho, kamu di mana?' : 'Istirahat dulu';
  $('paused-text').textContent = why === 'away' ? 'Kembali ke depan kamera, nanti larinya lanjut sendiri.'
    : withCamera ? 'Angkat kedua tangan untuk lanjut lari, atau pakai tombol di bawah.' : settings.count === 2 ? 'Penyihir pertama: panah kiri dan kanan, tahan panah atas untuk lari dan terbang, Spasi untuk lompat, panah bawah untuk menunduk, Enter untuk sihir, M untuk perisai. Penyihir kedua: A, D, tahan W, S untuk lompat, X untuk menunduk, F untuk sihir, Q untuk perisai.'
      : 'Panah kiri dan kanan untuk geser, tahan panah atas untuk lari dan terbang, Spasi untuk lompat, panah bawah untuk menunduk, F untuk sihir, Q untuk perisai.';
  $('recenter').hidden = !withCamera;
  $('paused').showModal();
}
function resume() {
  if (!paused) return;
  paused = false;
  awaySince = 0;
  $('paused').close();
  audio.resume();
}
$('pause').addEventListener('click', () => pause());
$('resume').addEventListener('click', resume);
$('paused').addEventListener('cancel', (e) => { e.preventDefault(); resume(); });
$('recenter').addEventListener('click', () => { tracker.recenter(); game.players.forEach((_, i) => game.setLane(i, 1)); resume(); });
$('stop').addEventListener('click', () => { resume(); game.finish(); });
document.addEventListener('visibilitychange', () => {
  if (document.hidden) pause();
  else if (wakeLock?.released) navigator.wakeLock.request('screen').then((l) => { wakeLock = l; }, () => {});
});
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) pause(); });

/* ---------- end of a run ---------- */

game.events.over = (r) => {
  show('over');
  stage.mirror.visible = false;
  const who = joined(names());
  const [title, text] = {
    castle: [`Horeee, ${who}!`, `${settings.count === 2 ? 'Kalian' : 'Kamu'} berhasil sampai di Hogwarts!`],
    caught: ['Aduh, naganya menangkap kita!', `Tidak apa-apa, ${who}. Ayo coba lagi!`],
    stopped: [`Hebat, ${who}!`, `${settings.count === 2 ? 'Kalian' : 'Kamu'} lari cepat sekali dari naga.`],
  }[r.ending];
  $('over-title').textContent = title;
  $('over-text').textContent = text;
  $('r-stars').textContent = r.stars;
  $('r-balls').textContent = r.treasures;
  $('r-jumps').textContent = r.jumps;
  $('r-ducks').textContent = r.ducks;
  $('r-blocks').textContent = r.blocks;
  $('r-smashed').textContent = r.smashed;
  $('again').textContent = r.ending === 'caught' ? 'Coba lagi' : 'Main lagi';
  $('r-metres').textContent = r.distance;
  $('over-best').textContent = r.stars > settings.best ? 'Ini bintang terbanyak sejauh ini!' : settings.best ? `Bintang terbanyak: ${settings.best}` : '';
  settings.best = Math.max(settings.best, r.stars);
  save();
  $('over-hands').hidden = !withCamera;
  if (r.ending === 'castle') voice.say('finish', { then: withCamera ? 'again' : null });
  else if (r.ending === 'stopped') voice.stop();
  $('again').focus();
};
$('again').addEventListener('click', beginCountdown);
$('over-back').addEventListener('click', toTitle);

/* ---------- settings ---------- */

function fillVoices() {
  const select = $('voice');
  const own = elevenVoices.length > 0 && $('key').value.trim();
  const mine = files.voice ? [['', own ? `Rekaman bawaan (${files.voice.name})` : 'Rekaman bawaan']] : [];
  const list = mine.concat(own ? elevenVoices.map((v) => [v.id, v.indonesian ? `${v.name} (Indonesia)` : v.name]) : Mentor.systemVoices().map((v) => [v.voiceURI, v.localService ? v.name : `${v.name} (online)`]));
  select.replaceChildren(...list.map(([value, label]) => new Option(label, value)));
  if (!list.length) select.append(new Option('Belum ada suara Indonesia di laptop ini', ''));
  select.value = own ? settings.elevenVoice : settings.systemVoice;
  if (select.selectedIndex < 0) select.selectedIndex = 0; // that voice is gone
  $('redo').hidden = !$('key').value.trim();
}
async function fillCameras() {
  $('camera').replaceChildren(new Option('Otomatis', ''));
  const list = await listCameras();
  $('camera').replaceChildren(new Option('Otomatis', ''), ...list.filter((c) => c.deviceId).map((c, i) => new Option(c.label || `Kamera ${i + 1}`, c.deviceId)));
  $('camera').value = settings.camera;
  if ($('camera').selectedIndex < 0) $('camera').value = settings.camera = ''; // that camera is not plugged in
}
function openSettings() {
  $('sound-status').textContent = $('check-status').textContent = '';
  fillVoices();
  fillCameras();
  $('settings').showModal();
  const key = $('key').value.trim();
  if (key && !elevenVoices.length) loadVoices(key).then(fillVoices, (err) => { $('sound-status').textContent = err.message; });
}
$('open-settings').addEventListener('click', openSettings);
$('paused-settings').addEventListener('click', openSettings);
$('settings-done').addEventListener('click', () => $('settings').close());
$('settings').addEventListener('close', () => { save(); stopCheck(); if (speechSynthesis.speaking && screen === 'title') voice.stop(); });
for (const k of Object.keys(settings.sens)) $(`s-${k}`).addEventListener('input', (e) => { settings.sens[k] = Number(e.target.value); });
for (const k of ['music', 'effects', 'voice']) {
  $(`v-${k}`).addEventListener('input', (e) => {
    settings[k] = Number(e.target.value);
    audio.setVolumes({ music: settings.music, effects: settings.effects });
    voice.volume = settings.voice;
  });
}
$('relaxed').addEventListener('change', (e) => { settings.relaxed = e.target.checked; if (game.playing) game.setRelaxed(settings.relaxed); });
$('practice-first').addEventListener('change', (e) => { settings.practiceFirst = e.target.checked; });
$('show-moves').addEventListener('change', (e) => { settings.showMoves = e.target.checked; });
$('music').addEventListener('change', (e) => { settings.musicSource = e.target.value; });
for (const r of document.getElementsByName('pace')) r.addEventListener('change', () => { settings.pace = r.value; });
$('camera').addEventListener('change', (e) => { settings.camera = e.target.value; if (checking) { tracker.stop(); $('check-camera').click(); } });
$('voice').addEventListener('change', (e) => {
  if (elevenVoices.length) settings.elevenVoice = e.target.value; else settings.systemVoice = e.target.value;
});
// Plays one line that belongs to the pack anyway, so listening costs nothing extra.
$('voice-test').addEventListener('click', async () => {
  const button = $('voice-test');
  button.disabled = true;
  $('sound-status').textContent = '';
  try {
    await audio.start();
    await audio.resume();
    const running = screen !== 'title';
    if (!running) voice.use({ names: names(), key: elevenVoices.length ? $('key').value.trim() : '', voiceId: settings.elevenVoice, systemVoice: settings.systemVoice, volume: settings.voice });
    await voice.sample();
  } catch (err) {
    $('sound-status').textContent = err.message;
  }
  button.disabled = false;
});
$('redo-voice').addEventListener('click', async () => {
  await voice.rerecord(settings.elevenVoice || files.voice?.id);
  $('sound-status').textContent = 'Suara akan direkam ulang saat permainan dimulai. Ini memakai kredit ElevenLabs.';
});
$('redo-music').addEventListener('click', async () => {
  await audio.forgetTrack();
  $('music').value = settings.musicSource = 'eleven';
  $('sound-status').textContent = 'Musik baru akan dibuat saat permainan dimulai. Ini memakai kredit ElevenLabs.';
});
globalThis.speechSynthesis?.addEventListener?.('voiceschanged', () => { if ($('settings').open) fillVoices(); });

/* ---------- keyboard ---------- */

// Works during camera play too, so a parent at the laptop can lend a hand.
// With one player both halves of the keyboard belong to him.
const second = () => game.count - 1;
const KEYS = {
  ArrowLeft: () => game.nudge(0, -1), ArrowRight: () => game.nudge(0, 1), Space: () => game.jump(0), Enter: () => game.cast(0),
  KeyA: () => game.nudge(second(), -1), KeyD: () => game.nudge(second(), 1), KeyS: () => game.jump(second()), KeyF: () => game.cast(second()), KeyE: () => game.cast(second()),
};
// These count for as long as they are held: [players, whose, what happens right away]
const HOLD = {
  ArrowUp: [held, () => 0], KeyW: [held, second],
  ArrowDown: [low, () => 0, (i) => game.duck(i)], KeyX: [low, second, (i) => game.duck(i)],
  KeyM: [guard, () => 0, (i) => game.shield(i)], KeyQ: [guard, second, (i) => game.shield(i)],
};
const down = new Set();
function letGo() {
  for (const set of [held, low, guard]) set.clear();
  for (const code of down) { const [set, who] = HOLD[code]; set.add(who()); }
}
function release() { down.clear(); letGo(); }
// The same keys tick off the practice, so it can be tried without jumping about. H raises both hands.
const PRACTICE_KEYS = {
  ArrowLeft: ['step', () => 0, 0], ArrowRight: ['step', () => 0, 2], Space: ['jump', () => 0], Enter: ['spell', () => 0], ArrowDown: ['duck', () => 0], KeyM: ['shield', () => 0],
  KeyA: ['step', second, 0], KeyD: ['step', second, 2], KeyS: ['jump', second], KeyF: ['spell', second], KeyE: ['spell', second], KeyX: ['duck', second], KeyQ: ['shield', second],
};
function readyKey(e) {
  if (!lesson || $('problem').open || (['Space', 'Enter'].includes(e.code) && e.target.closest?.('button'))) return;
  if (e.code === 'KeyH') { e.preventDefault(); if (!e.repeat) handsRaised(); return; }
  if (!practice) return;
  if (e.code === 'ArrowUp' || e.code === 'KeyW') { e.preventDefault(); down.add(e.code); letGo(); return; }
  const key = PRACTICE_KEYS[e.code];
  if (!key) return;
  e.preventDefault();
  if (!e.repeat) practised(key[1](), key[0], key[2]);
}
addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey) return;
  if (screen === 'ready') { readyKey(e); return; }
  if (screen !== 'run' || paused) return;
  const hold = HOLD[e.code];
  if (hold) {
    e.preventDefault();
    if (e.repeat && down.has(e.code)) return;
    down.add(e.code);
    letGo();
    if (!e.repeat) hold[2]?.(hold[1]());
    return;
  }
  if (e.repeat) return;
  if (e.code === 'KeyP' || e.code === 'Escape') { e.preventDefault(); pause(); return; }
  if (e.target === $('pause') && ['Space', 'Enter'].includes(e.code)) return;
  const act = KEYS[e.code];
  if (act) { e.preventDefault(); act(); }
});
addEventListener('keyup', (e) => { if (down.delete(e.code)) letGo(); });
addEventListener('blur', release);

/* ---------- frame loop ---------- */

let last = performance.now();
function frame(now) {
  requestAnimationFrame(frame);
  const real = Math.min(0.25, (now - last) / 1000);
  last = now;
  const dt = Math.min(real, 0.05);
  if (screen === 'ready') stepReady(real);
  if (screen === 'count') stepCount(real);
  stepTracking(real);
  stepRunning();
  stepReadings();
  document.body.classList.toggle('dragon-ahead', Boolean(game.attack?.facing));
  game.overFor = game.mode === 'over' ? (game.overFor ?? 0) + dt : 0;
  if (!paused) game.update(dt);
  stage.watchSpeed(real);
  stage.render(paused ? 0 : dt, reducedMotion.matches);
}

fillForm();
gameSetup(); // two wizards may be saved from last time
game.title();
show('title');
requestAnimationFrame(frame);
// Handy in the console when tuning: potterrun.game, potterrun.tracker, potterrun.settings
globalThis.potterrun = { game, stage, tracker, audio, voice, settings };
