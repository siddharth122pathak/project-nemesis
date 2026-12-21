'use strict';
// Nemesis learner: what a bot learns about each human opponent DURING a match.
//
// It watches the player's coordinates every tick (speed, sprinting, sliding, jumping, weapon
// switches, strafe reversals, where they travel) and every fight (who killed whom, how quickly,
// from where, at what range, with which weapons). From that it updates, while the match runs:
//   1. a heat map of where this player travels        (every 1 s)
//   2. a danger map of where this player kills from    (after every bot death)
//   3. which fight plan works against this player      (every 1.5 s of a fight, and after every kill or death)
//   4. an expertise estimate: beginner / average / expert (every 5 s)
// Nothing is trained ahead of time here; the bot starts each match knowing nothing about the player.

const HEAT_CELL = 4;   // meters per heat/danger cell
const HEAT_HALF_LIFE_S = 150;
const HORIZONS = [2, 4, 8];   // seconds ahead for the learned routes
const DANGER_HALF_LIFE_S = 300;

// Fight plans the bot chooses between: preferred range x approach.
const RANGES = { close: [3, 9], mid: [9, 20], long: [20, 34] };
const PLANS = [];
for (const range of Object.keys(RANGES)) for (const approach of ['push', 'hold', 'flank']) PLANS.push({ id: `${range}-${approach}`, range, approach });
const WEAPON_FOR_RANGE = { close: 2, mid: 1, long: 3 };   // shotgun, rifle, sniper
const SHORT_WEAPONS = new Set([2, 4]);                     // shotgun, deagle

// Bot behavior per expertise level: how a beginner, average, or expert human plays.
const PROFILES = {
  beginner: { reaction: 0.45, aimNoise: 1.6, cooldownMul: 1.3, approaches: ['push', 'hold'], slide: 0, jump: 0, preaim: false, switchWeapons: false, turn: 450,
    kit: { frag: 0.3, flash: 0, punish: 0, wall: 0, slide: 0, cook: false, dodge: 0.4, topUp: false } },
  average:  { reaction: 0.32, aimNoise: 1.0, cooldownMul: 1.0, approaches: ['push', 'hold', 'flank'], slide: 0.35, jump: 0.08, preaim: true, switchWeapons: true, turn: 800,
    kit: { frag: 0.8, flash: 0.6, punish: 0.6, wall: 0.5, slide: 1, cook: false, dodge: 0.75, topUp: true } },
  expert:   { reaction: 0.24, aimNoise: 0.8, cooldownMul: 0.9, approaches: ['push', 'hold', 'flank'], slide: 0.7, jump: 0.2, preaim: true, switchWeapons: true, turn: 1400,
    kit: { frag: 1, flash: 1, punish: 1, wall: 1, slide: 1, cook: true, dodge: 0.95, topUp: true } },
};
const LEVELS = ['beginner', 'average', 'expert'];

const ema = (prev, x, a) => (prev === null || prev === undefined ? x : prev + a * (x - prev));
const clamp01 = (x) => Math.max(0, Math.min(1, x));
const key = (x, y, z) => `${Math.floor(x / HEAT_CELL)},${Math.floor(z / HEAT_CELL)},${Math.round((y || 0) / 2.5)}`;
const cellCenter = (k) => { const [i, j, l] = k.split(',').map(Number); return [(i + 0.5) * HEAT_CELL, l * 2.5, (j + 0.5) * HEAT_CELL]; };

function gaussian(rand) {
  const u = rand() || 1e-9, v = rand();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

class DecayMap {
  constructor(halfLife) { this.m = new Map(); this.k = Math.log(2) / halfLife; this.t = 0; }
  _decay(now) {
    const dt = (now - this.t) / 1000;
    if (dt <= 0) return;
    const f = Math.exp(-this.k * dt);
    for (const [k, v] of this.m) { const nv = v * f; if (nv < 0.01) this.m.delete(k); else this.m.set(k, nv); }
    this.t = now;
  }
  add(x, y, z, w, now) { this._decay(now); const k = key(x, y, z); this.m.set(k, (this.m.get(k) || 0) + w); }
  at(x, y, z) { return this.m.get(key(x, y, z)) || 0; }
  // strongest cells as [x, y, z, weight]
  top(n) { return [...this.m.entries()].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => [...cellCenter(k), v]); }
  total() { let s = 0; for (const v of this.m.values()) s += v; return s; }
  sample(rand) {
    const tot = this.total();
    if (tot <= 0) return null;
    let r = rand() * tot;
    for (const [k, v] of this.m) { r -= v; if (r <= 0) return cellCenter(k); }
    return null;
  }
}

// Thompson-sampling bandit over fight plans, per context (player holding a short- or long-range weapon).
// The range (close/mid/long) and the approach (push/hold/flank) are learned separately: every fight
// teaches both, so it finds what works in about a third of the fights a 9-way choice would need.
class PlanBandit {
  constructor() { this.stats = { short: new Map(), long: new Map() }; }
  _s(ctx, id) { const m = this.stats[ctx]; if (!m.has(id)) m.set(id, { n: 0, mean: 0 }); return m.get(id); }
  _pick(ctx, ids, rand) {
    let best = null, bestV = -Infinity;
    for (const id of ids) {
      const s = this._s(ctx, id);
      const v = s.mean + gaussian(rand) * 0.5 / Math.sqrt(1 + s.n);
      if (v > bestV) { bestV = v; best = id; }
    }
    return best;
  }
  choose(ctx, allowed, rand) {
    const range = this._pick(ctx, Object.keys(RANGES).map((r) => 'r:' + r), rand).slice(2);
    const approach = this._pick(ctx, allowed.map((a) => 'a:' + a), rand).slice(2);
    return PLANS.find((p) => p.range === range && p.approach === approach);
  }
  update(ctx, id, reward, weight = 1) {
    const p = PLANS.find((q) => q.id === id);
    for (const k of [id, 'r:' + p.range, 'a:' + p.approach]) {
      const s = this._s(ctx, k);
      s.n += weight;
      s.mean += (weight * (reward - s.mean)) / s.n;
    }
  }
  table(ctx) { return PLANS.map((p) => { const s = this._s(ctx, p.id); return { id: p.id, n: +s.n.toFixed(2), value: +s.mean.toFixed(3) }; }); }
}

class OpponentModel {
  constructor(id, now) {
    this.id = id;
    this.start = now;
    this.heat = new Map();     // per map
    this.danger = new Map();   // per map: where the bot died (avoid)
    this.threats = new Map();  // per map: where the player was when it killed the bot (pre-aim these)
    this.bandit = new PlanBandit();
    // movement habits (exponential moving averages, per second)
    this.speed = null; this.sprintFrac = null; this.slidesPerMin = null; this.jumpsPerMin = null;
    this.switchesPerMin = null; this.reversalsPerSec = null;
    this._acc = { t: 0, dist: 0, sprint: 0, slides: 0, jumps: 0, switches: 0, reversals: 0, ticks: 0, fightT: 0 };
    this._last = null; this._lastFlags = {}; this._lastW = null; this._latSign = 0;
    // fights
    this.botKills = 0; this.playerKills = 0;          // bot killed player / player killed bot
    this.botTtk = []; this.playerTtk = [];            // seconds from first sight to the kill
    this.playerKillRanges = []; this.weaponUse = {};  // what the player kills with, and at what range
    this.damageToBots = 0; this.engagedSeconds = 0;
    this.lessons = [];
    this.skillScore = null; this.level = 'average'; this.confidence = 0; this._skillAt = 0;
    this.fightLog = [];   // [winner 'bot'|'player', bot difficulty used] for each finished fight
    this.shots = 0; this.hits = 0; this.reactions = []; this.fightStart = 0; this.fightShot = false;   // aim skill
    // how good the path prediction is: every second it predicts where the player would be now from 4 s ago
    this.predTests = 0; this.predHit = null; this.predErr = null; this._trail = [];
    this.ambushWins = 0; this.ambushLosses = 0;
    this.still = new Map();   // per map: where this player stands still, and which way they face there
  }

  // trust the path prediction enough to wait for the player at the predicted spot
  predConfident() { return this.predTests >= 8 && this.predHit >= 0.35; }
  // keep ambushing this player only while ambushes win (the first few are tries)
  ambushWorks() { const n = this.ambushWins + this.ambushLosses; return n < 3 || (this.ambushWins + 1) / (n + 2) >= 0.45; }

  // a new match against a player we have met before: keep habits, maps, plans and skill; reset per-match state
  resume(id, now) {
    this.id = id;
    this._last = null; this._lastFlags = {}; this._lastW = null; this._latSign = 0; this._trail = []; this._prevSec = null;
    this._acc = { t: 0, dist: 0, sprint: 0, slides: 0, jumps: 0, switches: 0, reversals: 0, ticks: 0, fightT: 0 };
    this.start = now - 60000;   // treat as already observed for a minute (confidence carries over)
  }

  recordFight(winner, botLevel) { this.fightLog.push([winner, botLevel || 'average']); }

  // which way this player usually moves through each heat cell: key -> [sum vx, sum vz]
  flowFor(map) { this.flow = this.flow || new Map(); if (!this.flow.has(map)) this.flow.set(map, new Map()); return this.flow.get(map); }
  flowAt(map, x, y, z) {
    const f = this.flowFor(map).get(key(x, y, z));
    if (!f) return null;
    const l = Math.hypot(f[0], f[1]);
    return l > 1e-3 ? [f[0] / l, f[1] / l] : null;
  }

  // Where this player went N seconds after being in each spot: key -> Map(destination key -> weight), per horizon.
  // People run the same routes, so "from here they usually end up there" predicts better than straight lines.
  transFor(map, h) {
    this.trans = this.trans || new Map();
    const k = map + ':' + h;
    if (!this.trans.has(k)) this.trans.set(k, new Map());
    return this.trans.get(k);
  }
  learnRoutes(map) {
    const tr = this._trail, now = tr[tr.length - 1];
    for (const h of HORIZONS) {
      const old = tr[tr.length - 1 - h];
      if (!old) continue;
      const t = this.transFor(map, h), k = key(old[0], old[1], old[2]), dk = key(now[0], now[1], now[2]);
      const keys = [k];
      // second order: the spot they came from as well, so the same corner taken in different
      // directions gives different predictions
      const older = tr[tr.length - 2 - h];
      if (older) { const k0 = key(older[0], older[1], older[2]); if (k0 !== k) keys.push(k0 + '>' + k); }
      for (const kk of keys) {
        const row = t.get(kk) || new Map();
        for (const [d, w] of row) row.set(d, w * 0.92);   // newer routes count more
        row.set(dk, (row.get(dk) || 0) + 1);
        t.set(kk, row);
      }
    }
  }
  // most likely spot `h` seconds after `from`, or null when this spot has not been seen often enough
  // `prev` (where they were about a second earlier) is used when this pair of spots has been seen
  // often enough; otherwise it falls back to the single spot.
  routeStep(map, from, h, prev) {
    const t = this.transFor(map, h), k = key(from[0], from[1], from[2]);
    const pick = (row, need) => {
      if (!row) return null;
      let best = null, bw = 0, tot = 0;
      for (const [d, w] of row) { tot += w; if (w > bw) { bw = w; best = d; } }
      return tot >= need ? cellCenter(best) : null;
    };
    if (prev && this.useSequence !== false) {
      const k0 = key(prev[0], prev[1], prev[2]);
      const q = k0 !== k ? pick(t.get(k0 + '>' + k), 1.2) : null;
      if (q) return q;
    }
    return pick(t.get(k), 1.5);
  }

  // ---- trajectory matching: "the last time this player moved like this, where were they h seconds later?"
  // Every second the player's position is stored (per map, last 15 minutes, with a life number so a
  // match never runs across a respawn). To predict, the bot compares the last few positions it knows
  // with every stretch of history, takes the 5 closest stretches, and answers with the future spot
  // most of them agree on. Like a person thinking "he always comes through here after the stairs".
  histFor(map) { this.hist = this.hist || new Map(); if (!this.hist.has(map)) this.hist.set(map, { pos: [], life: [] }); return this.hist.get(map); }
  remember(map, pos) {
    const H = this.histFor(map), n = H.pos.length;
    const jumped = n && Math.hypot(pos[0] - H.pos[n - 1][0], pos[2] - H.pos[n - 1][2]) > 15;
    H.life.push((n ? H.life[n - 1] : 0) + (jumped ? 1 : 0));
    H.pos.push(pos.slice());
    if (H.pos.length > 900) { H.pos.shift(); H.life.shift(); }
  }
  matchFuture(map, query, h) {
    const H = this.histFor(map), n = H.pos.length, k = query.length;
    if (k < 2 || n < 40) return null;
    const best = [];
    for (let i = k - 1; i <= n - 1 - h - 3; i++) {
      if (H.life[i - k + 1] !== H.life[i]) continue;   // the matched stretch crosses a respawn
      let c = 0;
      for (let j = 0; j < k; j++) {
        const a = H.pos[i - k + 1 + j], q = query[j];
        c += (j + 1) * Math.hypot(a[0] - q[0], a[2] - q[2]);   // recent points count more
      }
      c /= (k * (k + 1)) / 2;
      if (c > 5) continue;
      best.push([c, i]);
      if (best.length > 40) { best.sort((x, y) => x[0] - y[0]); best.length = 20; }
    }
    if (best.length < 2) return null;
    best.sort((x, y) => x[0] - y[0]);
    // follow each matched path for the distance the player is covering NOW (their speed changes:
    // walking vs sprinting), not for a fixed time, then stop at the end of that life
    const q1 = query[k - 1], q0 = query[k - 2];
    const speed = Math.min(16, Math.hypot(q1[0] - q0[0], q1[2] - q0[2]));
    const along = (i) => {
      if (speed < 1.5) return H.pos[i];   // standing still / strafing on the spot: stays about here
      let left = speed * h, p = H.pos[i];
      for (let j = i + 1; j < n && H.life[j] === H.life[i]; j++) {
        const nxt = H.pos[j], d = Math.hypot(nxt[0] - p[0], nxt[2] - p[2]);
        if (d >= left) { const f = left / (d || 1); return [p[0] + (nxt[0] - p[0]) * f, nxt[1], p[2] + (nxt[2] - p[2]) * f]; }
        left -= d; p = nxt;
      }
      return p;
    };
    const fut = best.slice(0, 5).map(([, i]) => along(i));
    // the future most of the matches agree on (not the average, which can land inside a wall between two routes)
    let pick = null, votes = 0;
    for (const f of fut) { const v = fut.filter((g) => Math.hypot(g[0] - f[0], g[2] - f[2]) < 6).length; if (v > votes) { votes = v; pick = f; } }
    return votes >= 2 ? pick.slice() : null;
  }

  // Where this player probably is `seconds` after being seen at `from`: first their usual routes
  // (where they ended up after being here before), then the direction they usually move through
  // each spot at their usual speed. Returns null if nothing has been learned yet.
  predictPath(map, from, seconds, prev = null, query = null) {
    if (this.useMatch !== false) {
      const q = query || (prev ? [prev, from] : null);
      const h = Math.round(seconds);
      const m = q && h >= 1 && h <= 12 ? this.matchFuture(map, q, h) : null;
      if (m) return m;
    }
    let p = from.slice(), left = seconds, steps = 0;
    while (left >= 1.5) {
      const h = HORIZONS.filter((x) => x <= left + 0.5).pop() || HORIZONS[0];
      const q = this.routeStep(map, p, h, prev);
      if (!q) break;
      prev = steps ? null : p;   // only the first step has a real "came from"
      p = [q[0], p[1], q[2]]; left -= h; steps += 2;
    }
    const speed = Math.min(12, Math.max(3, this.speed || 7));
    for (let t = 0; t < left; t += 0.5) {
      const f = this.flowAt(map, p[0], p[1], p[2]);
      if (!f) break;
      p = [p[0] + f[0] * speed * 0.5, p[1], p[2] + f[1] * speed * 0.5];
      steps++;
    }
    return steps >= 2 ? p : null;
  }

  heatFor(map) { if (!this.heat.has(map)) this.heat.set(map, new DecayMap(HEAT_HALF_LIFE_S)); return this.heat.get(map); }
  threatsFor(map) { if (!this.threats.has(map)) this.threats.set(map, []); return this.threats.get(map); }
  addThreat(map, pos) { const t = this.threatsFor(map); t.unshift(pos.slice()); if (t.length > 6) t.pop(); }
  dangerFor(map) { if (!this.danger.has(map)) this.danger.set(map, new DecayMap(DANGER_HALF_LIFE_S)); return this.danger.get(map); }

  // ---- camping: where this player stands still for a long time, and which way they face there
  stillFor(map) { if (!this.still.has(map)) this.still.set(map, { w: new DecayMap(240), face: new Map(), visits: new Map() }); return this.still.get(map); }
  campSpot(map) {
    const S = this.stillFor(map), top = S.w.top(1)[0];
    // a habit, not a one-off: at least 20 s standing there, over at least 3 separate visits
    if (!top || top[3] < 20 || (S.visits.get(key(top[0], top[1], top[2])) || 0) < 3) return null;
    const f = S.face.get(key(top[0], top[1], top[2])) || [0, 0];
    const strength = Math.hypot(f[0], f[1]) / Math.max(1e-6, Math.abs(f[2] || 1));
    return { pos: [top[0], top[1], top[2]], face: Math.atan2(f[0], f[1]), steady: strength, seconds: top[3] };
  }

  // every tick: the player's coordinates and movement flags; botPos = nearest bot (for strafe direction)
  observe(p, botPos, dt) {
    const a = this._acc;
    const pos = p.pos;
    if (this._last && Math.hypot(pos[0] - this._last[0], pos[2] - this._last[2]) < 0.05 * dt * 20 ) {
      // standing still: a camping habit (facing stored as a unit vector sum)
      const S = this.stillFor(this._map || 'x');
      S.w.add(pos[0], pos[1], pos[2], dt, this._clock || 0);
      const k = key(pos[0], pos[1], pos[2]), f = S.face.get(k) || [0, 0, 0];
      this._stillT = (this._stillT || 0) + dt;
      if (this._stillT >= 3 && !this._visitCounted) { S.visits.set(k, (S.visits.get(k) || 0) + 1); this._visitCounted = true; }
      S.face.set(k, [f[0] + Math.sin(p.ry || 0) * dt, f[1] + Math.cos(p.ry || 0) * dt, f[2] + dt]);
    }
    if (this._last) {
      const d = Math.hypot(pos[0] - this._last[0], pos[2] - this._last[2]);
      if (d < 3) a.dist += d;   // larger jumps are respawns
      // strafe reversals: only count side-to-side movement while near a bot (a fight), at real strafe speed
      const rx = botPos ? pos[0] - botPos[0] : 0, rz = botPos ? pos[2] - botPos[2] : 0, rl = Math.hypot(rx, rz) || 1;
      if (botPos && rl < 35 && d > 1e-3 && d < 3) {
        a.fightT += dt;
        const lat = ((pos[0] - this._last[0]) * -rz + (pos[2] - this._last[2]) * rx) / rl / dt;
        const sign = lat > 3 ? 1 : lat < -3 ? -1 : 0;
        if (sign && this._latSign && sign !== this._latSign) a.reversals++;
        if (sign) this._latSign = sign;
      }
    }
    if (this._last && Math.hypot(pos[0] - this._last[0], pos[2] - this._last[2]) >= 0.05 * dt * 20) { this._stillT = 0; this._visitCounted = false; }
    if (p.spr) a.sprint += dt;
    if (p.sl && !this._lastFlags.sl) a.slides++;
    if (p.air && !this._lastFlags.air && this._last && pos[1] > this._last[1] + 0.02) a.jumps++;   // a real jump goes up
    if (this._lastW !== null && p.w !== this._lastW) a.switches++;
    a.t += dt; a.ticks++;
    this._last = pos.slice();
    this._lastFlags = { sl: !!p.sl, air: !!p.air };
    this._lastW = p.w;
  }

  // every second: fold the last second into the habit averages and the travel heat map
  learnTick(map, pos, now) {
    this._map = map; this._clock = now;
    const a = this._acc;
    if (a.t <= 0) return;
    const k = 0.15;
    this.speed = ema(this.speed, a.dist / a.t, k);
    this.sprintFrac = ema(this.sprintFrac, a.sprint / a.t, k);
    this.slidesPerMin = ema(this.slidesPerMin, (a.slides / a.t) * 60, k);
    this.jumpsPerMin = ema(this.jumpsPerMin, (a.jumps / a.t) * 60, k);
    this.switchesPerMin = ema(this.switchesPerMin, (a.switches / a.t) * 60, k);
    if (a.fightT > 0.3) this.reversalsPerSec = ema(this.reversalsPerSec, a.reversals / a.fightT, k);
    if (pos) {
      this.heatFor(map).add(pos[0], pos[1], pos[2], 1, now);
      if (this._prevSec) {
        const vx = pos[0] - this._prevSec[0], vz = pos[2] - this._prevSec[2];
        if (Math.hypot(vx, vz) < 15) {
          const f = this.flowFor(map), k = key(pos[0], pos[1], pos[2]), o = f.get(k) || [0, 0];
          f.set(k, [o[0] * 0.9 + vx, o[1] * 0.9 + vz]);
        }
      }
      this._prevSec = pos.slice();
      this.testPrediction(map, pos);
    }
    this._acc = { t: 0, dist: 0, sprint: 0, slides: 0, jumps: 0, switches: 0, reversals: 0, ticks: 0, fightT: 0 };
  }

  // Score the path prediction against where the player really went. A wrong guess also weakens the
  // learned direction at its starting spot, so bad predictions are dropped faster.
  testPrediction(map, pos) {
    const tr = this._trail;
    if (tr.length && Math.hypot(pos[0] - tr[tr.length - 1][0], pos[2] - tr[tr.length - 1][2]) > 15) tr.length = 0;   // respawned
    tr.push(pos.slice());
    if (tr.length > 11) tr.shift();
    // test before learning this second, so the guess never sees the answer
    if (tr.length >= 5) {
      const from = tr[tr.length - 5], q = tr.slice(Math.max(0, tr.length - 8), tr.length - 4);
      const p = this.predictPath(map, from, 4, tr[tr.length - 6] || null, q);
      if (p) {
        const err = Math.hypot(p[0] - pos[0], p[2] - pos[2]);
        this.predTests++;
        this.predErr = ema(this.predErr, err, 0.2);
        this.predHit = ema(this.predHit, err < 6 ? 1 : 0, 0.15);
        if (err >= 10) {
          const f = this.flowFor(map), k = key(from[0], from[1], from[2]), o = f.get(k);
          if (o) f.set(k, [o[0] * 0.6, o[1] * 0.6]);
        }
      }
    }
    this.learnRoutes(map);
    this.remember(map, pos);   // after the test, so the guess never sees the answer
  }

  context(playerWeapon) { return SHORT_WEAPONS.has(playerWeapon) ? 'short' : 'long'; }

  // ---- expertise: 0 (beginner) .. 1 (expert), from fights and movement ----
  assessSkill(now) {
    const t = (now - this.start) / 1000;
    // movement skill: experienced players sprint, slide, jump, swap weapons for the range, and strafe in fights
    const mv = clamp01(clamp01((this.sprintFrac || 0) / 0.75) * 0.3 + clamp01((this.slidesPerMin || 0) / 6) * 0.25 +
      clamp01((this.switchesPerMin || 0) / 6) * 0.2 + clamp01((this.reversalsPerSec || 0) / 1.2) * 0.15 + clamp01((this.jumpsPerMin || 0) / 6) * 0.1);
    const fights = this.botKills + this.playerKills;
    // K/D adjusted for how hard the bot was playing: winning against the expert-level bot counts more,
    // so a player does not look worse just because the bot started playing harder against them
    const W = { beginner: 0.65, average: 1, expert: 1.6 };
    let pk = 0, bk = 0;
    for (const [winner, lvl] of this.fightLog) { if (winner === 'player') pk += W[lvl] || 1; else bk += 1 / (W[lvl] || 1); }
    if (!this.fightLog.length) { pk = this.playerKills; bk = this.botKills; }
    const kd = pk / Math.max(1, bk);
    const kdS = clamp01(kd / 2.5);
    const med = (xs) => { if (!xs.length) return null; const s = [...xs].sort((a, b) => a - b); return s[s.length >> 1]; };
    const ttk = med(this.playerTtk);
    const ttkS = ttk === null ? 0.5 : clamp01(1 - (ttk - 1.2) / 6);
    const dps = this.engagedSeconds > 3 ? this.damageToBots / this.engagedSeconds : null;
    const dpsS = dps === null ? 0.5 : clamp01(dps / 45);
    // aim skill: how often the player's shots hit, and how fast they shoot once a fight starts.
    // Unlike K/D, these barely change when the bot itself plays harder.
    const acc = this.shots >= 8 ? this.hits / this.shots : null;
    const accS = acc === null ? 0.5 : clamp01((acc - 0.06) / 0.26);
    const react = med(this.reactions);
    const reactS = react === null || this.reactions.length < 3 ? 0.5 : clamp01((1.1 - react) / 0.8);
    const wFight = Math.min(0.65, fights * 0.08 + Math.min(this.shots, 60) / 150);   // trust fight data more as it accumulates
    const fightS = kdS * 0.2 + ttkS * 0.1 + dpsS * 0.1 + accS * 0.35 + reactS * 0.25;
    const raw = mv * (1 - wFight) + fightS * wFight;
    this.skillScore = ema(this.skillScore, raw, 0.35);
    this.confidence = clamp01(Math.min(t / 60, 1) * 0.6 + Math.min(fights / 6, 1) * 0.4);
    const s = this.skillScore;
    const lvl = this.level;
    // hysteresis so the level does not flicker at a boundary
    if (s < (lvl === 'beginner' ? 0.34 : 0.30)) this.level = 'beginner';
    else if (s > (lvl === 'expert' ? 0.50 : 0.56)) this.level = 'expert';
    else this.level = 'average';
    if (this.level !== lvl && t > 5) this.note(now, `re-rated the player: ${lvl} \u2192 ${this.level} (score ${s.toFixed(2)})`);
    this._skillAt = now;
    return this.level;
  }

  note(now, text) {
    this.lessons.unshift({ t: now, text });
    if (this.lessons.length > 6) this.lessons.pop();
  }

  summary() {
    const r = (x, d = 2) => (x === null || x === undefined ? null : +x.toFixed(d));
    return {
      level: this.level, score: r(this.skillScore), confidence: r(this.confidence),
      speed: r(this.speed), sprint: r(this.sprintFrac), slidesPerMin: r(this.slidesPerMin, 1), jumpsPerMin: r(this.jumpsPerMin, 1),
      switchesPerMin: r(this.switchesPerMin, 1), reversalsPerSec: r(this.reversalsPerSec),
      botKills: this.botKills, playerKills: this.playerKills,
      accuracy: this.shots >= 8 ? r(this.hits / this.shots) : null,
      predHit: this.predTests >= 8 ? r(this.predHit) : null,
      reaction: this.reactions.length >= 3 ? r([...this.reactions].sort((a, b) => a - b)[this.reactions.length >> 1]) : null,
    };
  }
}

// Reward for a finished fight from the bot's point of view: kills are good (faster is better),
// deaths are bad (dying quickly is worse).
function fightReward(outcome, seconds) {
  const quick = 1 - Math.min(seconds, 10) / 10;
  if (outcome === 'kill') return 1 + 0.5 * quick;
  if (outcome === 'death') return -1 - 0.5 * quick;
  return 0;
}

module.exports = { OpponentModel, PlanBandit, DecayMap, PLANS, RANGES, WEAPON_FOR_RANGE, PROFILES, LEVELS, fightReward, HEAT_CELL };
