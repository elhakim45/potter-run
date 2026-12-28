// The run itself: wizards, course, dragon, scoring and camera.
import * as THREE from 'three';
import { uTime } from './build.js';
import { Dragon, STANDS_AT } from './dragon.js';
import { Particles } from './particles.js';
import { OBSTACLES, PropPool, makeBolt, makeCueArrow, makeShield, makeStarMesh, makeWingedBall } from './props.js';
import { OUTFITS, Wizard } from './wizard.js';
import { LANE, World, fitGoal, laneX } from './world.js';

const { clamp, lerp, damp, smoothstep } = THREE.MathUtils;
const GRAVITY = 18.6, JUMP_SPEED = 8.9;
const SPAWN_AHEAD = 118;
const STARS_PER_SPELL = 30;
const SPARK = [0xffd24a, 0xfff0b8, 0xff9a2a];
const CONFETTI = [0xffc233, 0xe0364c, 0x35d59a, 0x6f8cff, 0xfff0c8];

// goal is the distance to the castle: about two and a half minutes for a child who keeps running.
// Speed and the seconds between obstacles go from the first value to the second on the way.
export const PACES = {
  gentle: { slow: 8.2, fast: 12.6, gapEasy: 3.5, gapHard: 2.1, bump: 0.16, warn: 3.8, goal: 1400 },
  brave: { slow: 10.5, fast: 17, gapEasy: 2.8, gapHard: 1.55, bump: 0.3, warn: 3.2, goal: 2000 },
};
export const HEARTS = 3;
const DRAGON_AT = [0.1, 0.35, 0.65, 1]; // how far away the dragon stays with that many hearts left
const SPELL_REST = 3; // seconds until a wand can cast again
const SPELL_RANGE = 46, SPELL_SPEED = 32;
const CUE_LEAD = 1.5; // seconds before an obstacle that the banner and the voice tell what to do
const CUE_LATEST = 0.65; // a spoken cue after this would only confuse
const LOOK_AHEAD = 2.2; // the same, when he may have to cross two lanes
const DUCK_LEAD = 2; // and when he has to get down
const SPELL_LEAD = 3.4; // and to suggest a spell first
export const JUMP = 0, LEFT = 1, RIGHT = -1, SPELL = 2, DUCK = 3, SHIELD = 4, FLAP = 5; // the first three are also the direction the arrow is turned

const MOVE = { [JUMP]: 'jump', [LEFT]: 'left', [RIGHT]: 'right', [SPELL]: 'spell', [DUCK]: 'duck', [SHIELD]: 'shield', [FLAP]: 'flap' };
const BURN = 1.7, AGAIN = 2.4; // seconds the dragon breathes fire, and seconds of warning before he does it again

const DUCK_TIME = 0.8, DUCK_LONGEST = 3; // seconds a duck lasts at least, and at most while he stays low
const JOG = 0.3; // fraction of top speed he keeps by himself; running on the spot adds the rest
const SHIELD_TIME = 2.2, SHIELD_LONGEST = 6, SHIELD_REST = 2.5;
const BIG_FIRE = { flash: 1.4, warn: 2.2 }; // the mirror flashes first, then the dragon swoops over
const PROTEGO_STARS = 8;
const FLIGHT = 8, GLIDE = 3.4, CLIMB = 1.5; // seconds on the broom, height without flapping, and how much flapping adds

const pick = (list) => list[Math.floor(Math.random() * list.length)];
const LOW = ['cauldron', 'trunk', 'embers', 'pillar1'];
const TALL = ['cauldrons', 'trunks', 'crates'];

const covers = (o, lane) => o.lanes.includes(lane);
const touches = (o, x) => x > laneX(o.lanes[0]) - 0.95 && x < laneX(o.lanes.at(-1)) + 0.95;

export class Game {
  constructor(stage, audio, voice) {
    Object.assign(this, { stage, audio, voice });
    this.events = { hud: () => {}, over: () => {}, cue: () => {}, still: () => {} };
    this.world = new World(stage.scene);
    this.particles = new Particles(stage.scene);
    this.props = new PropPool(stage.scene);
    this.wizards = [new Wizard(0), new Wizard(1)];
    this.arrows = [makeCueArrow(), makeCueArrow()];
    this.dragon = new Dragon();
    this.starMesh = makeStarMesh(120);
    this.ball = makeWingedBall();
    this.ball.visible = false;
    this.bolts = OUTFITS.map((o) => makeBolt(o.spell));
    this.shields = OUTFITS.map((o) => makeShield(o.spell));
    this.strips = [this.makeWarningStrip(), this.makeWarningStrip()];
    stage.scene.add(...this.wizards.map((w) => w.root), ...this.arrows, this.dragon.root, this.starMesh, this.ball, ...this.bolts, ...this.shields, ...this.strips);
    this.mode = 'title';
    this.t = 0;
    this.view = { k: 0 };
    this.setup({ count: 1, pace: 'gentle' });
  }

  makeWarningStrip() {
    const c = document.createElement('canvas');
    c.width = 128; c.height = 128;
    const g = c.getContext('2d');
    g.fillStyle = '#7a2206';
    g.fillRect(0, 0, 128, 128);
    g.strokeStyle = '#ffd25a';
    g.lineWidth = 22;
    g.lineJoin = 'round';
    for (const y of [-26, 38, 102]) { g.beginPath(); g.moveTo(18, y); g.lineTo(64, y + 38); g.lineTo(110, y); g.stroke(); }
    const tex = new THREE.CanvasTexture(c);
    tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(1, 18);
    tex.colorSpace = THREE.SRGBColorSpace;
    const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0, depthWrite: false, fog: false });
    mat.color.setScalar(1.35);
    const m = new THREE.Mesh(new THREE.PlaneGeometry(LANE * 0.86, 46, 1, 46).rotateX(-Math.PI / 2), mat);
    m.position.set(0, 0.06, -19.5);
    m.frustumCulled = false;
    m.visible = false;
    return m;
  }

  /* ---------- starting and stopping ---------- */

  // relaxed: bumps cost nothing and every run reaches the castle
  setup({ count, pace, relaxed = false }) {
    this.count = count;
    this.pace = PACES[pace];
    this.relaxed = relaxed;
    this.goal = fitGoal(this.pace.goal);
    this.ending = null; // 'castle', 'caught' or 'stopped'
    this.players = Array.from({ length: count }, (_, i) => ({
      i, lane: 1, x: this.homeX(i, count), y: 0, vy: 0, stumble: 0, safe: 0, buffer: 0, pending: null, energy: 1, absent: false,
      laneSince: 0, prevLane: 1, glide: null, cue: null, stars: 0, treasures: 0, jumps: 0, streak: 0, streakT: 0, cheer: 0,
      charge: 1, cast: 0, bolt: null, smashed: 0, down: 0,
      crouch: false, duckT: 0, duckFor: 0, low: 0, slide: null, under: null, ducks: 0, // crouch: still down right now
      guarding: false, shieldT: 0, shieldFor: 0, shieldRest: 0, shieldK: 0, shieldHit: 0, blocks: 0, // guarding: arms still crossed
      flap: 0, tap: 0, lift: 0, // how hard the arms beat, the same from the jump key, and what it does to the broom
    }));
    this.wizards.forEach((w, i) => { w.root.visible = i < count; w.root.rotation.y = 0; });
    this.arrows.forEach((a) => { a.visible = false; });
    for (const o of this.obstacles ?? []) this.props.give(o.obj);
    this.obstacles = [];
    this.stars = [];
    this.told = null;
    this.treasure = null;
    this.ball.visible = false;
    for (const m of [...this.strips, ...this.bolts, ...this.shields]) m.visible = false;
    this.particles.clear();
    this.dist = 0;
    this.speed = 0;
    this.time = 0;
    this.gap = 1;
    this.wand = 0;
    this.hearts = relaxed ? 0 : HEARTS;
    this.freeze = 0;
    this.coast = 0;
    this.setStill(false);
    this.nearSaid = false;
    this.lastStars = false;
    this.nextRow = 34;
    this.row = 0;
    this.attack = null;
    this.nextAttack = 22;
    this.attacks = 0;
    this.bigFire = false;
    this.flight = null;
    this.flights = []; // planned: from and to, in metres
    this.nextFlight = 32;
    this.flyK = 0;
    this.ran = 0; // seconds on the move
    this.usual = this.pace.slow * 0.8; // his speed, averaged
    this.volleys = 1;
    this.attackAt = null;
    this.nextTreasure = 18;
    this.idle = 0;
    this.caughtT = 0;
    this.nextRoar = 9;
    this.dragonPos = new THREE.Vector3(0, 4.4, 13);
    this.world.reset();
    this.players.forEach((p) => this.events.cue(p.i, null));
    this.hud();
  }

  homeX(i, count = this.count) { return count === 2 ? (i ? 0.62 : -0.62) : 0; }

  title() { this.mode = 'title'; this.stage.mirror.visible = false; this.view.k = 0; }

  begin() {
    this.world.reset(this.goal);
    this.mode = 'intro';
    this.greeted = false;
    this.introT = 0;
    this.audio.roar(1);
    this.stage.shake = 1;
    this.audio.playMusic();
  }

  finish(ending = 'stopped') {
    if (this.mode === 'over') return;
    this.mode = 'over';
    this.ending = ending;
    this.arrivedT = 0;
    this.arrows.forEach((a) => { a.visible = false; });
    this.players.forEach((p) => this.events.cue(p.i, null));
    if (ending === 'castle') { this.attack = null; this.treasure = null; this.players.forEach((p) => { p.lane = 1; p.safe = 0; p.stumble = 0; }); }
    this.audio.setChase(0);
    this.setStill(false);
    this.flight = null;
    if (ending !== 'caught') { this.audio.fanfare(); for (const p of this.players) p.cheer = 1; }
    this.events.over(this.summary());
  }

  summary() {
    const sum = (k) => this.players.reduce((n, p) => n + p[k], 0);
    return { ending: this.ending, distance: Math.round(Math.min(this.dist, this.goal)), stars: sum('stars'), treasures: sum('treasures'), jumps: sum('jumps'), ducks: sum('ducks'), blocks: sum('blocks'), smashed: sum('smashed') };
  }

  hud() {
    this.events.hud({ players: this.players, wand: this.wand / STARS_PER_SPELL, hearts: this.hearts, maxHearts: this.relaxed ? 0 : HEARTS, progress: clamp(this.dist / this.goal, 0, 1) });
  }

  /* ---------- what the players do ---------- */

  get playing() { return this.mode === 'run' || this.mode === 'intro'; }

  jump(i) {
    const p = this.players[i];
    if (!p) return;
    if (this.mode === 'title') { if (p.y < 0.05) this.leap(p); return; }
    if (!this.playing) return;
    if (this.flight) { p.tap = 0.9; return; } // up here the jump key beats the wings
    if (p.slide) return; // not under a net
    p.duckT = 0;
    if (p.y > 0.25) { p.buffer = 0.28; return; }
    p.jumps++;
    this.leap(p);
    if (p.pending?.o.spec.kind === 'low') { this.cleared(p, p.pending.o, 'high'); p.pending = null; }
  }

  // What comes first in his lane
  nextIn(p) { return this.obstacles.find((o) => !o.gone && !o.judged.has(p.i) && covers(o, p.lane) && o.d + o.spec.len / 2 > this.dist); }

  // He slides along the floor. Like a jump, a duck that comes early lasts until he is through.
  duck(i) {
    const p = this.players[i];
    if (!p || p.absent || this.flight || !(this.playing || this.mode === 'title')) return;
    if (p.duckT <= 0) { this.audio.slide(); p.duckFor = 0; }
    p.duckT = DUCK_TIME;
    if (this.mode === 'title') return;
    if (p.y > 0) p.vy = Math.min(p.vy, -9);
    const next = this.nextIn(p);
    p.slide = next?.spec.kind === 'high' && next.d - this.dist < Math.max(this.speed, 4) * (DUCK_LEAD + 0.2) ? next : null;
    if (p.pending?.o.spec.kind === 'high') { p.under = p.pending.o; p.pending = null; }
    for (let k = 0; k < 10; k++) this.particles.emit({ x: p.x + (Math.random() - 0.5) * 0.8, y: 0.12, z: 0.3, vx: (Math.random() - 0.5) * 3, vy: Math.random() * 1.2, vz: 1 + Math.random() * 2, color: 0xffe2a0, size: 0.09, life: 0.45, bright: 1 });
  }

  // Protego. Returns true if the shield came up.
  shield(i) {
    const p = this.players[i];
    if (!p || p.absent || this.flight || p.shieldT > 0 || !(this.playing || this.mode === 'title')) return false;
    if (p.shieldRest > 0 && this.playing) { this.audio.fizzle(); return false; }
    p.shieldT = SHIELD_TIME;
    p.shieldFor = 0;
    p.duckT = 0;
    this.audio.shield();
    this.particles.burst(p.x, 1.3, -1.3, [OUTFITS[i].spell, 0xffffff], 26, 4, { gravity: 1 });
    return true;
  }

  leap(p) {
    // Children jump as soon as they hear "Lompat!", often too early. The cape then carries
    // the wizard until the obstacle is behind him.
    p.glide = this.obstacles.find((o) => !o.gone && o.spec.kind === 'low' && covers(o, p.lane)
      && o.d > this.dist && o.d - this.dist < Math.max(this.speed, 4) * (CUE_LEAD + 0.1)) ?? null;
    p.vy = JUMP_SPEED;
    p.y = Math.max(p.y, 0.02);
    this.audio.jump();
    for (let k = 0; k < 9; k++) this.particles.emit({ x: p.x + (Math.random() - 0.5) * 0.7, y: 0.1, z: 0.1, vx: (Math.random() - 0.5) * 3, vy: Math.random() * 1.6, vz: Math.random() * 1.5, color: 0xffe2a0, size: 0.09, life: 0.45, bright: 1.1 });
  }

  setLane(i, lane) {
    const p = this.players[i];
    if (!p || lane === p.lane || lane < 0 || lane > 2) return;
    p.prevLane = p.lane;
    p.lane = lane;
    p.laneSince = 0;
    if (this.playing) this.audio.step();
  }

  nudge(i, by) { const p = this.players[i]; if (p) this.setLane(i, clamp(p.lane + by, 0, 2)); }

  // Throws a spell down the lane the wizard stands in. Returns true if it flew.
  cast(i) {
    const p = this.players[i];
    if (!p || p.absent || !(this.playing || this.mode === 'title')) return false;
    if (this.flight) return false; // both arms are wings now
    if (p.charge < 1 && this.playing) { this.audio.fizzle(); return false; }
    p.cast = 1;
    this.audio.bolt();
    if (this.mode === 'title') { this.particles.burst(p.x + 0.4, 1.5, -0.8, [OUTFITS[i].spell, 0xffffff], 24, 5); return true; }
    p.charge = 0;
    const front = this.attack?.facing;
    p.bolt = { lane: p.lane, x: p.x + 0.35, y: 1.2 + p.y, rel: 0.9, dragon: front && !this.obstacles.some((o) => !o.gone && covers(o, p.lane) && o.d > this.dist && o.d - this.dist < 21) };
    this.particles.burst(p.x + 0.35, 1.3 + p.y, -1, [OUTFITS[i].spell, 0xffffff], 14, 4);
    this.hud();
    return true;
  }

  /* ---------- building the course ---------- */

  get level() { return clamp(this.dist / this.goal, 0, 1); }
  get topSpeed() { return lerp(this.pace.slow, this.pace.fast, this.level); }

  place(name, lane, d) {
    // lane is the leftmost one for things that block several
    const spec = OBSTACLES[name], obj = this.props.take(name);
    const lanes = Array.from({ length: spec.span }, (_, k) => (spec.span === 3 ? 0 : lane) + k);
    obj.position.set((laneX(lanes[0]) + laneX(lanes.at(-1))) / 2, 0, -200);
    obj.rotation.y = spec.span > 1 || name === 'embers' || spec.kind === 'high' ? 0 : (Math.random() - 0.5) * 0.5;
    obj.scale.setScalar(1);
    this.obstacles.push({ name, spec, lanes, d, obj, judged: new Set(), gone: 0 });
  }

  star(lane, d, y = 0.95) { if (!this.noStars && this.stars.length < 118) this.stars.push({ lane, d, y, x: laneX(lane), spin: d * 0.4 }); }
  starLine(lane, d, n = 5, step = 1.7) { for (let k = 0; k < n; k++) this.star(lane, d + k * step); }
  starArc(lane, d) { for (let k = -2; k <= 2; k++) this.star(lane, d + k * 1.45, 0.95 + 1.45 * (1 - (k / 2.6) ** 2)); }

  buildRow(given) {
    const n = this.row++, d = this.nextRow, L = this.level;
    // The first rows teach one move at a time.
    const lesson = given ?? ['stars', 'jump', 'stars', 'side', 'jump', 'net', 'magic', 'side'][n];
    // Then more kinds join in, and rest rows become rare.
    const kind = lesson ?? pick(L < 0.2
      ? ['jump', 'side', 'mix', 'stars', 'wide', 'magic', 'net', 'balls']
      : L < 0.55 ? ['jump', 'side', 'mix', 'mix', 'wide', 'magic', 'magic', 'shelf', 'shelf', 'net', 'net', 'balls', 'stars']
        : ['mix', 'mix', 'side', 'wide', 'net', 'net', 'balls', 'balls', 'magic', 'magic', 'shelf', 'shelf', 'double', 'double', 'stars']);
    if (kind === 'stars') {
      const from = pick([0, 1, 2]), to = from === 1 ? pick([0, 2]) : 1;
      this.starLine(from, d - 4, 4);
      this.starLine(to, d + 4.5, 4);
    } else if (kind === 'jump') {
      // Something low in the middle, where children like to stand
      this.place(pick(LOW), 1, d);
      this.starArc(1, d);
      if (n > 7 && Math.random() < 0.5) this.place(pick(LOW), pick([0, 2]), d);
    } else if (kind === 'net') {
      this.place('net', 0, d);
      const lane = n > 7 ? pick([0, 1, 2]) : 1;
      for (let k = -2; k <= 2; k++) this.star(lane, d + k * 1.5, 0.6);
    } else if (kind === 'balls') {
      // Something to duck under beside something to jump over
      const lanes = [1, ...(Math.random() < 0.5 ? [0, 2] : [2, 0])];
      this.place('fireballs', lanes[0], d);
      for (let k = -2; k <= 2; k++) this.star(lanes[0], d + k * 1.5, 0.6);
      this.place(Math.random() < 0.5 ? 'fireballs' : pick(LOW), lanes[1], d);
      if (L > 0.4) this.place(pick(LOW), lanes[2], d);
    } else if (kind === 'side') {
      this.place(pick(TALL), 1, d);
      const open = pick([0, 2]);
      if (n > 7 && Math.random() < 0.35 + L * 0.4) this.place(pick(TALL), 2 - open, d);
      this.starLine(open, d - 3.4, 5);
    } else if (kind === 'magic') {
      // Best answered with a spell, but there is always a way round
      const open = pick([0, 2]);
      this.place('crates', 1, d);
      if (n > 7) this.place(L > 0.3 && Math.random() < 0.5 ? 'crates' : pick(LOW), 2 - open, d);
      this.starLine(1, d + 2.5, 3);
      this.starLine(open, d - 2, 3);
    } else if (kind === 'shelf') {
      const left = pick([0, 1]), open = left ? 0 : 2;
      this.place('shelf', left, d);
      if (L > 0.5 && Math.random() < 0.5) { this.place(pick(LOW), open, d); this.starArc(open, d); } else this.starLine(open, d - 3.4, 5);
    } else if (kind === 'double') {
      // Two answers in quick succession: over the pillar, then round or through the next thing
      this.place('pillar3', 1, d);
      this.starArc(1, d);
      this.nextRow += this.topSpeed * 1.75;
      const next = pick([0, 1, 2]);
      this.place(pick(TALL), next, this.nextRow);
      this.place(pick(LOW), (next + pick([1, 2])) % 3, this.nextRow);
    } else if (kind === 'wide') {
      this.place('pillar3', 1, d);
      for (const lane of this.count === 2 ? [0, 1, 2] : [pick([0, 1, 2])]) this.starArc(lane, d);
    } else {
      const lanes = [0, 1, 2].sort(() => Math.random() - 0.5);
      this.place(pick(TALL), lanes[0], d);
      this.place(pick(LOW), lanes[1], d);
      this.starArc(lanes[1], d);
      if (Math.random() < 0.6) this.starLine(lanes[2], d - 3.4, 4);
      else this.place(pick(LOW), lanes[2], d);
    }
    this.nextRow += this.topSpeed * lerp(this.pace.gapEasy, this.pace.gapHard, L) * (0.92 + Math.random() * 0.2);
  }

  // A flight goes above everything, so ordinary obstacles stand below. After it the floor is free
  // for a moment, to land and start running again.
  buildFlight(from) {
    const to = from + this.topSpeed * FLIGHT, step = this.topSpeed;
    this.flights.push({ from, to });
    this.nextRow += step * 1.7;
    this.noStars = true;
    while (this.nextRow < to - step * 0.8) this.buildRow(pick(['mix', 'side', 'wide', 'shelf', 'magic', 'net']));
    this.noStars = false;
    let lane = 1;
    for (let k = 0, d = from + step * 1.3; d < to - step * 0.5; k++, d += 2.4) {
      if (k && k % 7 === 0) lane = lane === 1 ? pick([0, 2]) : 1;
      this.star(lane, d, GLIDE + 1.2 + CLIMB * (0.5 - 0.5 * Math.cos(k * 0.9)));
    }
    this.nextRow = to + step * 4.2;
  }

  buildCourse() {
    while (this.nextRow < Math.min(this.dist + SPAWN_AHEAD, this.goal - 26)) {
      const eta = this.time + (this.nextRow - this.dist) / this.topSpeed;
      const clock = this.ran + (this.nextRow - this.dist) / Math.max(this.usual, 3);
      // Rather a little early than after another long attack, so that he flies every 30 to 40 seconds
      const attackDue = this.attackAt === null && eta > this.nextAttack;
      if (clock > this.nextFlight - (attackDue ? 4 : 0) && this.nextRow + this.topSpeed * (FLIGHT + 4) < this.goal - 26) {
        this.nextFlight = clock + 33 + Math.random() * 2;
        this.buildFlight(this.nextRow - 2);
      } else if (attackDue && this.nextRow < this.goal - this.topSpeed * 14) {
        // Leave a clear stretch for the dragon's fire
        const L = clamp(this.nextRow / this.goal, 0, 1);
        this.attackAt = this.nextRow - 4;
        this.bigFire = this.attacks++ % 2 === 1; // every second time
        this.volleys = this.bigFire ? 1 : L > 0.45 && Math.random() < 0.65 ? 2 : 1;
        this.nextRow += this.topSpeed * ((this.bigFire ? BIG_FIRE.flash + BIG_FIRE.warn : this.pace.warn - L * 0.7) + 4.1 + (this.volleys - 1) * (AGAIN + BURN));
      } else this.buildRow();
    }
    // A carpet of stars leads up to the castle
    if (!this.lastStars && this.dist + SPAWN_AHEAD > this.goal) {
      this.lastStars = true;
      for (const lane of [0, 1, 2]) this.starLine(lane, this.goal - 20, 9, 2);
    }
  }

  /* ---------- the dragon ---------- */

  startAttack() {
    const big = this.bigFire, warn = big ? BIG_FIRE.warn : this.pace.warn - this.level * 0.7;
    this.attack = { t: big ? -BIG_FIRE.flash : 0, big, blocked: new Set(), warn, lanes: this.fireLanes(big), from: this.dragonPos.clone(), more: this.volleys - 1, burned: new Set(), hit: false, facing: false, warned: false, lit: false };
    this.attackAt = null;
    this.audio.roar(1);
    this.stage.shake = 0.7;
    if (big) {
      // Told at once: crossing the arms takes a moment, and an early shield stays up
      this.attack.warned = true;
      this.audio.warning();
      this.voice.say('shield');
      for (const p of this.players) p.shieldRest = 0;
      return;
    }
    // Stars show the way out of the fire
    const safe = [0, 1, 2].filter((l) => !this.attack.lanes.includes(l));
    for (let d = this.dist + 26; d < this.dist + this.topSpeed * (warn + 2); d += 2.2) this.star(safe[Math.floor(d / 11) % safe.length], d);
  }

  // The fire always aims at a player, later along two lanes at once. One lane stays free.
  fireLanes(two = this.level > 0.3 && Math.random() < 0.25 + this.level * 0.5) {
    const { lane } = this.players.find((p) => !p.absent) ?? this.players[0];
    // Someone at the edge finds the middle free, so one step is always enough.
    const others = lane === 1 ? [0, 2] : [2 - lane];
    return two ? [lane, pick(others)].sort() : [lane];
  }

  updateDragon(dt) {
    const D = this.dragon, pos = this.dragonPos, a = this.attack, t = this.t;
    if (this.mode === 'caught' || (this.mode === 'over' && this.ending === 'caught')) { this.dragonCatches(dt); return; }
    let yaw = 0, jaw = 0, fire = 0, effort = 0.4 + (1 - this.gap) * 0.6, look = 0, turn = 0, rear = 0, heat = 0;
    for (const m of this.strips) m.visible = false;
    if (!a) {
      const close = this.mode === 'title' ? 0.55 : 1 - this.gap;
      const goal = new THREE.Vector3(Math.sin(t * 0.7) * 1.3, 3.9 + Math.sin(t * 1.1) * 0.4 - close * 0.6, lerp(17, this.mode === 'title' ? 9.5 : 11.8, close)); // never past the camera
      if (this.mode === 'title') goal.x += 0.4;
      pos.x = damp(pos.x, goal.x, 2, dt); pos.y = damp(pos.y, goal.y, 2, dt); pos.z = damp(pos.z, goal.z, 1.6, dt);
      this.roarT = Math.max(0, (this.roarT ?? 0) - dt);
      jaw = this.roarT > 0 ? 1 : 0.12 + close * 0.2;
      look = -0.08;
      heat = this.roarT > 0 ? 0.55 : 0;
      if (this.mode === 'intro') {
        // He rears up with his wings spread, roars, and throws himself after them
        const T = this.introT;
        rear = T < 1.15 ? 1 : 0;
        effort = T < 1.15 ? 0.2 : 1;
        heat = T < 1.5 ? 0.8 : 0;
        pos.y = damp(pos.y, T < 1.15 ? 5.0 : 3.4, 3.2, dt);
      }
      if (this.roarT > 0.4 && Math.random() < 0.7) {
        const m = D.mouth.getWorldPosition(new THREE.Vector3());
        this.particles.flame(m.x, m.y, m.z, (Math.random() - 0.5) * 2, -1.6, -5, 0.14, 0.4);
      }
    } else {
      a.t += dt;
      if (a.t < 0) a.from.copy(pos);
      const fly = 1.5, warnEnd = fly + a.warn - 1, burn = BURN, home = 1.6;
      const front = new THREE.Vector3((a.lanes.reduce((n, l) => n + laneX(l), 0) / a.lanes.length) * 0.9, 3.1 + Math.sin(t * 2) * 0.2, -20);
      const over = new THREE.Vector3(0, 13.5, 4); // high enough for the chain to clear the camera
      const arc = (p, from, to, k) => {
        const u = 1 - k;
        p.set(0, 0, 0).addScaledVector(from, u * u).addScaledVector(over, 2 * u * k).addScaledVector(to, k * k);
      };
      a.facing = a.t > fly * 0.8 && a.t < warnEnd + burn;
      if (a.t < 0) {
        // Close behind the camera, big in the mirror, drawing breath
        pos.lerp(new THREE.Vector3(0.8, 3.6, 12.4), 1 - Math.exp(-dt * 4));
        // His neck goes back and the fire climbs up his chest and throat while the mirror flashes
        const near = clamp(1 + a.t / BIG_FIRE.flash, 0, 1);
        jaw = 0.35 + near * 0.65;
        rear = near < 0.8 ? 1 : 0.3;
        heat = 0.35 + near * 0.9;
        look = -0.1;
        effort = 0.35;
        fire = near * (0.5 + 0.4 * Math.sin(t * 12));
        const m = D.mouth.getWorldPosition(new THREE.Vector3());
        if (Math.random() < near) this.particles.flame(m.x + (Math.random() - 0.5) * 0.7, m.y - 0.1, m.z - 0.5, (Math.random() - 0.5) * 1.6, 0.9, -1.5, 0.2, 0.35);
      } else if (a.t < fly) {
        const k = smoothstep(a.t / fly, 0, 1);
        arc(pos, a.from, front, k);
        yaw = smoothstep(k, 0.55, 1) * Math.PI;
        effort = 1;
        jaw = 0.8;
      } else if (a.t < warnEnd + burn) {
        pos.lerp(front, 1 - Math.exp(-dt * 6));
        yaw = Math.PI;
        look = -0.32;
        effort = 0.7;
      } else {
        const k = smoothstep((a.t - warnEnd - burn) / home, 0, 1);
        arc(pos, front, new THREE.Vector3(0, 4.4, 15), k);
        yaw = (1 - smoothstep(k, 0.35, 0.9)) * Math.PI;
        effort = 1;
      }
      // Glowing warning along the lane, then the fire itself
      const s0 = 0.75;
      if (a.t > s0 && a.t < warnEnd + burn) {
        if (!a.warned) {
          a.warned = true;
          this.audio.warning();
          this.voice.say('fire');
        }
        const near = clamp((a.t - s0) / (warnEnd - s0), 0, 1);
        a.lanes.forEach((l, i) => {
          const m = this.strips[i];
          m.visible = true;
          m.position.x = laneX(l);
          m.material.map.offset.y = t * 2.2;
          m.material.opacity = clamp((a.t - s0) * 3, 0, 1) * (0.6 + 0.35 * Math.sin(t * (7 + near * 10)));
        });
        jaw = Math.max(jaw, 0.25 + near * 0.45);
        // Drawing breath: back goes the neck, and it snaps forward with the fire
        if (a.t > fly) { rear = near < 0.93 ? near : 0; heat = near; }
      }
      if (a.t > warnEnd && a.t < warnEnd + burn) {
        if (!a.lit) { a.lit = true; this.audio.fire(burn + 0.4); this.stage.shake = 0.8; }
        jaw = 1;
        fire = 1;
        const reach = clamp((a.t - warnEnd) / 0.45, 0, 1);
        const m = D.mouth.getWorldPosition(new THREE.Vector3());
        for (const l of a.lanes) {
          const x = laneX(l), n = a.lanes.length > 1 ? 0.65 : 1, wall = this.shielding(l);
          for (let k = 0; k < 6 * n; k++) this.particles.flame(m.x, m.y, m.z, (x - m.x) * 2 + (Math.random() - 0.5) * 2.4, -m.y * 1.7, 19 + Math.random() * 8, 0.42, 0.6);
          for (let k = 0; k < 9 * n; k++) {
            const z = -19 + Math.random() * (wall ? 16.6 : 21) * reach;
            this.particles.flame(x + (Math.random() - 0.5) * 2, 0.15, z, (Math.random() - 0.5) * 0.8, 2.4 + Math.random() * 2.6, 3, 0.36, 0.55);
          }
          if (wall && reach > 0.75) {
            // The fire bounces off the shield, back to where it came from
            for (let k = 0; k < 4; k++) {
              // From the rim, so that the wizard stays visible
              const turn = Math.random() * Math.PI * 2, sx = wall.x + Math.cos(turn) * 1.25, sy = 1.4 + Math.sin(turn) * 1.15;
              this.particles.emit({ x: sx, y: sy, z: -2, vx: (m.x - sx) * 1.7, vy: (m.y - sy) * 1.7, vz: (m.z + 2) * 1.7, color: pick([OUTFITS[wall.i].spell, 0xffffff, 0xff9a2a]), to: 0xff5a10, size: 0.17, life: 0.62, drag: 0.3, gravity: 0, stick: 0, bright: 1.3 });
            }
            wall.shieldHit = 1;
          }
        }
        if (a.blocked.size && a.t > warnEnd + 0.95) {
          // His own fire tickles his nose
          if (!a.sneezed) { a.sneezed = true; this.roarNow(0.9); this.stage.shake = 0.6; }
          fire = 0.2;
          look = 0.35 + Math.sin(t * 22) * 0.12;
          for (let k = 0; k < 4; k++) this.particles.emit({ x: m.x + (Math.random() - 0.5) * 2, y: m.y + (Math.random() - 0.3) * 2, z: m.z + 0.8, vx: (Math.random() - 0.5) * 7, vy: Math.random() * 5, vz: Math.random() * 3, color: pick(SPARK), size: 0.2, life: 0.7, gravity: 6, stick: 0, bright: 1.7 });
        }
        if (reach > 0.75) {
          for (const p of this.players) {
            if (!a.lanes.includes(p.lane) || Math.abs(p.x - laneX(p.lane)) >= 1.0 || a.burned.has(p.i)) continue;
            if (p.shieldT > 0 && !a.blocked.has(p.i)) { a.blocked.add(p.i); this.protego(p); }
            if (p.safe <= 0 && !this.shielding(p.lane)) { a.burned.add(p.i); a.hit = true; this.bump(p); }
          }
          if (this.mode !== 'run') return;
        }
      }
      if (a.more && a.t > warnEnd + burn) {
        // Once more, somewhere else
        a.more--;
        a.t = Math.max(fly, warnEnd - AGAIN);
        a.lanes = this.fireLanes();
        a.warned = a.lit = false;
        a.burned.clear();
      }
      if (a.t > warnEnd + burn + home) {
        if (!a.hit && !a.blocked.size) this.praise();
        this.attack = null;
        this.nextAttack = this.time + lerp(20, 10, this.level) + Math.random() * 5;
      }
    }
    this.dragon.root.position.copy(pos);
    this.dragon.root.visible = !(this.mode === 'over' && this.ending === 'castle'); // he does not come along to Hogwarts
    this.dragon.root.rotation.set(0, yaw, 0);
    D.update(dt, { effort, jaw, fire, look, turn, rear, heat });
  }

  // Whose shield covers this lane? Two players in one lane share it.
  shielding(lane) { return this.players.find((p) => p.shieldT > 0 && p.lane === lane && Math.abs(p.x - laneX(lane)) < 1); }

  // The shield held against the fire
  protego(p) {
    p.blocks++;
    p.stars += PROTEGO_STARS;
    p.cheer = 0;
    this.gap = this.farthest;
    this.stage.shake = Math.max(this.stage.shake, 0.7);
    this.audio.deflect();
    this.voice.say('protego', { player: p.i });
    this.particles.burst(p.x, 1.5, -1.6, [OUTFITS[p.i].spell, 0xffffff, 0xffd24a], 36, 9, { life: 0.9, gravity: 2, stick: 0 });
    this.fillWand(p, PROTEGO_STARS);
    this.hud();
  }

  // Out of hearts: the dragon swoops over, lands in front on his feet and wing knuckles, roars, and
  // breathes a wall of fire that stops short of the wizard. Then he sits there, breathing smoke,
  // while the child decides to try again.
  dragonCatches(dt) {
    const D = this.dragon, pos = this.dragonPos, T = this.caughtT, k = smoothstep(T / 1.3, 0, 1), u = 1 - k, ground = smoothstep(T, 0.95, 1.4);
    pos.set(0, 0, 0).addScaledVector(this.caughtFrom, u * u).addScaledVector(new THREE.Vector3(3, 9.5, 2), 2 * u * k).addScaledVector(new THREE.Vector3(0, lerp(3.4, STANDS_AT, ground * ground), -10.5), k * k);
    const roaring = T > 1.45 && T < 2.4, burning = T > 2.4 && T < 3.7;
    if (T > 1.35 && !this.caughtLanded) {
      this.caughtLanded = true;
      this.audio.thud();
      this.stage.shake = 1;
      for (const x of [-2.4, -0.9, 0.9, 2.4]) this.particles.burst(x, 0.2, -10, [0xcfc8e0, 0x9d95b5, 0x7d7898], 12, 5, { life: 0.8, gravity: 5, size: 0.2, stick: 0 });
    }
    if (roaring && !this.caughtRoar) { this.caughtRoar = true; this.audio.roar(1); this.stage.shake = 1.1; }
    if (burning && !this.caughtFire) { this.caughtFire = true; this.audio.fire(1.7); this.stage.shake = 0.9; }
    if (burning) {
      const m = D.mouth.getWorldPosition(new THREE.Vector3()), sweep = Math.sin((T - 2.4) * 4.5) * 3.4;
      for (let i = 0; i < 7; i++) this.particles.flame(m.x, m.y, m.z, sweep * 1.6 + (Math.random() - 0.5) * 3, -m.y * 1.9, 9 + Math.random() * 4, 0.42, 0.5);
      for (let i = 0; i < 8; i++) this.particles.flame((Math.random() - 0.5) * 8, 0.15, -3.4 - Math.random() * 2.4, (Math.random() - 0.5) * 0.8, 2 + Math.random() * 3, 0, 0.38, 0.55);
    } else if (T > 4 && Math.random() < dt * 9) {
      const m = D.mouth.getWorldPosition(new THREE.Vector3());
      this.particles.emit({ x: m.x, y: m.y, z: m.z, vx: (Math.random() - 0.5) * 1.2, vy: 1, vz: 1.5, color: pick([0xcfc8e0, 0xa89fc4]), size: 0.1, grow: 1, life: 1.1, gravity: -1.2, stick: 0, bright: 1 });
    }
    D.root.position.copy(pos);
    D.root.rotation.set(0, smoothstep(k, 0.45, 1) * Math.PI, 0);
    // Rears up to roar, drops his head for the fire, and watches curiously afterwards
    D.update(dt, {
      effort: k < 1 ? 1 : 0.5, jaw: roaring || burning ? 1 : 0.1, fire: burning ? 0.8 : 0, ground,
      rear: roaring ? 1 : 0, heat: roaring ? 0.4 + (T - 1.45) : 0, look: burning ? -0.22 : roaring ? 0.05 : -0.12,
    });
    for (const m of this.strips) m.visible = false;
  }

  roarNow(near) { this.roarT = 1.5; this.audio.roar(near); }

  /* ---------- hits and rewards ---------- */

  bump(p, obstacle) {
    p.stumble = 1;
    p.safe = 2.6; // long enough to hear Kak Sihir out
    p.streak = 0;
    this.freeze = 0.12; // the world holds its breath for a moment
    this.audio.stumble();
    this.stage.shake = Math.max(this.stage.shake, 0.5);
    this.particles.burst(p.x, 1, -0.3, CONFETTI, 22, 5);
    if (obstacle) { obstacle.gone = 0.001; this.particles.burst(p.x, 0.8, -0.6, [0xcfc8e0, 0x9d95b5, 0xffd98a], 20, 6); }
    if (this.relaxed) this.gap = Math.max(0.12, this.gap - this.pace.bump);
    else if (!this.loseHeart()) return;
    this.voice.say(this.hearts === 1 ? 'last' : 'stumble');
    this.hud();
  }

  // Returns false when that was the last one.
  loseHeart() {
    this.hearts--;
    this.gap = Math.min(this.gap, DRAGON_AT[this.hearts]);
    this.audio.hurt();
    this.stage.shake = 1.3;
    this.hud();
    if (this.hearts > 0) return true;
    this.freeze = 0.3;
    this.mode = 'caught';
    this.caughtT = 0;
    this.caughtRoar = this.caughtFire = this.caughtLanded = false;
    // During an attack he is in front already
    this.caughtFrom = this.dragonPos.clone();
    this.attack = this.treasure = null;
    this.setStill(false);
    this.stage.mirror.visible = false;
    this.arrows.forEach((x) => { x.visible = false; });
    this.players.forEach((p) => { p.bolt = null; this.events.cue(p.i, null); });
    for (const o of this.obstacles) if (o.d - this.dist < 40) o.gone ||= 0.001;
    this.audio.setChase(0);
    return false;
  }

  // A spell hit something magic
  shatter(p, o) {
    const embers = o.name === 'embers' || o.name === 'fireballs', y = o.spec.kind === 'high' ? 2 : 1, bonus = embers ? 5 : 3, x = touches(o, p.x) ? p.x : laneX(o.lanes[0]), z = this.dist - o.d;
    o.gone = 0.001;
    p.smashed++;
    this.audio.shatter();
    this.stage.shake = Math.max(this.stage.shake, 0.35);
    this.particles.burst(x, y, z, embers ? [0xff9a2a, 0xffd24a, 0x9d95b5] : [0xb87338, 0x7a4a2b, 0xffd98a, OUTFITS[p.i].spell], 46, 9, { size: 0.17, life: 1 });
    this.particles.burst(x, y + 0.4, z, [OUTFITS[p.i].spell, 0xffffff], 20, 6, { gravity: 1 });
    p.stars += bonus;
    this.fillWand(p, bonus);
    this.praise('smash', p.i);
    this.hud();
  }

  cleared(p, o, kind) {
    o.judged.add(p.i);
    this.particles.burst(p.x, p.y + 0.5, -0.2, SPARK, 8, 2.5);
    this.praise(kind, p.i);
  }

  // Praise only when it is over before the next cue has to be heard.
  praise(kind = 'praise', player) {
    const next = this.obstacles.find((o) => !o.gone && o.d > this.dist + 1);
    const within = next ? (next.d - next.spec.len / 2 - this.dist) / Math.max(this.speed, 4) - CUE_LEAD : 9;
    this.voice.say(kind, { player, within });
  }

  fillWand(p, n) {
    this.wand += n;
    if (this.wand >= STARS_PER_SPELL) this.starPower(p);
  }

  // Thirty stars: the dragon is thrown back, and a lost heart returns.
  starPower(p) {
    this.wand = 0;
    if (!this.relaxed) this.hearts = Math.min(HEARTS, this.hearts + 1);
    this.gap = this.farthest;
    p.cheer = 1.3;
    this.audio.spell();
    this.voice.say('push', { gap: 25 });
    this.particles.burst(p.x, 1.8, 0, CONFETTI, 60, 9, { life: 1.3, stick: 0.15 });
    const tip = this.wizards[p.i].wandTip.getWorldPosition(new THREE.Vector3());
    for (let k = 0; k < 40; k++) this.particles.emit({ x: tip.x, y: tip.y, z: tip.z, vx: (Math.random() - 0.5) * 2, vy: 1 + Math.random() * 2, vz: 10 + Math.random() * 14, color: k % 2 ? 0x5dffbe : 0xffe28a, size: 0.13, life: 1, stick: 0, bright: 1.8 });
  }

  collect(p, s) {
    p.stars++;
    p.streak = p.streakT > 0 ? p.streak + 1 : 0;
    p.streakT = 1.2;
    this.audio.star(p.streak);
    this.particles.burst(s.x, s.y, 0, SPARK, 7, 3);
    this.fillWand(p, 1);
    this.hud();
  }

  /* ---------- one step of time ---------- */

  update(dt) {
    if (this.freeze > 0) { this.freeze -= dt; dt *= 0.06; }
    this.t += dt;
    uTime.value = this.t;
    if (this.mode === 'title') this.stepTitle(dt);
    else if (this.mode === 'intro') this.stepIntro(dt);
    else if (this.mode === 'run') this.stepRun(dt);
    else if (this.mode === 'caught') this.stepCaught(dt);
    else if (this.mode === 'over') this.stepOver(dt);
    this.movePlayers(dt);
    this.moveThings(dt);
    this.moveBolts(dt);
    this.updateDragon(dt);
    this.particles.update(dt, this.speed);
    this.moveCamera(dt);
  }

  stepTitle(dt) {
    this.speed = damp(this.speed, 7, 2, dt);
    this.dist += this.speed * dt;
    this.world.update(this.dist, dt);
  }

  stepIntro(dt) {
    this.introT += dt;
    this.speed = damp(this.speed, this.topSpeed * 0.8, 2, dt);
    this.advance(dt);
    this.roarT = this.introT < 1.4 ? 1 : 0;
    this.gap = 0.55;
    if (this.introT > 1.1 && !this.greeted) { this.greeted = true; this.voice.say('go'); }
    if (this.introT > 3.1) {
      this.mode = 'run';
      this.coast = 1.2; // time to notice that running is what moves him
      this.stage.mirror.visible = true;
    }
  }

  // The calm mode can be switched during a run: hearts vanish, or come back full.
  setRelaxed(on) {
    if (on === this.relaxed) return;
    this.relaxed = on;
    this.hearts = on ? 0 : HEARTS;
    this.hud();
  }

  get farthest() { return this.relaxed ? 1 : DRAGON_AT[this.hearts]; }

  setStill(on) { if (this.still !== on) { this.still = on; this.events.still(on); } }

  // He always jogs gently while a player is present. Running on the spot adds speed on top:
  // energy is 0 for somebody who stands still and rises towards 1 as the running gets faster.
  stepRun(dt) {
    if (this.flight) { this.stepFlight(dt); return; }
    const here = this.players.filter((p) => !p.absent);
    const best = Math.max(0, ...here.map((p) => p.energy)), mean = here.reduce((s, p) => s + p.energy, 0) / (here.length || 1);
    const effort = best * 0.6 + mean * 0.4, tripping = Math.max(...this.players.map((p) => p.stumble));
    this.coast = Math.max(0, this.coast - dt);
    // A jump always carries him forward, so jumping from the gentle jog clears what is ahead.
    const present = here.length > 0, running = effort > 0.05;
    const carried = this.coast > 0 || here.some((p) => p.y > 0 || p.duckT > 0), going = present;
    const boost = Math.max(effort, carried ? 0.6 : 0);
    const want = present ? this.topSpeed * (JOG + (1 - JOG) * boost) * (1 - tripping * 0.3) : 0;
    this.speed = damp(this.speed, want, present ? (want > this.speed ? 3.6 : 2.6) : 7, dt);
    if (!present && this.speed < 0.2) this.speed = 0;
    this.time += dt * Math.min(1, this.speed / this.topSpeed);
    if (going) { this.ran += dt; this.usual = damp(this.usual, this.speed, 0.25, dt); }
    this.advance(dt);
    if (this.flights.length && this.dist > this.flights[0].from && !this.attack) { this.takeOff(this.flights.shift()); return; }

    if (running || carried) {
      this.idle = 0;
      this.gap = Math.min(this.farthest, this.gap + dt * 0.022 * Math.max(effort, carried ? 0.6 : 0));
    } else if (present) {
      // The gentle jog keeps him moving, but the dragon slowly comes closer until he runs.
      this.idle += dt;
      this.gap = Math.max(Math.min(this.gap, 0.3), this.gap - dt * 0.02);
      if (this.idle > 6 && !this.attack) this.voice.say('run', { gap: 12 });
    } else {
      // Nobody is in the picture: wait where he is, and waiting never costs a heart.
      this.idle += dt;
      this.gap = Math.max(Math.min(this.gap, 0.3), this.gap - dt * 0.05);
    }
    this.setStill(present && !running && !carried && this.idle > 4);
    if (this.dist >= this.goal) { this.finish('castle'); return; }
    if (this.mode !== 'run') return;
    if (!this.nearSaid && this.goal - this.dist < 95) this.nearSaid = this.voice.say('near');
    this.audio.setChase(this.attack ? 1 : clamp(0.25 + (1 - this.gap) * 0.9, 0, 1));

    if (this.attackAt !== null && this.dist > this.attackAt) this.startAttack();
    this.nextRoar -= dt;
    if (this.nextRoar < 0 && !this.attack) { this.roarNow(0.15 + (1 - this.gap) * 0.7); this.nextRoar = 11 + Math.random() * 9; }
    this.hud();
  }

  /* ---------- the broom ---------- */

  takeOff({ to }) {
    this.flight = { to, t: 0, quiet: 0, landing: false };
    for (const p of this.players) {
      p.glide = p.slide = p.pending = p.over = p.under = null;
      p.duckT = p.shieldT = p.buffer = p.lift = 0;
      this.particles.burst(p.x, 0.6, 0.2, SPARK, 40, 6, { life: 1 });
    }
    this.setStill(false);
    this.audio.takeOff();
    this.voice.say('broom');
    this.stage.shake = Math.max(this.stage.shake, 0.3);
  }

  // Up here nothing can hit him, and he never stops. Flapping brings him higher, to more stars, and faster.
  stepFlight(dt) {
    const f = this.flight, here = this.players.filter((p) => !p.absent), flap = Math.max(0, ...here.map((p) => p.flap));
    f.t += dt;
    f.quiet = flap > 0.3 ? 0 : f.quiet + dt;
    this.idle = 0;
    this.gap = Math.min(this.farthest, this.gap + dt * 0.05);
    this.speed = damp(this.speed, this.topSpeed * (0.74 + 0.3 * flap), 2.4, dt);
    this.time += dt * Math.min(1, this.speed / this.topSpeed);
    this.ran += dt;
    this.advance(dt);
    this.audio.setChase(0.35);
    if (!f.landing && f.t > 4.2 && f.quiet > 1.6) this.voice.say('flap', { gap: 6 });
    if (!f.landing && this.dist > f.to) {
      f.landing = true;
      this.audio.touchDown();
      this.voice.say('land');
    }
    if (f.landing && this.players.every((p) => p.y === 0)) {
      this.flight = null;
      this.coast = 1.6; // time to notice that running is what counts again
    }
    this.hud();
  }

  stepCaught(dt) {
    const before = this.caughtT;
    this.caughtT += dt;
    this.speed = damp(this.speed, 0, 5, dt);
    this.advance(dt);
    for (const p of this.players) p.safe = 1;
    if (before < 3.4 && this.caughtT >= 3.4) this.voice.say('caught');
    if (this.caughtT > 4.4) this.finish('caught');
  }

  stepOver(dt) {
    const castle = this.ending === 'castle';
    if (this.ending === 'caught') { this.caughtT += dt; this.speed = 0; this.world.update(this.dist, dt); return; }
    this.speed = damp(this.speed, castle ? 0 : 4, castle ? 1.8 : 1.4, dt);
    this.dist += this.speed * dt;
    this.world.update(this.dist, dt);
    this.gap = 1;
    if (castle) {
      // Fireworks over the towers
      if (Math.random() < dt * 4) this.particles.burst(-16 + Math.random() * 36, 9 + Math.random() * 20, -15 - Math.random() * 8, pick([CONFETTI, SPARK]), 40, 13, { life: 1.6, size: 0.3, gravity: 5, stick: 0, bright: 1.7 });
      this.arrivedT += dt;
    } else if (Math.random() < dt * 5) this.particles.burst((Math.random() - 0.5) * 6, 3 + Math.random() * 2, 1 + Math.random() * 4, CONFETTI, 16, 4, { life: 1.6 });
  }

  advance(dt) {
    this.dist += this.speed * dt;
    this.buildCourse();
    const zone = this.world.update(this.dist, dt);
    if (zone && this.mode === 'run' && !this.attack) this.events.zone?.(zone.name);
  }

  movePlayers(dt) {
    this.flyK = damp(this.flyK, this.flight && !(this.flight.landing && this.players[0].y < 0.8) ? 1 : 0, 6, dt);
    if (this.flyK < 0.01) this.flyK = 0;
    const together = this.count === 2 && this.players[0].lane === this.players[1].lane;
    for (const p of this.players) {
      p.laneSince += dt;
      p.stumble = Math.max(0, p.stumble - dt * 0.95);
      p.safe = p.absent ? 1 : Math.max(0, p.safe - dt);
      p.cheer = this.mode === 'over' && this.ending !== 'caught' ? 1 : Math.max(0, p.cheer - dt);
      p.streakT -= dt;
      p.cast = Math.max(0, p.cast - dt * 2.4);
      this.moveDuck(p, dt);
      this.moveShield(p, dt);
      if (p.tap > 0) { p.tap -= dt; p.flap = Math.max(p.flap, 0.9); }
      p.lift = damp(p.lift, this.flight ? p.flap : 0, 2.2, dt);
      if (p.charge < 1) { p.charge = Math.min(1, p.charge + dt / SPELL_REST); if (p.charge === 1) this.hud(); }
      // Knocked over, he sits until the dragon has finished showing off
      const floored = this.caughtT < 6 && (this.mode === 'caught' || (this.mode === 'over' && this.ending === 'caught'));
      p.down = damp(p.down, floored ? 1 : 0, floored ? 9 : 3, dt);
      if (p.down < 0.01) p.down = 0;
      const goal = laneX(p.lane) + (together ? this.homeX(p.i) : 0);
      const before = p.x;
      p.x = damp(p.x, goal, 9.5, dt);
      const sideways = clamp((p.x - before) / Math.max(dt, 0.001) / 9, -1, 1);
      if (this.flight) {
        const { landing } = this.flight, was = p.y;
        p.y = damp(p.y, landing ? 0 : GLIDE + CLIMB * p.lift + Math.sin(this.t * 2.1 + p.i) * 0.14, landing ? 3.2 : 2.6, dt);
        if (landing && p.y < 0.07) p.y = 0;
        p.vy = p.y ? (p.y - was) / Math.max(dt, 0.001) * 0.4 : 0;
        if (p.y && Math.random() < dt * 22) this.particles.emit({ x: p.x + (Math.random() - 0.5) * 0.7, y: p.y + 0.35, z: 2, vx: (Math.random() - 0.5) * 1.4, vy: -0.5 - Math.random(), vz: 2, color: pick([OUTFITS[p.i].spell, 0xfff0b8]), size: 0.07, life: 0.7, gravity: 1.5, stick: 0.1, bright: 1.2 });
      } else if (p.y > 0 || p.vy > 0) {
        p.vy -= GRAVITY * dt;
        p.y += p.vy * dt;
        // Float a little longer rather than land on something
        if (p.vy < 0 && p.y < 0.95 && (this.gliding(p) || this.lowUnder(p))) { p.y = Math.max(p.y, 0.7); p.vy = -0.3; }
        if (p.y <= 0) {
          p.y = 0;
          p.vy = 0;
          if (this.playing) this.audio.land();
          if (p.buffer > 0) { p.jumps++; this.leap(p); }
        }
      }
      p.buffer -= dt;
      const w = this.wizards[p.i], blink = p.stumble > 0.01 && !p.absent;
      w.root.position.x = p.x;
      w.update(dt, {
        speed: this.mode === 'title' ? 0.75 : clamp(this.speed / this.topSpeed, this.speed < 1.5 ? 0 : 0.15, 1.15), y: p.y, vy: p.vy, sideways,
        stumble: blink ? p.stumble : 0, shield: this.mode === 'caught' || this.ending === 'caught' ? 0 : clamp(p.safe * 2, 0, 1), cheer: Math.min(1, p.cheer * 2), cast: p.cast, down: p.down,
        low: p.low, guard: p.shieldK, fly: this.flyK, flap: p.lift,
      });
      // At the castle the wizards turn round to wave
      w.root.rotation.y = damp(w.root.rotation.y, this.mode === 'over' && this.ending === 'castle' ? Math.PI : 0, 4, dt);
      if (this.playing && p.y === 0 && Math.random() < dt * this.speed * 1.2) {
        this.particles.emit({ x: p.x + (Math.random() - 0.5) * 0.4, y: 0.06, z: 0.3, vy: 0.7, vx: (Math.random() - 0.5), color: 0xb9b2d0, size: 0.07, life: 0.4, bright: 0.8 });
      }
    }
  }

  moveDuck(p, dt) {
    if (p.slide && (p.slide.gone || p.slide.judged.has(p.i) || !covers(p.slide, p.lane))) p.slide = null;
    if (p.duckT > 0) {
      p.duckFor += dt;
      p.duckT -= dt;
      if (p.slide || (p.crouch && p.duckFor < DUCK_LONGEST)) p.duckT = Math.max(p.duckT, 0.12);
    }
    p.low = damp(p.low, p.duckT > 0 ? 1 : 0, p.duckT > 0 ? 16 : 9, dt);
    if (p.low < 0.01) p.low = 0;
  }

  moveShield(p, dt) {
    const a = this.attack;
    p.shieldRest = Math.max(0, p.shieldRest - dt);
    if (p.shieldT > 0) {
      p.shieldFor += dt;
      p.shieldT -= dt;
      // It lasts as long as the arms stay crossed, and until a fire that was announced is over
      const awaited = a?.warned && a.t < a.warn + 0.5 + BURN;
      if (awaited || (p.guarding && p.shieldFor < SHIELD_LONGEST)) p.shieldT = Math.max(p.shieldT, 0.3);
      if (p.shieldT <= 0) { p.shieldT = 0; p.shieldRest = SHIELD_REST; }
    }
    p.shieldK = damp(p.shieldK, p.shieldT > 0 ? 1 : 0, 11, dt);
    p.shieldHit = Math.max(0, p.shieldHit - dt * 4);
    const m = this.shields[p.i], { wall, lines } = m.userData;
    m.visible = p.shieldK > 0.02 && this.mode !== 'caught';
    if (!m.visible) return;
    m.position.set(p.x, 1.35 + p.y, -1.35);
    m.scale.setScalar(p.shieldK * (1 + Math.sin(this.t * 5) * 0.02 + p.shieldHit * 0.1));
    m.rotation.z = Math.sin(this.t * 0.9) * 0.12;
    wall.material.opacity = 0.09 + p.shieldHit * 0.1;
    lines.material.opacity = 0.16 + p.shieldHit * 0.2;
  }

  gliding(p) {
    const o = p.glide;
    if (o && (o.gone || o.judged.has(p.i) || !covers(o, p.lane))) p.glide = null;
    return Boolean(p.glide);
  }

  lowUnder(p) {
    return this.obstacles.some((o) => o.spec.kind === 'low' && !o.gone && covers(o, p.lane) && Math.abs(o.d - this.dist) < o.spec.len / 2 + 0.7);
  }

  moveThings(dt) {
    /* obstacles */
    for (const o of this.obstacles) {
      const rel = o.d - this.dist;
      o.obj.position.z = -rel;
      if (o.gone) {
        o.gone += dt;
        o.obj.scale.setScalar(Math.max(0.001, 1 - o.gone * 5));
        o.obj.visible = o.gone < 0.2; // its glow does not shrink along
      }
      if (this.mode !== 'run' || o.gone) continue;
      // High above on a broom: whatever passes below is simply behind him
      if (this.flight) { if (rel < 1) for (const p of this.players) o.judged.add(p.i); continue; }
      for (const p of this.players) {
        if (o.judged.has(p.i)) continue;
        const reach = o.spec.len / 2;
        const inLane = touches(o, p.x);
        if (rel < reach + 0.2 && rel > -reach) {
          if (!inLane || p.safe > 0) continue;
          if (o.spec.kind === 'low' && p.y > 0.3) { p.over = o; continue; }
          if (o.spec.kind === 'high' && (p.duckT > 0 || p.under === o)) { p.under = o; continue; }
          // A short grace period makes up for camera delay and little legs
          if (o.spec.kind !== 'tall' && !p.pending) { p.pending = { o, t: o.spec.kind === 'low' ? 0.17 : 0.22 }; continue; }
          if (o.spec.kind === 'tall') { o.judged.add(p.i); this.bump(p, o); }
        } else if (rel <= -reach) {
          if (p.over === o) { p.over = null; this.cleared(p, o, 'high'); }
          else if (p.under === o) { p.under = null; p.ducks++; this.cleared(p, o, 'praise'); }
          else {
            o.judged.add(p.i);
            if (p.laneSince < 1.6 && covers(o, p.prevLane) && !p.pending && p.safe <= 0) this.cleared(p, o, 'praise');
          }
        }
      }
    }
    for (const p of this.players) {
      if (!p.pending) continue;
      p.pending.t -= dt;
      if (p.pending.t > 0) continue;
      const { o } = p.pending;
      p.pending = null;
      if (o.gone || p.safe > 0) continue;
      o.judged.add(p.i);
      if (touches(o, p.x) && (o.spec.kind === 'low' ? p.y < 0.3 : p.duckT <= 0)) this.bump(p, o);
    }
    while (this.obstacles.length && this.obstacles[0].d < this.dist - 22) this.props.give(this.obstacles.shift().obj);

    /* stars */
    const m = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), v = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1);
    this.stars = this.stars.filter((s) => {
      const rel = s.d - this.dist;
      if (this.playing) {
        for (const p of this.players) {
          if (Math.abs(rel) < 0.95 && Math.abs(p.x - s.x) < 1.25 && Math.abs(p.y + 0.95 - s.y) < 1.35) { this.collect(p, s); return false; }
        }
      }
      return rel > -9;
    });
    this.stars.forEach((s, i) => m.compose(v.set(s.x, s.y + Math.sin(this.t * 3 + s.spin) * 0.08, -(s.d - this.dist)), q.setFromEuler(e.set(0, this.t * 2.6 + s.spin, 0)), one) && this.starMesh.setMatrixAt(i, m));
    this.starMesh.count = this.stars.length;
    this.starMesh.instanceMatrix.needsUpdate = true;

    /* winged golden ball */
    if (this.mode === 'run' && !this.treasure && this.time > this.nextTreasure && !this.attack && !this.flight) {
      this.treasure = { d: this.dist + 62, lane: pick([0, 1, 2]), x: 0, t: 0 };
      this.treasure.x = laneX(this.treasure.lane);
    }
    const b = this.treasure;
    this.ball.visible = Boolean(b);
    if (b) {
      b.t += dt;
      b.d += this.speed * dt * 0.42; // it flies away, just slowly enough to catch
      const rel = b.d - this.dist;
      if (rel > 16 && b.t % 2.4 < dt) b.lane = clamp(b.lane + pick([-1, 1]), 0, 2);
      b.x = damp(b.x, laneX(b.lane), 3, dt);
      this.ball.position.set(b.x + Math.sin(b.t * 5) * 0.12, 1.35 + Math.sin(b.t * 3.4) * 0.25, -rel);
      this.ball.rotation.y = Math.sin(b.t * 2) * 0.4;
      this.ball.userData.wings.forEach((w, i) => { w.rotation.z = (i ? 1 : -1) * Math.sin(b.t * 34) * 0.75; });
      if (Math.random() < 0.5) this.particles.emit({ x: this.ball.position.x, y: this.ball.position.y, z: -rel, color: 0xffd860, size: 0.05, life: 0.6, gravity: 1, bright: 1.7 });
      const catcher = this.playing && this.players.find((p) => Math.abs(rel) < 1.2 && Math.abs(p.x - b.x) < 1.6 && p.y < 2.2);
      if (catcher) {
        catcher.treasures++;
        this.audio.treasure();
        this.praise('praise', catcher.i);
        this.particles.burst(b.x, 1.5, 0, SPARK, 46, 7, { life: 1.1 });
        catcher.cheer = 1;
        this.fillWand(catcher, 5);
        this.hud();
      }
      if (catcher || rel < -6) { this.treasure = null; this.nextTreasure = this.time + 20 + Math.random() * 12; }
    }
    this.updateArrows(dt);
  }

  moveBolts(dt) {
    for (const p of this.players) {
      const b = p.bolt, mesh = this.bolts[p.i];
      mesh.visible = Boolean(b);
      if (!b) continue;
      const before = b.rel;
      b.rel += SPELL_SPEED * dt;
      const front = this.dragonPos;
      if (b.dragon && this.attack?.facing) {
        // Up into the dragon's face. He only sneezes, but it is worth three stars.
        const k = clamp(b.rel / 20, 0, 1);
        mesh.position.set(lerp(b.x, front.x, k), lerp(b.y, front.y + 0.6, k * k), -b.rel);
        if (b.rel > 20) {
          this.particles.burst(front.x, front.y + 0.6, front.z + 3, [OUTFITS[p.i].spell, 0xffffff, 0xffd24a], 40, 8, { gravity: 2 });
          this.audio.shatter();
          p.stars += 3;
          p.bolt = null;
          this.fillWand(p, 3);
          this.hud();
          continue;
        }
      } else {
        b.x = damp(b.x, laneX(b.lane), 6, dt);
        b.y = damp(b.y, 1.15, 5, dt);
        mesh.position.set(b.x, b.y, -b.rel);
        const hit = this.obstacles.find((o) => !o.gone && covers(o, b.lane) && (o.spec.magic || o.spec.kind === 'tall')
          && o.d - this.dist + o.spec.len / 2 > before && o.d - this.dist - o.spec.len / 2 < b.rel);
        if (hit?.spec.magic) this.shatter(p, hit);
        else if (hit) { this.particles.burst(b.x, b.y, -b.rel, [OUTFITS[p.i].spell, 0xffffff], 16, 4); this.audio.fizzle(); }
        if (hit || b.rel > SPELL_RANGE) { p.bolt = null; continue; }
      }
      mesh.rotation.z += dt * 14;
      const { x, y, z } = mesh.position;
      for (let k = 0; k < 3; k++) this.particles.emit({ x: x + (Math.random() - 0.5) * 0.3, y: y + (Math.random() - 0.5) * 0.3, z: z + Math.random() * 0.7, vy: 0.4, color: k ? OUTFITS[p.i].spell : 0xffffff, size: 0.12, life: 0.45, stick: 0.3, bright: 1.7 });
    }
  }

  // What this player has to do next, if anything: { move, key, left (seconds) }
  nextMove(p) {
    if (this.mode !== 'run' || p.absent) return null;
    const speed = Math.max(this.speed, 3), a = this.attack, f = this.flight;
    if (f) return !f.landing && p.flap <= 0.3 && (f.t < 3 || f.quiet > 1.2) ? { move: FLAP, key: f, left: 9 } : null;
    if (a?.big && a.t < a.warn + 0.5 + BURN && p.shieldT <= 0 && !a.blocked.has(p.i) && !a.burned.has(p.i) && (!a.lit || a.lanes.includes(p.lane))) return { move: SHIELD, key: a, left: 9 };
    if (p.y > 0.4) return null;
    const near = (o) => (o.d - o.spec.len / 2 - this.dist) / speed, lead = (o) => (o.spec.span === 2 ? LOOK_AHEAD : o.spec.kind === 'high' ? DUCK_LEAD : CUE_LEAD);
    const from = this.attack ? Infinity : this.flights[0]?.from ?? Infinity; // he flies over what comes after
    const ahead = this.obstacles.filter((o) => !o.gone && o.d < from && o !== p.slide && o !== p.under && !o.judged.has(p.i) && near(o) > -0.05 && near(o) < lead(o)
      && near(o) >= p.safe); // whatever comes while he is still protected cannot hurt him
    const blocks = (lane, kind) => ahead.find((o) => (!kind || o.spec.kind === kind) && covers(o, lane));
    const fire = a?.warned && a.facing ? a.lanes : [];
    const sideStep = () => {
      // The nearest lane that is free, else one with something low
      const lanes = [0, 1, 2].filter((l) => l !== p.lane && !fire.includes(l)).sort((l, m) => Math.abs(l - p.lane) - Math.abs(m - p.lane) || (p.i ? m - l : l - m));
      return (lanes.find((l) => !blocks(l)) ?? lanes.find((l) => !blocks(l, 'tall')) ?? lanes[0]) < p.lane ? LEFT : RIGHT;
    };
    if (fire.includes(p.lane) && p.safe <= 0 && p.shieldT <= 0 && !a.burned.has(p.i)) return { move: sideStep(), key: a.lanes, left: 9 };
    const o = blocks(p.lane, 'tall') ?? blocks(p.lane);
    if (o?.spec.kind === 'high' && ![o, p.slide, p.under].includes(this.nextIn(p))) return null; // something closer comes first
    if (o) return { move: { tall: sideStep, low: () => JUMP, high: () => DUCK }[o.spec.kind](), key: o, left: near(o) };
    // Enchanted crates further away: time to cast, and still time to step aside if that fails
    if (p.charge < 1 || p.bolt) return null;
    const next = this.obstacles.find((x) => !x.gone && !x.judged.has(p.i) && covers(x, p.lane) && near(x) > 0);
    return next?.name === 'crates' && near(next) < SPELL_LEAD ? { move: SPELL, key: next, left: near(next) } : null;
  }

  // Shows and says each player's next move, for children who cannot read yet.
  updateArrows() {
    const cues = this.players.map((p) => this.nextMove(p));
    this.players.forEach((p, i) => {
      const cue = cues[i], arrow = this.arrows[i], turn = cue?.move ?? null;
      if (p.cue !== turn) { p.cue = turn; this.events.cue(i, turn === null ? null : MOVE[turn]); }
      arrow.visible = turn !== null && (turn < SPELL || turn === DUCK);
      if (!arrow.visible) return;
      const pulse = Math.sin(this.t * 11), aside = turn === LEFT || turn === RIGHT;
      // Beside the wizard, never in front of the thing he has to look at
      const side = aside ? -turn : this.count === 2 && !p.i ? -1 : 1;
      arrow.position.set(p.x + side * (1.15 + (aside ? pulse * 0.13 : 0)), (aside ? 1.35 : 1.35 + pulse * 0.16) + p.y, 0.4);
      arrow.rotation.z = turn === DUCK ? Math.PI : (turn * Math.PI) / 2;
      arrow.scale.setScalar(0.85);
    });
    // Aloud, each cue once. With two players only a move that is right for both of them:
    // jumping, ducking and casting never hurt, but "to the left" must be true for everyone.
    const lead = cues.findIndex(Boolean);
    if (lead < 0) return;
    const { move, key, left } = cues[lead], { lane } = this.players[lead];
    const forAll = this.players.every((p, i) => p.absent || cues[i]?.move === move || ([JUMP, SPELL, DUCK].includes(move) && !cues[i]));
    // The big fire and the broom have lines of their own
    if (move === SHIELD || move === FLAP) return;
    if (!forAll || left < CUE_LATEST || (this.told?.key === key && this.told.move === move && this.told.lane === lane)) return;
    if (this.voice.say(MOVE[move], { within: move === DUCK ? left + 1.1 : Infinity })) this.told = { key, move, lane };
  }

  moveCamera(dt) {
    const { camera, camTarget, mirrorCam } = this.stage;
    const here = this.players, px = here.reduce((s, p) => s + p.x, 0) / here.length, py = Math.max(...here.map((p) => p.y));
    // On the broom the camera rises along, still behind his back
    const up = this.flyK * smoothstep(py, 0, 1.5);
    const chase = [new THREE.Vector3(px * 0.6, 4.85 + py * lerp(0.12, 0.6, up), 7.2), new THREE.Vector3(px * 0.72, 1.2 + py * lerp(0.1, 0.72, up), -6)];
    // Seen from the front, screen left is world +x; the shift leaves room for the title banner.
    const shift = this.mode === 'title' ? 1.55 : 0;
    const front = [new THREE.Vector3(shift + Math.sin(this.t * 0.3) * 0.25, 1.75, -5.4), new THREE.Vector3(shift, 1.85, 4)];
    if (this.mode === 'over' && this.ending === 'castle') {
      // First all of Hogwarts, with the wizards running up to its gate. Then low and to one side: they
      // wave on the right, the great tower rises above them, and the banner hangs left.
      // On an upright phone the banner fills the top, so there they wave below it.
      const wide = this.arrivedT < 3, tall = camera.aspect < 0.8, k = 1 - Math.exp(-dt * (wide ? 1.5 : 1.3));
      camera.position.lerp(wide ? new THREE.Vector3(-3.3, 3.8, 18) : tall ? new THREE.Vector3(0, 2.2, 8 + 3 * this.players.length) : new THREE.Vector3(-2.7, 1.15, 6.6), k);
      camTarget.lerp(wide ? new THREE.Vector3(-3.3, 12.0, -20) : tall ? new THREE.Vector3(0, 6.1 + 1.9 * this.players.length, -8) : new THREE.Vector3(-2.7, 5.7, -8), k);
    } else if (this.mode === 'caught' || (this.mode === 'over' && this.ending === 'caught')) {
      // Low behind the wizard on the floor, looking up at the dragon. The banner needs the left side.
      const k = 1 - Math.exp(-dt * 2.6), x = px * 0.5 - (this.mode === 'over' ? 2.4 : 0);
      camera.position.lerp(new THREE.Vector3(x, 3.3, 8.2), k);
      camTarget.lerp(new THREE.Vector3(x, 1.7, -8), k);
    } else if (this.mode === 'title' || this.mode === 'over') {
      const k = 1 - Math.exp(-dt * 2.2);
      if (this.view.k === 0 && this.mode === 'title') { camera.position.copy(front[0]); camTarget.copy(front[1]); this.view.k = 1; }
      camera.position.lerp(front[0], k);
      camTarget.lerp(front[1], k);
    } else if (this.mode === 'intro') {
      const k = smoothstep((this.introT - 1.25) / 1.7, 0, 1), a = Math.PI * (1 - k);
      camera.position.set(Math.sin(a) * 4.2, lerp(1.7, 4.85, k), k < 0.5 ? Math.cos(a) * 5.4 : Math.cos(a) * 7.2);
      camTarget.set(0, lerp(1.85, 1.2, k), lerp(4, -6, smoothstep(k, 0.25, 1)));
      camTarget.x = -Math.sin(a) * 1.5;
    } else {
      camera.position.x = damp(camera.position.x, chase[0].x, 5, dt);
      camera.position.y = damp(camera.position.y, chase[0].y, 5, dt);
      camera.position.z = damp(camera.position.z, chase[0].z, 5, dt);
      camTarget.lerp(chase[1], 1 - Math.exp(-dt * 6));
    }
    // A little to one side, so the wizard does not hide the dragon
    mirrorCam.position.set(px + 1.5, 2.9 + py * up * 0.35, -4.4);
    // The mirror leans in when he draws breath for a big fire
    const alarm = this.attack?.big ? 1 - smoothstep(this.attack.t, 0.5, 1.3) : 0;
    this.lean = damp(this.lean ?? 0, this.attack?.t < 0 ? alarm : 0, 5, dt);
    mirrorCam.fov = 46 - this.lean * 17;
    mirrorCam.updateProjectionMatrix();
    mirrorCam.lookAt(px * 0.4 + 0.5 + this.lean * 0.4, 2.75 + this.lean * 2.1, 8);
    this.stage.warm.position.set(px, 4.6, -1.5);
    // On the last stretch the dragon has given up. The mirror draws aside, and there is Hogwarts.
    this.stage.liftMirror(this.mode === 'run' && this.goal - this.dist < 88 && !this.attack ? 1 : 0, dt);
    this.stage.setMirrorDanger(this.attack ? 0.3 : clamp((0.55 - this.gap) * 2.2, 0, 1), this.t, alarm);
    this.world.sky.position.set(camera.position.x, 0, camera.position.z);
    this.world.far.position.x = camera.position.x * 0.9;
  }
}
