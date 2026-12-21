'use strict';
const test = require('node:test');
const assert = require('node:assert');
const W = require('../world.js');
const { navFor } = require('../ai/nemesis-nav.js');
const MOVE = require('../ai/nemesis-move.js');
const BRAIN = require('../ai/nemesis-brain.js');
const L = require('../ai/nemesis-learner.js');

const MAPS = ['shipment', 'killhouse', 'range', 'blackout', 'districts', 'monastery'];
const seeded = (seed) => { let s = seed; return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; }; };

test('nav: every map has a walkable grid and spawns connect to each other', () => {
  for (const map of MAPS) {
    const nav = navFor(map);
    assert.ok(nav.reachList.length > 1000, `${map} walkable nodes`);
    const sp = W.MAP_SPAWNS[map];
    const a = nav.nearest(sp[0][0], sp[0][1], sp[0][2], 12);
    for (let i = 1; i < sp.length; i++) {
      const b = nav.nearest(sp[i][0], sp[i][1], sp[i][2], 12);
      assert.ok(nav.path(b, a, null, 60000), `${map}: spawn ${i} -> spawn 0`);
    }
  }
});

test('move: bots walk random routes to the end without getting stuck', () => {
  const rnd = seeded(11);
  let ok = 0, total = 0;
  for (const map of MAPS) {
    const nav = navFor(map);
    for (let k = 0; k < 15; k++) {
      const e = { pos: nav.pos(nav.randomNode(rnd)) };
      if (!MOVE.routeTo(nav, e, nav.pos(nav.randomNode(rnd)))) continue;
      total++;
      for (let t = 0; t < 90; t += 0.05) {
        const r = MOVE.follow(nav, e, 6.5, 0.05);
        MOVE.settle(nav, e, 0.05);
        if (r === 'arrived') { ok++; break; }
      }
    }
  }
  assert.ok(total >= 80 && ok / total >= 0.95, `arrived ${ok}/${total}`);
});

test('facing fix: v0.2 cancels a shot when the bot faces away; v0.1 fires it anyway', () => {
  for (const [version, expected] of [[1, true], [2, false]]) {
    const room = { code: 't' + version, map: 'shipment', players: new Map(), nemesisVersion: version };
    const bot = { bot: true, pos: [0, 0, 0], ry: 0, deaths: 0 };   // ry 0 faces -z
    room.players.set('b', bot);
    assert.strictEqual(BRAIN.onShotFired(room, 'b', bot, [0, 10]), expected, `v${version} shooting behind`);
    assert.strictEqual(BRAIN.onShotFired(room, 'b', bot, [0, -10]), true, `v${version} shooting ahead`);
    const m = BRAIN.metricsOf(room, 'b');
    assert.strictEqual(m.firedAway, version === 1 ? 1 : 0);
  }
});

test('learning: a death marks the danger spot, the killer spot, a lesson, and scores the plan down', () => {
  const room = { code: 'learn', map: 'shipment', players: new Map(), nemesisVersion: 2, nemesisLearn: true };
  const bot = { bot: true, name: 'B', pos: [5, 0, 5], ry: 0, deaths: 0, hp: 0 };
  const human = { name: 'P', pos: [5, 0, 20], ry: 0, w: 3, hp: 100 };
  room.players.set('b', bot); room.players.set('p', human);
  const m = BRAIN.modelOf(room, 'p');
  bot.ai = { v: 2, life: 0, lifeStart: Date.now() - 4000, eng: { tid: 'p', start: Date.now() - 4000, ctx: 'long', plan: L.PLANS[0], dealt: 0, taken: 0, pDealt: 0, pTaken: 0 } };
  const before = m.bandit.table('long').find((x) => x.id === L.PLANS[0].id).value;
  BRAIN.onDamage(room, 'p', 'b', 100, true);
  assert.ok(m.dangerFor('shipment').at(5, 0, 5) > 0, 'danger at death spot');
  assert.strictEqual(m.threatsFor('shipment').length, 1, 'killer spot remembered');
  assert.strictEqual(m.playerKills, 1);
  assert.ok(m.lessons.length >= 1 && /died/.test(m.lessons[0].text), 'lesson written');
  const after = m.bandit.table('long').find((x) => x.id === L.PLANS[0].id).value;
  assert.ok(after < before, `plan value ${before} -> ${after}`);
});

test('expertise: scripted beginner and expert players are rated correctly within a few minutes', () => {
  const { runOne } = require('../tools/arena-eval.js');
  const realNow = Date.now, realRandom = Math.random;
  try {
    const beg = runOne('districts', 'beginner', { id: 'full', version: 2, learn: true }, 1, 4);
    // one 4-minute match can end on a bad streak, so the expert is checked over 3 seeds
    const exps = [1, 2, 3].map((seed) => runOne('range', 'expert', { id: 'full', version: 2, learn: true }, seed, 4));
    const exp = exps[0];
    assert.strictEqual(beg.expertise, 'beginner');
    const right = exps.filter((r) => r.expertise === 'expert').length;
    assert.ok(right >= 2, `expert rated expert in ${right} of 3 matches`);
    for (const r of [beg, exp]) {
      assert.ok(r.stuckPct < 5, `stuck ${r.stuckPct}%`);
      assert.strictEqual(r.firedFacingAway, 0);
      assert.ok(r.sprintPct > 10, 'sprints');
    }
    // matched to the player: full move set vs. an expert, toned down vs. a beginner
    assert.ok(exp.jumpsPerMin > 0 && exp.slidesPerMin > 0 && exp.switchesPerMin > 0, 'expert: jumps, slides, weapon swaps');
    // (vs. a beginner it starts at 'average', so a few early moves are expected before it re-rates)
    assert.ok(beg.slidesPerMin + beg.switchesPerMin < exp.slidesPerMin + exp.switchesPerMin, 'fewer advanced moves vs. a beginner');
  } finally { Date.now = realNow; Math.random = realRandom; }
});

test('nav: Shipment container tops are reachable with a wall jump, and bots can climb them', () => {
  const nav = navFor('shipment');
  const tops = nav.reachList.filter((n) => Math.abs(nav.pos(n)[1] - 2.6) < 0.05);
  assert.ok(tops.length > 100, `reachable container-top floor cells: ${tops.length}`);
  const e = { pos: W.MAP_SPAWNS.shipment[0].slice() };
  MOVE.snap(nav, e);
  assert.ok(MOVE.routeTo(nav, e, nav.pos(tops[0])), 'route to a container top');
  let arrived = false;
  for (let t = 0; t < 60 && !arrived; t += 0.05) { arrived = MOVE.follow(nav, e, 6.5, 0.05) === 'arrived'; MOVE.settle(nav, e, 0.05); }
  for (let t = 0; t < 1; t += 0.05) MOVE.settle(nav, e, 0.05);   // land
  assert.ok(arrived && Math.abs(e.pos[1] - 2.6) < 0.1, `bot ended at height ${e.pos[1].toFixed(2)}`);
});

test('learning: fight plans are learned per range, so a range that keeps winning gets picked', () => {
  const b = new L.PlanBandit();
  const rnd = seeded(3);
  for (let i = 0; i < 25; i++) {
    const p = b.choose('long', ['push', 'hold', 'flank'], rnd);
    b.update('long', p.id, p.range === 'close' ? 1.2 : -1);
  }
  let close = 0;
  for (let i = 0; i < 40; i++) if (b.choose('long', ['push', 'hold', 'flank'], rnd).range === 'close') close++;
  assert.ok(close >= 30, `picked close range ${close}/40 times`);
});

test('learning: the bot predicts where a player is heading from their usual path', () => {
  const m = new L.OpponentModel('p', 0);
  // the player walks east along z = 0 at 8 m/s, many times
  for (let lap = 0; lap < 4; lap++) for (let x = -40; x <= 40; x += 4) { m._acc.t = 1; m.learnTick('range', [x, 0, 0], lap * 100 + x); }
  m.speed = 8;
  const p = m.predictPath('range', [-20, 0, 0], 2);
  // 2 s at 4 m/s from x = -20 is x = -12 (heat cells are 4 m wide)
  assert.ok(p && Math.abs(p[0] + 12) <= 4 && Math.abs(p[2]) < 3, `predicted ${p && p.map((v) => v.toFixed(1))}`);
});

test('learning: the path prediction scores itself, and only a proven one is trusted for an ambush', () => {
  const m = new L.OpponentModel('p', 0);
  assert.strictEqual(m.predConfident(), false);
  // the same L-shaped route over and over: east along z = 0, then north along x = 40
  const route = [];
  for (let x = -40; x <= 40; x += 4) route.push([x, 0, 0]);
  for (let z = 4; z <= 40; z += 4) route.push([40, 0, z]);
  for (let lap = 0; lap < 6; lap++) for (let i = 0; i < route.length; i++) { m._acc.t = 1; m.learnTick('range', route[i], (lap * 100 + i) * 1000); }
  assert.ok(m.predTests >= 8, `tests ${m.predTests}`);
  assert.ok(m.predHit > 0.6, `hit share ${m.predHit.toFixed(2)}`);
  assert.ok(m.predConfident());
  // it turns the corner: 4 s after x = 32 the player is up the x = 40 leg, not further east
  const p = m.predictPath('range', [32, 0, 0], 4);
  assert.ok(p && p[0] < 46 && p[2] > 4, `predicted ${p && p.map((v) => v.toFixed(1))}`);
});

test('skill: a player is not re-rated down just because the bot started playing harder against them', () => {
  const mk = () => { const m = new L.OpponentModel('p', 0); m.sprintFrac = 0.6; m.slidesPerMin = 4; m.switchesPerMin = 4; m.reversalsPerSec = 1; m.jumpsPerMin = 4; return m; };
  const a = mk(), c = mk();
  for (let i = 0; i < 6; i++) { a.recordFight('bot', 'average'); a.botKills++; c.recordFight('bot', 'expert'); c.botKills++; }
  for (let i = 0; i < 4; i++) { a.recordFight('player', 'average'); a.playerKills++; c.recordFight('player', 'expert'); c.playerKills++; }
  for (let t = 5; t <= 60; t += 5) { a.assessSkill(t * 1000); c.assessSkill(t * 1000); }
  assert.ok(c.skillScore > a.skillScore, `vs expert-level bot ${c.skillScore.toFixed(2)} > vs average-level bot ${a.skillScore.toFixed(2)}`);
});

test('memory: a returning player (same name) starts the next match with what was learned', () => {
  const mkRoom = (code) => ({ code, map: 'shipment', players: new Map([['h' + code, { name: 'Returning', pos: [0, 0, 0] }]]), nemesisVersion: 2, nemesisLearn: true, nemesisMemory: true });
  const r1 = mkRoom('m1'), r2 = mkRoom('m2');
  const m1 = BRAIN.modelOf(r1, 'hm1');
  m1.level = 'expert'; m1.bandit.update('long', 'mid-flank', 1);
  const m2 = BRAIN.modelOf(r2, 'hm2');
  assert.strictEqual(m2.level, 'expert');
  assert.ok(m2.bandit.table('long').find((x) => x.id === 'mid-flank').value > 0);
  assert.ok(m2.lessons.some((l) => /remembered/.test(l.text)));
  const r3 = { ...mkRoom('m3'), nemesisMemory: false };
  assert.strictEqual(BRAIN.modelOf(r3, 'hm3').level, 'average', 'memory off: fresh model');
});

test('aim: a shotgun hits a near miss up close, a rifle does not', () => {
  const NEM = require('../ai/nemesis-bot.js');
  for (const [w, expectHit] of [[2, true], [1, false]]) {
    const room = { code: 'shot' + w, map: 'shipment', players: new Map(), mode: 'dm' };
    const bot = { bot: true, pos: [0, 0, 0], ry: 0, w, deaths: 0 };
    const t = { pos: [0.7, 0, -5], hp: 100 };   // 0.7 m to the side of where the bot aims, 5 m away
    room.players.set('b', bot); room.players.set('t', t);
    NEM.observe(room);
    const st = NEM.state ? NEM.state(room) : null;
    let hit = false;
    const api = { broadcastRoom() {}, segmentBlocked: () => false, weaponDamage: { 1: 25, 2: 60 }, applyDamage: () => { hit = true; } };
    const realRandom = Math.random; Math.random = () => 0.5;
    try {
      if (!st) return;
      st.pending.push({ due: 0, botId: 'b', targetId: 't', aim: [0, -5], aimY: 1.2, mode: 'lead', noise: 1e-9 });
      NEM.tick(room, api);
    } finally { Math.random = realRandom; }
    if (st) assert.strictEqual(hit, expectHit, `weapon ${w}`);
  }
});

test('human-like: the v0.4 bot turns at a human speed and waits in ambush once it can predict the player', () => {
  const { runOne } = require('../tools/arena-eval.js');
  const realNow = Date.now, realRandom = Math.random;
  try {
    const old = runOne('killhouse', 'average', { id: 'v0.1', version: 1, learn: false }, 1, 3);
    const now = runOne('killhouse', 'beginner', { id: 'full', version: 2, learn: true, kit: false }, 1, 10);
    assert.ok(old.snapTurns > 50, `v0.1 snap turns ${old.snapTurns}`);
    assert.strictEqual(now.snapTurns, 0);
    assert.ok(now.predTests >= 8 && now.predHit > 0.2, `prediction tests ${now.predTests}, hit share ${now.predHit}`);
    assert.ok(now.ambushes > 0, 'ambushed at least once');
  } finally { Date.now = realNow; Math.random = realRandom; }
});

// ---------------------------------------------------------------- v0.5: the bot knows its kit
const K = require('../ai/nemesis-kit.js');

test('kit: magazines empty and reload with the client\'s sizes and times', () => {
  const p = { w: 2, deaths: 0 };
  for (let i = 0; i < 6; i++) assert.ok(K.spend(p));
  assert.strictEqual(K.spend(p), false, 'shotgun holds 6');
  assert.ok(K.startReload(p, 0));
  K.tickAmmo(p, 2100); assert.strictEqual(p.rel, true);
  K.tickAmmo(p, 2300); assert.strictEqual(p.rel, false); assert.strictEqual(K.kitOf(p).ammo[2], 6);
  p.deaths = 1; assert.strictEqual(K.kitOf(p).nades.frag, 2, 'grenades refill on respawn');
});

test('kit: a planned grenade throw lands where the bot aimed it, bounces included', () => {
  const W = require('../world.js');
  const sp = W.MAP_SPAWNS.killhouse;
  let ok = 0, n = 0;
  for (const a of sp) for (const b of sp) {
    const d = Math.hypot(a[0] - b[0], a[2] - b[2]);
    if (d < 10 || d > 28) continue;
    n++;
    const t = K.planThrow('killhouse', a, b, 'frag', { cook: true });
    if (!t) continue;
    const land = K.landing('killhouse', t.origin, t.vel, t.fuse);   // replay with the real physics
    if (Math.hypot(land[0] - b[0], land[2] - b[2]) < 3.5) ok++;
  }
  assert.ok(ok / n > 0.7, `${ok} of ${n} throws land within 3.5 m`);
});

test('kit: cooking makes the grenade pop near touch-down instead of rolling for seconds', () => {
  const plain = K.planThrow('killhouse', [0, 0, 0], [0, 0, 14], 'frag', { cook: false, tol: 99 });
  const cooked = K.planThrow('killhouse', [0, 0, 0], [0, 0, 14], 'frag', { cook: true, tol: 99 });
  assert.strictEqual(plain.cookMs, 0);
  assert.ok(cooked.cookMs > 500, `cooked ${cooked.cookMs} ms`);
});

test('kit: a flashbang behind a wall or behind your back blinds far less', () => {
  const blast = [0, 0, 0];
  const facing = K.flashAmount('range', blast, [0, 1.6, 6], 0);        // ry 0 faces -z, toward the blast
  const away = K.flashAmount('range', blast, [0, 1.6, 6], Math.PI);
  assert.ok(facing > 0.5 && away < facing * 0.5, `facing ${facing.toFixed(2)}, away ${away.toFixed(2)}`);
});

test('planner: the v0.5 bot uses its whole kit, and fewer tricks against a beginner', () => {
  const { runOne } = require('../tools/arena-eval.js');
  const realNow = Date.now, realRandom = Math.random;
  try {
    const exp = runOne('killhouse', 'expert', { id: 'full', version: 2, learn: true }, 1, 6);
    const beg = runOne('killhouse', 'beginner', { id: 'full', version: 2, learn: true }, 1, 6);
    const k = exp.kit;
    for (const f of ['fragThrown', 'reloads', 'wallJumps', 'adsShots']) assert.ok(k[f] > 0, `expert match: ${f} = ${k[f]}`);
    assert.ok(k.reloads >= k.deathsReloading, 'reloads counted');
    assert.ok(exp.stuckPct < 2, `stuck ${exp.stuckPct}%`);
    const tricks = (x) => x.kit.fragThrown + x.kit.flashThrown + x.kit.wallJumps + x.kit.punishes;
    assert.ok(tricks(beg) < tricks(exp), `beginner ${tricks(beg)} < expert ${tricks(exp)}`);
  } finally { Date.now = realNow; Math.random = realRandom; }
});

test('planner: a bot notices a grenade at its feet and runs out of the blast', () => {
  const BR = require('../ai/nemesis-brain.js');
  const W = require('../world.js');
  const realNow = Date.now, realRandom = Math.random;
  let clock = realNow();
  Date.now = () => clock;
  let seed = 7; Math.random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 4294967296 * 0.7; };   // dice that pass the 75% reaction roll
  try {
    const mk = (dodge) => {
      const room = { code: 'nade' + dodge, map: 'range', mode: 'dm', started: true, players: new Map(), nemesisVersion: 2, nemesisLearn: dodge, nemesisKit: dodge };
      const api = { posBlocked: W.posBlocked, segmentBlocked: W.segmentBlocked, pickSpawn: W.pickSpawn, broadcastRoom() {},
        applyDamage(r, k, t, dmg) { const q = r.players.get(t); q.hp -= dmg; }, weaponDamage: { 1: 25 }, cooldowns: { 1: 380 } };
      const bot = { bot: true, name: 'B', pos: [0, 0, 0], ry: 0, hp: 100, kills: 0, deaths: 0, dead: false, inGame: true, w: 1 };
      room.players.set('b1', bot);
      room.players.set('h1', { name: 'H', sim: {}, pos: [0, 0, 45], ry: 0, hp: 100, deaths: 0, dead: false, inGame: true, w: 1 });
      return { room, api, bot };
    };
    const run = (dodge) => {
      const { room, api, bot } = mk(dodge);
      BR.tickBots(room, 0.05, api);
      bot.ai.state = 'hold'; bot.ai.until = clock + 60000; bot.route = null;   // standing still, so only a dodge moves it
      bot.ry = Math.PI;                                                       // facing +z, toward the grenade
      K.spawnNade(room, api, 'h1', 'frag', [bot.pos[0], 0.3, bot.pos[2] + 1.5], [0, 0, 0], 2800, { broadcast: false });
      for (let t = 0; t < 3.2; t += 0.05) { clock += 50; BR.tickBots(room, 0.05, api); }
      return bot.hp;
    };
    const dodged = run(true), stayed = run(false);
    assert.ok(stayed < 0, `the v0.4 bot (no kit awareness) takes the full blast: hp ${stayed}`);
    assert.ok(dodged === 100, `the v0.5 bot runs out of the blast: hp ${dodged}`);
  } finally { Date.now = realNow; Math.random = realRandom; }
});

// ---------------------------------------------------------------- v0.6: camping habits and trajectory matching
test('learning: a player who keeps camping one spot facing one way is recognized as a habit', () => {
  const m = new L.OpponentModel('p', 0);
  const spot = [10, 0, 10];
  let t = 0;
  for (let visit = 0; visit < 4; visit++) {
    for (let i = 0; i < 20; i++) { m._acc.t = 1; m.learnTick('killhouse', [30, 0, -10 + i], (t += 1) * 1000); m.observe({ pos: [30, 0, -10 + i], ry: 0 }, null, 1); }
    for (let i = 0; i < 160; i++) { if (i % 20 === 0) { m._acc.t = 1; m.learnTick('killhouse', spot, (t += 1) * 1000); } m.observe({ pos: spot, ry: 1.2 }, null, 0.05); }
  }
  const c = m.campSpot('killhouse');
  assert.ok(c, 'camp spot found');
  assert.ok(Math.hypot(c.pos[0] - spot[0], c.pos[2] - spot[2]) < 4, `at ${c.pos}`);
  assert.ok(Math.abs(c.face - 1.2) < 0.1 && c.steady > 0.9, `faces ${c.face.toFixed(2)}, steady ${c.steady.toFixed(2)}`);
  const once = new L.OpponentModel('q', 0);
  for (let i = 0; i < 600; i++) { if (i % 20 === 0) { once._acc.t = 1; once.learnTick('killhouse', spot, i * 50); } once.observe({ pos: spot, ry: 1.2 }, null, 0.05); }
  assert.strictEqual(once.campSpot('killhouse'), null, 'one long stop is not a habit');
});

test('learning: trajectory matching finds where the player went last time they moved like this', () => {
  const m = new L.OpponentModel('p', 0);
  const loop = [];
  for (let x = -30; x <= 30; x += 6) loop.push([x, 0, 0]);
  for (let z = 6; z <= 30; z += 6) loop.push([30, 0, z]);
  for (let lap = 0; lap < 6; lap++) for (const p of loop) m.remember('range', p);
  m.remember('range', [-60, 0, -60]);   // respawn
  const q = [[0, 0, 0], [6, 0, 0], [12, 0, 0]];
  const f = m.matchFuture('range', q, 4);
  assert.ok(f && Math.abs(f[0] - 30) < 7 && Math.abs(f[2]) < 7, `predicted ${f}`);
});
