'use strict';
// Nemesis bot brain (v0.2): runs every server tick for every bot.
//
// v0.2 bots navigate with A* on every map (stairs, jumps, drops), sprint, slide, jump, switch
// weapons, and learn each human opponent DURING the match (see nemesis-learner.js):
//   every tick   the player's coordinates feed the movement model and the aim predictor
//   every 1 s    travel heat map and movement habits update
//   every 1.5 s  the current fight plan is scored from damage dealt vs. taken
//   every kill and death  the plan is scored, and the death spot / killer spot are remembered
//   every 5 s    the player's expertise is re-rated, and the bot switches its play to match
//
// room.nemesisVersion === 1 runs the unchanged v0.1 bot (baseline for the measurements).
const TACTICS_V1 = require('./legacy/nemesis-tactics-v1.js');
const { navFor } = require('./nemesis-nav.js');
const MOVE = require('./nemesis-move.js');
const L = require('./nemesis-learner.js');
const NEMESIS = require('./nemesis-bot.js');
const K = require('./nemesis-kit.js');
const TAC = require('./nemesis-tactics.js');

const BOT_SIGHT = 50;
const SPEED = { walk: 7, sprint: 10.5, strafe: 5.5, slide: 13 };
const FOV_COS = Math.cos((65 * Math.PI) / 180);   // 130 degree view
const rand = () => Math.random();
const between = (a, b) => a + Math.random() * (b - a);

const DEFAULT_VERSION = Number(process.env.NEMESIS_VERSION) === 1 ? 1 : 2;
const DEFAULT_LEARN = process.env.NEMESIS_LEARN !== '0';
const DEFAULT_MEMORY = process.env.NEMESIS_MEMORY !== '0';
// Players the bots have met before, by name: a new match starts from what was learned last time.
const MEMORY = new Map();

// ---------------------------------------------------------------- room state
function brainOf(room) {
  if (!room.brain) {
    room.brain = {
      version: room.nemesisVersion || DEFAULT_VERSION,
      learn: room.nemesisLearn !== undefined ? room.nemesisLearn : DEFAULT_LEARN,
      memory: room.nemesisMemory !== undefined ? room.nemesisMemory : DEFAULT_MEMORY,
      models: new Map(),   // human id -> OpponentModel
      metrics: new Map(),  // bot id -> metrics
      tick: 0,
    };
  }
  return room.brain;
}
const legacy = (room) => brainOf(room).version === 1;
// switch off single learned behaviors (for measuring what each one is worth)
const on = (room, feature) => brainOf(room).learn && !(room.nemesisOff && room.nemesisOff.includes(feature));

function modelOf(room, id) {
  const b = brainOf(room);
  if (!b.models.has(id)) {
    const p = room.players.get(id);
    const name = p && !p.bot && p.name ? p.name : null;
    let m = b.learn && b.memory && name ? MEMORY.get(name) : null;
    if (m) { m.resume(id, Date.now()); m.note(Date.now(), `remembered ${name} from an earlier match (${m.botKills + m.playerKills} fights so far)`); }
    else m = new L.OpponentModel(id, Date.now());
    if (room.nemesisOff && room.nemesisOff.includes('sequence')) m.useSequence = false;
    if (room.nemesisOff && room.nemesisOff.includes('match')) m.useMatch = false;
    if (b.learn && b.memory && name) MEMORY.set(name, m);
    b.models.set(id, m);
  }
  return b.models.get(id);
}

function metricsOf(room, bid) {
  const b = brainOf(room);
  if (!b.metrics.has(bid)) {
    b.metrics.set(bid, {
      kills: 0, deaths: 0, events: [], ttk: [], ttd: [], shots: 0, hits: 0, facingErr: 0, firedAway: 0, cancelled: 0,
      stuck: 0, moveSecs: 0, cells: new Set(), sprintSecs: 0, slides: 0, jumps: 0, switches: 0, aliveSecs: 0,
      fastOpeners: 0, engagements: 0, ambushes: 0, ambushContacts: 0,
      kit: { fragThrown: 0, fragHits: 0, fragDmg: 0, fragKills: 0, flashThrown: 0, flashBlinded: 0, reloads: 0, reloadsSafe: 0,
        deathsReloading: 0, swapsInsteadOfReload: 0, evades: 0, evadeOk: 0, evadeFail: 0, nadeDmgTaken: 0, nadesFaced: 0,
        wallJumps: 0, purposeSlides: 0, punishes: 0, adsShots: 0, hipShots: 0, lightSecs: 0, decisions: {} },
    });
  }
  return b.metrics.get(bid);
}

// ---------------------------------------------------------------- helpers
function face(bot, x, z) {
  const s = bot.ai;
  if (s && s.aimLock && Date.now() < s.aimLock.until) { x = s.aimLock.x; z = s.aimLock.z; }
  const dx = x - bot.pos[0], dz = z - bot.pos[2];
  if (Math.abs(dx) + Math.abs(dz) < 1e-3) return;
  if (s && s.v === 2) s.wantRy = Math.atan2(-dx, -dz);   // turned at a human speed in turnToward()
  else bot.ry = Math.atan2(-dx, -dz);
}

// Turn toward where the bot wants to look, no faster than a person moves a mouse (deg/s per skill profile).
function turnToward(bot, degPerSec, dt) {
  const s = bot.ai;
  if (s.wantRy === undefined) return;
  let d = s.wantRy - (bot.ry || 0);
  d = Math.atan2(Math.sin(d), Math.cos(d));
  const max = (degPerSec * Math.PI / 180) * dt;
  bot.ry = (bot.ry || 0) + Math.max(-max, Math.min(max, d));
}

function pitchTo(bot, t) {
  const d = Math.hypot(t.pos[0] - bot.pos[0], t.pos[2] - bot.pos[2]) || 1;
  bot.pitch = Math.atan2(t.pos[1] + 1.2 - (bot.pos[1] + 1.6), d);
}

function canNotice(bot, id, o, dist) {
  if (dist < 6) return true;
  const s = bot.ai;
  if (s && s.eng && s.eng.tid === id && Date.now() - s.eng.lastSeen < 1500) return true;
  if (s && Date.now() - (s.hurtAt || 0) < 1500) return true;
  const fx = -Math.sin(bot.ry || 0), fz = -Math.cos(bot.ry || 0);
  return fx * (o.pos[0] - bot.pos[0]) / dist + fz * (o.pos[2] - bot.pos[2]) / dist > FOV_COS;
}

function visible(room, api, a, b) {
  return !api.segmentBlocked(room.map, a.pos[0], a.pos[1] + 1.6, a.pos[2], b.pos[0], b.pos[1] + 1.4, b.pos[2]);
}

function findTarget(room, api, bid, bot, alive, notice) {
  let target = null, tDist = BOT_SIGHT;
  for (const [oid, o] of alive) {
    if (oid === bid) continue;
    if (room.mode === 'heroes' && o.team && o.team === bot.team) continue;
    if (room.mode === 'heroes' && !o.bot && !o.hero) continue;
    const d = Math.hypot(o.pos[0] - bot.pos[0], o.pos[2] - bot.pos[2]);
    if (d >= tDist || !notice(bot, oid, o, d)) continue;
    if (!visible(room, api, bot, o)) continue;
    target = [oid, o]; tDist = d;
  }
  return target ? { id: target[0], p: target[1], dist: tDist } : null;
}

// ---------------------------------------------------------------- shooting (shared by v1 and v2)
function maybeShoot(room, api, bid, bot, target, prof) {
  const now = Date.now();
  if (now < (bot.aiNextShot || 0) || now < (bot.switchUntil || 0)) return;
  const t = target.p;
  const v2 = brainOf(room).version === 2 && room.nemesisKit !== false;
  if (v2 && (K.reloading(bot, now) || !K.spend(bot))) return;   // v0.5: real magazines
  bot.aiNextShot = now + (api.cooldowns[bot.w] || 500) * (prof ? prof.cooldownMul : 1) * (0.9 + Math.random() * 0.4);
  bot.firedAt = now;
  if (v2) metricsOf(room, bid).kit[bot.ads ? 'adsShots' : 'hipShots']++;
  // aiming down sights tightens the aim; a sniper fired from the hip is wild
  const sights = !v2 ? 1 : bot.ads ? 0.55 : bot.w === 3 ? 2.2 : 1;
  if (!t.bot) {
    // learning off means no learning at all, including the aim model (it falls back to straight-line lead)
    const mode = brainOf(room).version === 2 && !on(room, 'aim') ? 'lead' : undefined;
    NEMESIS.planShot(room, bid, bot, target.id, t, prof
      ? { reaction: prof.reaction, aimNoise: prof.aimNoise * sights, mode, onPlanned: (aim, r) => lockAim(bot, aim, r * 1000 + 60) } : {});
    return;
  }
  // bot vs. bot: the original LAB ARENA dice roll (unchanged)
  const dx = t.pos[0] - bot.pos[0], dz = t.pos[2] - bot.pos[2];
  const origin = [bot.pos[0], bot.pos[1] + 1.6, bot.pos[2]];
  const len = Math.hypot(dx, t.pos[1] + 1.2 - origin[1], dz) || 1;
  const hitChance = Math.max(0.15, Math.min(0.8, 0.8 - target.dist * 0.011));
  const hit = Math.random() < hitChance;
  const err = hit ? 0 : 0.12;
  const dir = [dx / len + (Math.random() - 0.5) * err, (t.pos[1] + 1.2 - origin[1]) / len + (Math.random() - 0.5) * err, dz / len + (Math.random() - 0.5) * err];
  api.broadcastRoom(room, { t: 'shot', from: bid, origin, dir, w: bot.w });
  if (hit) {
    const head = Math.random() < 0.12;
    const fall = Math.max(0.4, 1 - Math.max(0, target.dist - 12) * 0.02);
    api.applyDamage(room, bid, target.id, Math.round((api.weaponDamage[bot.w] || 25) * fall * (head ? 1.7 : 1)), head, bot.w);
  }
}

// ---------------------------------------------------------------- learning bookkeeping
function learnerTick(room, dt, b) {
  const humans = [], bots = [];
  for (const [id, p] of room.players) {
    if (!p.inGame || p.dead || p.spectator) continue;
    if (p.bot) bots.push(p); else if (Array.isArray(p.pos)) humans.push([id, p]);
  }
  const second = b.tick % 20 === 0, five = b.tick % 100 === 0;
  for (const [id, p] of humans) {
    let near = null, best = Infinity;
    for (const q of bots) { const d = Math.hypot(q.pos[0] - p.pos[0], q.pos[2] - p.pos[2]); if (d < best) { best = d; near = q; } }
    const m = modelOf(room, id);
    m.observe(p, near ? near.pos : null, dt);
    if (second) m.learnTick(room.map, p.pos, Date.now());
    if (five && b.learn) m.assessSkill(Date.now());
  }
}

// the difficulty profile the bots are currently using against this player
function adaptedLevel(room, tid) {
  const b = brainOf(room);
  if (!b.learn || room.nemesisAdapt === false || !b.models.has(tid)) return 'average';
  return b.models.get(tid).level;
}

function profileFor(room, tid) {
  const b = brainOf(room);
  if (!b.learn || room.nemesisAdapt === false || !tid || !b.models.has(tid)) return L.PROFILES.average;   // nemesisAdapt=false: learn, but never ease off
  return L.PROFILES[b.models.get(tid).level] || L.PROFILES.average;
}

function startEngagement(room, bot, target, prof) {
  const b = brainOf(room), s = bot.ai, now = Date.now();
  const m = target.p.bot ? null : modelOf(room, target.id);
  const ctx = m ? m.context(target.p.w) : 'long';
  let plan;
  if (on(room, 'plans') && m) {
    plan = m.bandit.choose(ctx, prof.approaches, rand);
  } else {
    const opts = L.PLANS.filter((p) => prof.approaches.includes(p.approach));
    plan = opts[Math.floor(Math.random() * opts.length)];
  }
  s.eng = { tid: target.id, start: now, lastSeen: now, plan, ctx, origin: s.state === 'ambush' ? (s.ambush && s.ambush.backstab ? 'backstab' : 'ambush') : s.campApproach && now - s.campApproach.at < 30000 ? 'campflank' : 'other', dealt: 0, taken: 0, pDealt: 0, pTaken: 0, lastPartial: now };
  if (m && (!m.fightStart || now - m.fightStart > 4000)) { m.fightStart = now; m.fightShot = false; }
  // holding an angle: if the bot was already looking where the player appeared and standing still,
  // it reacts faster, like a person holding an angle. Learning is what puts it in those spots.
  const dx = target.p.pos[0] - bot.pos[0], dz = target.p.pos[2] - bot.pos[2], dl = Math.hypot(dx, dz) || 1;
  const facing = (-Math.sin(bot.ry || 0) * dx - Math.cos(bot.ry || 0) * dz) / dl;
  const aimedHere = facing > Math.cos((35 * Math.PI) / 180);
  const held = ['hold', 'ambush'].includes(s.state) && aimedHere;   // standing still, holding the angle
  const checking = !held && aimedHere && ['patrol', 'hunt', 'search'].includes(s.state);   // moving, but looking the right way
  const mt = metricsOf(room, s.bid);
  mt.engagements++;
  if (s.state === 'ambush') { mt.ambushContacts++; if (s.ambush && s.ambush.backstab) mt.backstabs = (mt.backstabs || 0) + 1; }
  if (held) mt.fastOpeners++;
  if (checking) mt.checkOpeners = (mt.checkOpeners || 0) + 1;
  s.canShootAt = Math.max(s.canShootAt || 0, now + prof.reaction * 1000 * (held ? 0.55 : checking ? 0.75 : 1) + between(80, 200));
  s.state = 'engage';
  s.until = now + between(2500, 5000);
  // weapon for the plan's range (deathmatch only; gun game locks weapons)
  if (prof.switchWeapons && room.mode !== 'gungame' && room.mode !== 'heroes') {
    const want = L.WEAPON_FOR_RANGE[plan.range];
    if (want && want !== bot.w) {
      bot.w = want;
      bot.switchUntil = now + 600;
      metricsOf(room, s.bid).switches++;
    }
  }
}

function endEngagement(room, bot, outcome) {
  const b = brainOf(room), s = bot.ai;
  if (!s || !s.eng) return;
  const e = s.eng;
  const m = b.models.get(e.tid);
  if (b.learn && m && outcome === 'lost') {
    m.bandit.update(e.ctx, e.plan.id, (e.dealt - e.taken) / 100, 0.5);
  }
  s.eng = null;
}

// kills and deaths by how the fight started (from an ambush, caught from behind, or anything else)
function fightTally(mt, origin, lost) { mt.fights = mt.fights || {}; (mt.fights[origin] = mt.fights[origin] || [0, 0])[lost]++; }

// Called by the server whenever anyone damages anyone (after health is reduced).
function onDamage(room, attackerId, victimId, dmg, killed) {
  const b = brainOf(room);
  const a = room.players.get(attackerId), v = room.players.get(victimId);
  if (!a || !v) return;
  const now = Date.now();
  // bot dealt damage
  if (a.bot && a.ai && a.ai.eng && a.ai.eng.tid === victimId) { a.ai.eng.dealt += dmg; a.ai.eng.pDealt += dmg; }
  if (a.bot && a.ai) TAC.windowEvent(a, 'dealt', dmg);
  if (v.bot && v.ai) TAC.windowEvent(v, 'taken', dmg);
  if (killed && a.bot && a.ai) TAC.windowEvent(a, 'kill', 1);
  if (killed && v.bot && v.ai) {
    TAC.windowEvent(v, 'death', 1);
    if (K.reloading(v, now)) metricsOf(room, victimId).kit.deathsReloading++;
  }
  // bot took damage
  if (v.bot) {
    v.ai = v.ai || {};
    v.ai.hurtAt = now;
    v.ai.lastAttacker = attackerId;
    if (v.ai.eng && v.ai.eng.tid === attackerId) { v.ai.eng.taken += dmg; v.ai.eng.pTaken += dmg; }
    if (!a.bot) { const m = modelOf(room, attackerId); m.damageToBots += dmg; m.hits++; }
  }
  if (!killed) return;
  studyLog(room, { type: 'kill', killer: attackerId, killerBot: !!a.bot, victim: victimId, weapon: a.w,
    dist: +Math.hypot(a.pos[0] - v.pos[0], a.pos[2] - v.pos[2]).toFixed(1) });
  if (a.bot && !v.bot) {
    // bot killed a human
    const mt = metricsOf(room, attackerId);
    const e = a.ai && a.ai.eng && a.ai.eng.tid === victimId ? a.ai.eng : null;
    const ttk = e ? (now - e.start) / 1000 : null;
    mt.kills++;
    mt.events.push({ t: now, type: 'kill' });
    fightTally(mt, e ? e.origin : 'other', 0);
    if (ttk !== null) mt.ttk.push(ttk);
    const m = modelOf(room, victimId);
    m.botKills++;
    m.recordFight('bot', adaptedLevel(room, victimId));
    if (ttk !== null) m.botTtk.push(ttk);
    if (e && (e.origin === 'ambush' || e.origin === 'backstab')) m.ambushWins++;
    if (b.learn && e) {
      m.bandit.update(e.ctx, e.plan.id, L.fightReward('kill', ttk));
      m.note(now, `killed ${v.name} in ${ttk.toFixed(1)} s with plan ${e.plan.id} \u2192 plan scored up`);
    }
    if (a.ai) a.ai.eng = null;
  }
  if (v.bot) {
    // a bot died
    const mt = metricsOf(room, victimId);
    const e = v.ai && v.ai.eng && v.ai.eng.tid === attackerId ? v.ai.eng : null;
    const ttd = e ? (now - e.start) / 1000 : (now - (v.ai.lifeStart || now)) / 1000;
    mt.deaths++;
    mt.events.push({ t: now, type: 'death' });
    fightTally(mt, e ? e.origin : 'unaware', 1);
    mt.ttd.push(ttd);
    if (!a.bot) {
      const m = modelOf(room, attackerId);
      const dist = Math.hypot(a.pos[0] - v.pos[0], a.pos[2] - v.pos[2]);
      m.playerKills++;
      if (e && (e.origin === 'ambush' || e.origin === 'backstab')) { m.ambushLosses++; if (b.learn && !m.ambushWorks()) m.note(now, 'ambushes are not working on this player; back to hunting'); }
      m.recordFight('player', adaptedLevel(room, attackerId));
      m.playerTtk.push(ttd);
      m.playerKillRanges.push(dist);
      m.weaponUse[a.w] = (m.weaponUse[a.w] || 0) + 1;
      if (b.learn) {
        m.addThreat(room.map, a.pos);
        m.dangerFor(room.map).add(v.pos[0], v.pos[1], v.pos[2], 2, now);
        m.dangerFor(room.map).add(a.pos[0], a.pos[1], a.pos[2], 1, now);
        if (e) m.bandit.update(e.ctx, e.plan.id, L.fightReward('death', ttd));
        const wname = { 1: 'rifle', 2: 'shotgun', 3: 'sniper', 4: 'deagle' }[a.w] || 'gun';
        m.note(now, `died to ${a.name} at ${dist.toFixed(0)} m (${wname}) after ${ttd.toFixed(1)} s` +
          (e ? `; plan ${e.plan.id} scored down` : '') + '; will avoid that spot and pre-aim it');
      }
    }
    if (v.ai) v.ai.eng = null;
  }
}

// ---------------------------------------------------------------- v1: unchanged v0.1 bot
const v1Api = (api) => ({ posBlocked: api.posBlocked, segmentBlocked: api.segmentBlocked, pickSpawn: api.pickSpawn,
  predict: (room, id, sec) => NEMESIS.predictPosition(room, id, sec) });

function tickV1(room, dt, api, bid, bot, alive) {
  if (bot.pos[1] > 0) bot.pos[1] = Math.max(0, bot.pos[1] - 9 * dt);
  const target = findTarget(room, api, bid, bot, alive, (b, id, o, d) => TACTICS_V1.canNotice(b, id, o, d));
  const move = TACTICS_V1.update(room, bid, bot, target ? [target.id, target.p] : null, dt, v1Api(api));
  if (target && move.shoot) maybeShoot(room, api, bid, bot, target, null);
  return { state: bot.ai ? bot.ai.state : 'patrol', moving: bot.ai && !['hold', 'engage'].includes(bot.ai.state) };
}

// ---------------------------------------------------------------- v2
function freshV2(bot, bid) {
  return { v: 2, bid, state: 'patrol', until: 0, life: bot.deaths, lifeStart: Date.now(), strafe: 1, strafeUntil: 0,
    canShootAt: 0, eng: null, seen: null, slideUntil: 0, slideCd: 0, sprint: false, lastPos: bot.pos.slice(),
    lastCheck: Date.now(), stuckN: 0, searches: 0, hurtAt: 0 };
}

function dangerCost(room, tid) {
  const b = brainOf(room);
  if (!on(room, 'danger') || !tid || !b.models.has(tid)) return null;
  const dm = b.models.get(tid).dangerFor(room.map);
  if (!dm.m.size) return null;
  const nav = navFor(room.map);
  return (n) => { const p = nav.pos(n); return dm.at(p[0], p[1], p[2]) * 0.3; };
}

function go(room, bot, goal, tid) {
  const nav = navFor(room.map), dc = dangerCost(room, tid), cc = bot.ai && bot.ai.campCost;
  if (bot.ai) bot.ai.campCost = null;
  return MOVE.routeTo(nav, bot, goal, cc ? (n) => cc(n) + (dc ? dc(n) : 0) : dc);
}

// A player who keeps camping the same spot facing the same way: come up behind them. Picks a spot
// 6-12 m behind the camp spot with a clear view of it, and routes there through cells outside the
// direction they face, so the approach stays out of their sight. Returns the goal or null.
function campFlank(room, api, bot, m) {
  const c = m.campSpot(room.map);
  if (!c || c.steady < 0.6 || Math.hypot(c.pos[0] - bot.pos[0], c.pos[2] - bot.pos[2]) < 6) return null;
  const nav = navFor(room.map), fx = -Math.sin(c.face), fz = -Math.cos(c.face);   // the way the camper looks
  for (let i = 0; i < 20; i++) {
    const a = c.face + between(-0.7, 0.7), r = between(6, 12);   // behind = opposite of where they look
    const n = nav.nearest(c.pos[0] + Math.sin(a) * r, c.pos[1], c.pos[2] + Math.cos(a) * r, 2);
    if (n < 0) continue;
    const p = nav.pos(n);
    if (Math.abs(p[1] - c.pos[1]) > 3) continue;
    if (fx * (p[0] - c.pos[0]) + fz * (p[2] - c.pos[2]) > 0) continue;   // still in front of them
    if (api.segmentBlocked(room.map, p[0], p[1] + 1.6, p[2], c.pos[0], c.pos[1] + 1.4, c.pos[2])) continue;
    bot.ai.campCost = (k) => {
      const q = nav.pos(k), dx = q[0] - c.pos[0], dz = q[2] - c.pos[2], d = Math.hypot(dx, dz) || 1;
      return d < 35 && (fx * dx + fz * dz) / d > 0.2 ? 4 : 0;   // cells in their view cone cost more
    };
    bot.ai.campApproach = { spot: c.pos, at: Date.now() };
    metricsOf(room, bot.ai.bid).campFlanks = (metricsOf(room, bot.ai.bid).campFlanks || 0) + 1;
    m.note(Date.now(), `player keeps camping one spot facing the same way: coming up from behind`);
    return p;
  }
  return null;
}

// a spot near the bot that the threat cannot see
function coverSpot(room, api, bot, threat) {
  const nav = navFor(room.map);
  let best = null, bestScore = Infinity;
  for (let i = 0; i < 28; i++) {
    const a = Math.random() * Math.PI * 2, r = between(2.5, 10);
    const n = nav.nearest(bot.pos[0] + Math.cos(a) * r, bot.pos[1], bot.pos[2] + Math.sin(a) * r, 2);
    if (n < 0) continue;
    const p = nav.pos(n);
    if (Math.abs(p[1] - bot.pos[1]) > 3) continue;
    if (!api.segmentBlocked(room.map, threat[0], threat[1] + 1.6, threat[2], p[0], p[1] + 1.4, p[2])) continue;
    const dT = Math.hypot(p[0] - threat[0], p[2] - threat[2]);
    if (dT < 5) continue;
    const score = Math.hypot(p[0] - bot.pos[0], p[2] - bot.pos[2]) + nav.tight[n] * -0.3;
    if (score < bestScore) { bestScore = score; best = p; }
  }
  return best;
}

// a spot with a clear view of `spot` at roughly the wanted range
function viewSpot(room, api, bot, spot, band, maxR = 8) {
  const nav = navFor(room.map);
  let best = null, bestScore = Infinity;
  for (let i = 0; i < 28; i++) {
    const a = Math.random() * Math.PI * 2, r = between(1, maxR);
    const n = nav.nearest(bot.pos[0] + Math.cos(a) * r, bot.pos[1], bot.pos[2] + Math.sin(a) * r, 2);
    if (n < 0) continue;
    const p = nav.pos(n);
    if (api.segmentBlocked(room.map, p[0], p[1] + 1.6, p[2], spot[0], spot[1] + 1.4, spot[2])) continue;
    const dT = Math.hypot(p[0] - spot[0], p[2] - spot[2]);
    const score = Math.abs(dT - (band[0] + band[1]) / 2) + r * 0.25;
    if (score < bestScore) { bestScore = score; best = p; }
  }
  return best;
}

// Where to wait for a player predicted to come through `watch` heading along `dir`. Like a person
// holding an off-angle, it prefers a spot the player cannot see on the way in but that sees the
// path just after `watch`, so the player walks past and is caught from behind. Falls back to any
// spot 6-16 m away with a clear view of `watch`.
function ambushSpot(room, api, watch, dir) {
  const nav = navFor(room.map), eye = 1.6, chest = 1.4;
  const blocked = (a, b) => api.segmentBlocked(room.map, a[0], a[1] + eye, a[2], b[0], b[1] + chest, b[2]);
  let fallback = null;
  const up = dir ? [watch[0] - dir[0] * 8, watch[1], watch[2] - dir[1] * 8] : null;
  const down = dir ? [watch[0] + dir[0] * 6, watch[1], watch[2] + dir[1] * 6] : null;
  for (let i = 0; i < 36; i++) {
    const a = Math.random() * Math.PI * 2, r = between(6, 16);
    const n = nav.nearest(watch[0] + Math.cos(a) * r, watch[1], watch[2] + Math.sin(a) * r, 2);
    if (n < 0) continue;
    const p = nav.pos(n);
    if (Math.abs(p[1] - watch[1]) > 4) continue;
    if (dir) {
      const behind = ((p[0] - down[0]) * dir[0] + (p[2] - down[2]) * dir[1]) / (Math.hypot(p[0] - down[0], p[2] - down[2]) || 1);
      if (behind < -0.3 && !blocked(p, down) && blocked(up, p)) return { spot: p, aim: down, backstab: true };
    }
    if (!fallback && !blocked(p, watch)) fallback = { spot: p, aim: watch, backstab: false };
  }
  return fallback;
}

// a reachable spot to the side of the target (flank), at the plan's range
function flankSpot(room, bot, t, band) {
  const nav = navFor(room.map);
  const ang = Math.atan2(bot.pos[2] - t.pos[2], bot.pos[0] - t.pos[0]);
  const side = Math.random() < 0.5 ? 1 : -1;
  for (let i = 0; i < 10; i++) {
    const a = ang + side * between(1.1, 1.9), r = between(band[0], band[1]);
    const n = nav.nearest(t.pos[0] + Math.cos(a) * r, t.pos[1], t.pos[2] + Math.sin(a) * r, 2);
    if (n >= 0) return nav.pos(n);
  }
  return null;
}

function patrolGoal(room, api, bot, tid) {
  const b = brainOf(room), nav = navFor(room.map), s = bot.ai;
  s.ambush = null; s.campApproach = null;
  if (on(room, 'camp')) for (const m of b.models.values()) { const g = campFlank(room, api, bot, m); if (g) return g; }
  // intercept: head for where the player will probably be a few seconds from now
  // (only once its path predictions have proven right; an unproven guess walks it into the player)
  const m0 = s && s.seen ? b.models.get(s.seen.tid) : null;
  if (on(room, 'intercept') && s && s.seen && Date.now() - s.seen.at < 20000 && m0 && m0.predConfident()) {
    const m = m0;
    const p = m ? m.predictPath(room.map, s.seen.pos, (Date.now() - s.seen.at) / 1000 + 4, seenPrev(s)) : null;
    if (p && Math.hypot(p[0] - bot.pos[0], p[2] - bot.pos[2]) > 6) {
      const n = nav.nearest(p[0], p[1], p[2], 4);
      // once the prediction has proven itself, wait for the player there instead of walking into them
      const a = n >= 0 && m.predConfident() && m.ambushWorks() ? ambushSpot(room, api, nav.pos(n), m.flowAt(room.map, p[0], p[1], p[2])) : null;
      if (a) { s.ambush = { ...a, hold: 2500 + 5000 * m.predHit }; return a.spot; }
      if (n >= 0) return nav.pos(n);
    }
  }
  // camp the player's usual route: a busy spot they always pass in the same direction
  if (on(room, 'intercept') && Math.random() < 0.5) {
    for (const m of b.models.values()) {
      if (!m.predConfident() || !m.ambushWorks()) continue;
      const cells = m.heatFor(room.map).top(12).filter((c) => Math.hypot(c[0] - bot.pos[0], c[2] - bot.pos[2]) < 45);
      const c = cells[Math.floor(Math.random() * Math.min(4, cells.length))];
      const dir = c ? m.flowAt(room.map, c[0], c[1], c[2]) : null;
      const n = c && dir ? nav.nearest(c[0], c[1], c[2], 3) : -1;
      const a = n >= 0 ? ambushSpot(room, api, nav.pos(n), dir) : null;
      if (a && Math.hypot(a.spot[0] - bot.pos[0], a.spot[2] - bot.pos[2]) > 4) { s.ambush = { ...a, hold: 5000 + 6000 * m.predHit }; return a.spot; }
    }
  }
  if (on(room, 'patrol')) {
    // go where the opponent usually travels
    const ids = tid ? [tid] : [...b.models.keys()];
    for (const id of ids) {
      const m = b.models.get(id);
      if (!m) continue;
      const heat = m.heatFor(room.map);
      if (heat.total() > 6 && Math.random() < 0.7) {
        const c = heat.sample(rand);
        if (c && Math.hypot(c[0] - bot.pos[0], c[2] - bot.pos[2]) > 6) {   // a goal right here would leave the bot standing still
          const n = nav.nearest(c[0] + between(-2, 2), c[1], c[2] + between(-2, 2), 4);
          if (n >= 0) return nav.pos(n);
        }
      }
    }
  }
  for (let i = 0; i < 6; i++) {
    const n = nav.randomNode(rand);
    if (n >= 0 && (i === 5 || Math.hypot(nav.pos(n)[0] - bot.pos[0], nav.pos(n)[2] - bot.pos[2]) > 6)) return nav.pos(n);
  }
  return null;
}

// Where to look while moving, so first contact tends to happen in front of the bot:
//  1. if the player was seen recently, where they probably are now (their usual path and speed)
//  2. otherwise the visible spot they are most likely to appear from (heat map, nearer and hotter is better)
function likelyContact(room, api, bot, s) {
  const b = brainOf(room), now = Date.now();
  if (!on(room, 'look')) return null;
  if (s.look && now - s.look.at < 400) return s.look.p;
  const m0 = s.seen ? b.models.get(s.seen.tid) : null;
  if (m0 && now - s.seen.at < 20000) {
    const p = m0.predictPath(room.map, s.seen.pos, (now - s.seen.at) / 1000, seenPrev(s));
    if (p && Math.hypot(p[0] - bot.pos[0], p[2] - bot.pos[2]) > 3) { s.look = { p, at: now }; return p; }
  }
  let best = null, bestScore = 0;
  for (const m of b.models.values()) {
    for (const c of m.heatFor(room.map).top(24)) {
      const d = Math.hypot(c[0] - bot.pos[0], c[2] - bot.pos[2]);
      if (d < 4 || d > 32) continue;
      const score = c[3] / (4 + d);
      if (score <= bestScore) continue;
      if (api.segmentBlocked(room.map, bot.pos[0], bot.pos[1] + 1.6, bot.pos[2], c[0], c[1] + 1.4, c[2])) continue;
      best = c; bestScore = score;
    }
  }
  s.look = { p: best, at: now };
  return best;
}

function m0Note(room, s, text) {
  const m = s.seen ? brainOf(room).models.get(s.seen.tid) : null;
  if (m && (!m._ambushNoteAt || Date.now() - m._ambushNoteAt > 15000)) { m._ambushNoteAt = Date.now(); m.note(Date.now(), text); }
}

// What a person would hear: gunshots within 40 m and running footsteps within 14 m. Sound gives a
// rough direction (a few meters off), not an exact position.
function hear(room, bot, s, alive, now) {
  if (s.heard && now - s.heard.at < 600) return s.heard;
  const b = brainOf(room);
  let best = null, bestD = Infinity;
  for (const [oid, o] of alive) {
    if (o.bot) continue;
    const d = Math.hypot(o.pos[0] - bot.pos[0], o.pos[2] - bot.pos[2]);
    const m = b.models.get(oid);
    const shot = m && m.lastShot && now - m.lastShot.at < 800 && d < 40;
    const steps = o.spr && !o.sl && d < 14;
    if ((shot || steps) && d < bestD) { bestD = d; best = { tid: oid, shot, pos: [o.pos[0] + between(-3, 3), o.pos[1], o.pos[2] + between(-3, 3)], at: now }; }
  }
  if (best) s.heard = best;
  return best;
}

// the sighting about a second before the last one, if it is the same player and the same run of sightings
function seenPrev(s) { return s.seenTrail && s.seen && s.seenTrail.tid === s.seen.tid ? s.seenTrail.prev : null; }

function enter(s, state, ms) { s.state = state; s.until = Date.now() + ms; }

function tickV2(room, dt, api, bid, bot, alive) {
  const b = brainOf(room), nav = navFor(room.map), now = Date.now();
  if (!bot.ai || bot.ai.v !== 2 || bot.ai.life !== bot.deaths || bot.ai.map !== room.map) {
    const hurtAt = bot.ai ? bot.ai.hurtAt : 0;
    bot.ai = freshV2(bot, bid);
    bot.ai.map = room.map;
    bot.ai.hurtAt = hurtAt;
    MOVE.snap(nav, bot);
    bot.route = null;
  }
  const s = bot.ai;
  const useKit = room.nemesisKit !== false;   // false = the v0.4 bot (no planner, endless ammo), for comparison
  if (useKit) K.tickAmmo(bot, now);
  const blinded = K.blind(bot, now);
  const notice = (q, id, o, d) => !blinded && d <= K.sightRange(room, q, o, d, now) && canNotice(q, id, o, d);
  const target = findTarget(room, api, bid, bot, alive, notice);
  const tid = target ? target.id : s.eng ? s.eng.tid : s.seen ? s.seen.tid : null;
  const prof = profileFor(room, tid);
  let speed = SPEED.walk, wantMove = false, shoot = false;
  s.sprint = false;

  // --- engagement start / partial learning every 1.5 s ---
  if (target) {
    if (!s.eng || s.eng.tid !== target.id || now - s.eng.lastSeen > 6000) { endEngagement(room, bot, 'lost'); startEngagement(room, bot, target, prof); }
    s.eng.lastSeen = now;
    // where it saw the player about a second ago too, for sequence prediction
    if (!s.seenTrail || s.seenTrail.tid !== target.id || now - s.seenTrail.at >= 1000)
      s.seenTrail = { tid: target.id, prev: s.seenTrail && s.seenTrail.tid === target.id && now - s.seenTrail.at < 2500 ? s.seenTrail.cur : null, cur: target.p.pos.slice(), at: now };
    s.seen = { tid: target.id, pos: target.p.pos.slice(), at: now };
    if (!['engage', 'cover', 'act'].includes(s.state)) enter(s, 'engage', between(2500, 5000));
    // is the player holding one spot? (a frag forces them out)
    if (!s.holdRef || Math.hypot(target.p.pos[0] - s.holdRef[0], target.p.pos[2] - s.holdRef[2]) > 1.5) { s.holdRef = target.p.pos.slice(); s.holdSince = now; }
  } else if (s.eng && now - s.eng.lastSeen > 6000) {
    endEngagement(room, bot, 'lost');
  }
  if (s.eng && b.learn && now - s.eng.lastPartial > 1500) {
    const m = b.models.get(s.eng.tid);
    if (m && (s.eng.pDealt || s.eng.pTaken)) m.bandit.update(s.eng.ctx, s.eng.plan.id, (s.eng.pDealt - s.eng.pTaken) / 100, 0.25);
    s.eng.pDealt = 0; s.eng.pTaken = 0; s.eng.lastPartial = now;
  }
  if (s.eng && b.models.has(s.eng.tid)) b.models.get(s.eng.tid).engagedSeconds += dt;
  const plan = s.eng ? s.eng.plan : null;
  const band = plan ? L.RANGES[plan.range] : [9, 20];

  // --- heard someone: gunfire draws it in, footsteps make it look ---
  const heard = !target ? hear(room, bot, s, alive, now) : null;
  if (heard && heard.shot && ['patrol', 'search', 'ambush'].includes(s.state) && !(s.seen && now - s.seen.at < 3000)) {
    s.seen = { tid: heard.tid, pos: heard.pos, at: now };
    enter(s, 'hunt', 8000); s.searches = 0; s.ambush = null;
    go(room, bot, heard.pos, heard.tid);
  }

  // --- lost sight: hunt where the model predicts the target went ---
  if (!target && s.seen && ['engage', 'peek'].includes(s.state) && now - s.seen.at > 700) {
    const guess = NEMESIS.predictPosition(room, s.seen.tid, 1.0);
    const goal = guess ? [guess[0], s.seen.pos[1], guess[1]] : s.seen.pos;
    enter(s, 'hunt', 8000);
    s.searches = 0;
    if (!go(room, bot, goal, s.seen.tid)) go(room, bot, s.seen.pos, s.seen.tid);
  }

  // --- v0.5 tactical planner: what in its kit is worth using right now ---
  const mt0 = metricsOf(room, bid), mdl = tid ? b.models.get(tid) : null;
  const ctx = { b, s, m: mdl, prof, target, now, learn: on(room, 'tools'), plan, metrics: mt0,
    predict: (sec) => (on(room, 'intercept') && mdl && s.seen ? mdl.predictPath(room.map, s.seen.pos, sec, seenPrev(s)) : null),
    cover: () => (target ? coverSpot(room, api, bot, target.p.pos) : null), face: (x, z) => face(bot, x, z) };
  TAC.closeWindows(room, bot, mdl, ctx.learn);
  if (useKit && s.eng && (!s.windows || !s.windows.length) && now - (s.baseAt || 0) > 4000) { s.baseAt = now; TAC.openWindow(s, 'base', 4000, s.eng.tid); }
  if (blinded && s.state !== 'act' && !s.blindReact) {   // blinded: back off to cover, like a person would
    s.blindReact = true;
    const c = s.seen ? coverSpot(room, api, bot, s.seen.pos) : null;
    if (c && go(room, bot, c, tid)) enter(s, 'cover', 2500);
  }
  if (!blinded) s.blindReact = false;
  if (useKit && s.flashPush && now >= s.flashPush.popAt) {
    const fp = s.flashPush; s.flashPush = null;
    TAC.begin(room, api, bid, bot, { type: 'punish', u: 6, push: true, why: 'flash popped: pushing in while the player is blind', tid: s.seen && s.seen.tid, at: fp.spot }, ctx);
  }
  const choice = useKit ? TAC.think(room, api, bid, bot, ctx) : null;
  if (choice) {
    const r = TAC.begin(room, api, bid, bot, choice, ctx);
    if (r) mt0.kit.decisions[choice.type] = (mt0.kit.decisions[choice.type] || 0) + 1;
  }

  switch (s.state) {
    case 'act': {
      const r = TAC.step(room, api, bid, bot, ctx, dt);
      wantMove = r.wantMove;
      shoot = r.shoot && !!target && now >= s.canShootAt;
      if (r.done) { s.act = null; enter(s, target ? 'engage' : 'patrol', target ? between(2000, 4000) : 0); if (!target) bot.route = null; }
      break;
    }
    case 'engage': {
      const t = target ? target.p : { pos: s.seen ? s.seen.pos : bot.pos };
      const dx = t.pos[0] - bot.pos[0], dz = t.pos[2] - bot.pos[2], dist = Math.hypot(dx, dz) || 1;
      const rx = dx / dist, rz = dz / dist;
      if (plan && plan.approach === 'flank' && dist > band[1] + 2 && !s.flanked) {
        const f = flankSpot(room, bot, t, band);
        s.flanked = true;
        if (f && go(room, bot, f, tid)) { enter(s, 'flank', 6000); break; }
      }
      // strafe on an irregular rhythm, keep the plan's range
      if (now > s.strafeUntil) {
        s.strafe = Math.random() < 0.75 ? -s.strafe : s.strafe;
        s.strafeUntil = now + between(350, 1200);
        if (Math.random() < prof.jump && MOVE.jump(bot, 0.9)) metricsOf(room, bid).jumps++;
      }
      const keep = dist > band[1] ? 0.9 : dist < band[0] ? -0.9 : plan && plan.approach === 'push' ? 0.25 : 0;
      let mx = -rz * s.strafe + rx * keep, mz = rx * s.strafe + rz * keep;
      const ml = Math.hypot(mx, mz) || 1; mx /= ml; mz /= ml;
      // slide in when pushing toward the plan's range
      if (keep > 0.5 && now > s.slideCd && Math.random() < prof.slide * dt * 2) {
        s.slideUntil = now + 550; s.slideCd = now + 3000; metricsOf(room, bid).slides++;
      }
      const sp = now < s.slideUntil ? SPEED.slide : SPEED.strafe * (bot.ads ? 0.55 : 1);   // slower while aiming down sights
      if (!MOVE.tryMove(nav, bot, mx * sp * dt, mz * sp * dt)) { s.strafe = -s.strafe; s.strafeUntil = now + between(300, 800); }
      face(bot, t.pos[0], t.pos[2]);
      if (target) pitchTo(bot, target.p);
      shoot = !!target && now >= s.canShootAt;
      const hurt = bot.hp < 50 && now - (s.hurtAt || 0) < 400;
      if (now > s.until || (hurt && Math.random() < 0.6)) {
        const c = coverSpot(room, api, bot, t.pos);
        if (c && go(room, bot, c, tid)) enter(s, 'cover', 4500);
        else s.until = now + between(2000, 4000);
      }
      break;
    }
    case 'flank': {
      speed = SPEED.sprint; s.sprint = true; wantMove = true;
      const r = MOVE.follow(nav, bot, speed, dt);
      if (bot.moveDir) face(bot, bot.pos[0] + bot.moveDir[0], bot.pos[2] + bot.moveDir[1]);
      if (r !== 'moving' || now > s.until) enter(s, 'engage', between(2500, 4500));
      break;
    }
    case 'cover': {
      speed = SPEED.sprint; s.sprint = true; wantMove = true;
      const r = MOVE.follow(nav, bot, speed, dt);
      if (bot.moveDir) face(bot, bot.pos[0] + bot.moveDir[0], bot.pos[2] + bot.moveDir[1]);
      if (r !== 'moving' || now > s.until) enter(s, 'hold', between(800, 1800));
      break;
    }
    case 'hold': {
      if (s.seen) face(bot, s.seen.pos[0], s.seen.pos[2]);
      if (target && target.dist < 7) { enter(s, 'engage', between(2000, 4000)); break; }
      if (now > s.until) {
        const spot = s.seen ? s.seen.pos : bot.pos;
        const p = viewSpot(room, api, bot, spot, band, 7);
        if (p && go(room, bot, p, tid)) { enter(s, 'peek', 3000); s.canShootAt = now + 150; }
        else enter(s, 'patrol', 0);
      }
      break;
    }
    case 'peek': {
      wantMove = true;
      const r = MOVE.follow(nav, bot, SPEED.walk, dt);
      if (s.seen) face(bot, s.seen.pos[0], s.seen.pos[2]);
      if (r !== 'moving' || now > s.until) enter(s, 'hunt', 0);
      break;
    }
    case 'ambush': {   // stand still, aimed at the spot the player is predicted to come through
      if (heard) face(bot, heard.pos[0], heard.pos[2]);
      else if (s.ambush) face(bot, s.ambush.aim[0], s.ambush.aim[2]);
      if (now > s.until || !s.ambush) { s.ambush = null; enter(s, 'patrol', 0); bot.route = null; }
      break;
    }
    case 'hunt':
    case 'search': {
      speed = SPEED.sprint; s.sprint = true; wantMove = true;
      const r = bot.route ? MOVE.follow(nav, bot, speed, dt) : 'arrived';
      if (heard) face(bot, heard.pos[0], heard.pos[2]);
      else if (bot.moveDir) face(bot, bot.pos[0] + bot.moveDir[0], bot.pos[2] + bot.moveDir[1]);
      if (r !== 'moving' || now > s.until) {
        if (s.searches >= 3 || !s.seen) { enter(s, 'patrol', 0); bot.route = null; break; }
        s.searches++;
        // search around the last sighting; with learning, prefer where this player usually goes
        let goal = null;
        const m = on(room, 'search') && s.seen ? b.models.get(s.seen.tid) : null;
        if (m) {
          const near = m.heatFor(room.map).top(30).filter((c) => Math.hypot(c[0] - s.seen.pos[0], c[2] - s.seen.pos[2]) < 25);
          if (near.length) { const c = near[Math.floor(Math.random() * Math.min(5, near.length))]; goal = [c[0], c[1], c[2]]; }
        }
        if (!goal) { const a = Math.random() * Math.PI * 2, d = between(3, 8); goal = [s.seen.pos[0] + Math.cos(a) * d, s.seen.pos[1], s.seen.pos[2] + Math.sin(a) * d]; }
        enter(s, 'search', 5000);
        go(room, bot, goal, s.seen.tid);
      }
      break;
    }
    default: {   // patrol
      s.flanked = false;
      if (!bot.route || now > s.until || bot.route.i >= bot.route.pts.length) {
        const g = patrolGoal(room, api, bot, null);
        s.until = now + 20000;
        if (g) go(room, bot, g, null);
        s.sprintLeg = s.campApproach ? false : prof === L.PROFILES.beginner ? Math.random() < 0.3 : Math.random() < 0.8;
      }
      speed = s.sprintLeg ? SPEED.sprint : SPEED.walk;
      s.sprint = s.sprintLeg;
      wantMove = true;
      const r = MOVE.follow(nav, bot, speed, dt);
      if (r === 'arrived' && s.ambush) {
        bot.route = null;
        enter(s, 'ambush', s.ambush.hold);
        metricsOf(room, bid).ambushes++;
        m0Note(room, s, 'waiting where the player usually comes through');
        break;
      }
      if (r === 'arrived' || r === 'blocked') bot.route = null;
      // check the spots this player killed it from (pre-aim), otherwise look where it walks
      let looked = false;
      if (heard) { face(bot, heard.pos[0], heard.pos[2]); looked = true; }
      if (!looked && s.campApproach && Math.hypot(s.campApproach.spot[0] - bot.pos[0], s.campApproach.spot[2] - bot.pos[2]) < 22) {
        face(bot, s.campApproach.spot[0], s.campApproach.spot[2]); looked = true;
      }
      if (!looked && on(room, 'threats') && prof.preaim) {
        for (const [id, m] of b.models) {
          for (const th of m.threatsFor(room.map)) {
            const d = Math.hypot(th[0] - bot.pos[0], th[2] - bot.pos[2]);
            if (d < 22 && d > 3 && !api.segmentBlocked(room.map, bot.pos[0], bot.pos[1] + 1.6, bot.pos[2], th[0], th[1] + 1.4, th[2])) {
              face(bot, th[0], th[2]); looked = true; break;
            }
          }
          if (looked) break;
        }
      }
      if (!looked && on(room, 'look')) { const lk = likelyContact(room, api, bot, s); if (lk) { face(bot, lk[0], lk[2]); looked = true; } }
      if (!looked && bot.moveDir) face(bot, bot.pos[0] + bot.moveDir[0], bot.pos[2] + bot.moveDir[1]);
    }
  }

  bot.ads = useKit && TAC.wantsAds(bot, target, wantMove);
  const near = s.seen && now - s.seen.at < 8000 && Math.hypot(s.seen.pos[0] - bot.pos[0], s.seen.pos[2] - bot.pos[2]) < 22;
  bot.fl = useKit && TAC.wantsLight(room, bot, s, prof, now, near);
  if (bot.fl) mt0.kit.lightSecs += dt;
  bot.wj = now - (bot.wjAt || 0) < 400;
  turnToward(bot, (prof.turn || 600) * (bot.ads ? 0.7 : 1), dt);
  MOVE.settle(nav, bot, dt);
  if (shoot && target) maybeShoot(room, api, bid, bot, target, prof);
  bot.spr = s.sprint && wantMove;
  bot.sl = now < s.slideUntil;
  bot.state = s.state;

  // stuck detection: wanted to move but went nowhere for 1 s -> replan
  if (now - s.lastCheck >= 1000) {
    const moved = Math.hypot(bot.pos[0] - s.lastPos[0], bot.pos[2] - s.lastPos[2]);
    if (wantMove && moved < 0.3) {
      s.stuckN++;
      if (s.stuckN >= 2) { MOVE.snap(nav, bot); bot.route = null; s.until = 0; if (s.state !== 'patrol') enter(s, 'patrol', 0); s.stuckN = 0; }
      else if (bot.route && bot.route.goal) go(room, bot, bot.route.goal, tid);
    } else s.stuckN = 0;
    s.lastCheck = now;
    s.lastPos = bot.pos.slice();
  }
  return { state: s.state, moving: wantMove };
}

// ---------------------------------------------------------------- main entry
// Study mode (NEMESIS_STUDY_LOG=file.jsonl): every 5 s, the score and the bot's read of each player.
const STUDY = process.env.NEMESIS_STUDY_LOG ? require('fs').createWriteStream(process.env.NEMESIS_STUDY_LOG, { flags: 'a' }) : null;
function studyLog(room, rec) {
  if (STUDY) STUDY.write(JSON.stringify({ t: Date.now(), room: room.code, map: room.map, version: brainOf(room).version, learn: brainOf(room).learn, ...rec }) + '\n');
}

function tickBots(room, dt, api) {
  const b = brainOf(room);
  b.tick++;
  learnerTick(room, dt, b);
  K.tickNades(room, dt, api, { onDetonate });
  if (STUDY && b.tick % 100 === 0) {
    const score = [...room.players.entries()].filter(([, q]) => q.inGame && !q.spectator).map(([id, q]) => ({ id, bot: !!q.bot, kills: q.kills, deaths: q.deaths }));
    studyLog(room, { type: 'tick', score, models: [...b.models.entries()].map(([id, m]) => ({ id, ...m.summary() })) });
  }
  const alive = [...room.players.entries()].filter(([, q]) => q.inGame && !q.dead && !q.spectator);
  for (const [bid, bot] of room.players) {
    if (!bot.bot || !bot.inGame || bot.dead) continue;
    const mt = metricsOf(room, bid);
    const before = bot.pos.slice(), ry0 = bot.ry || 0;
    const r = b.version === 1 ? tickV1(room, dt, api, bid, bot, alive) : tickV2(room, dt, api, bid, bot, alive);
    // metrics (same rules for v1 and v2)
    mt.aliveSecs += dt;
    const mv = Math.hypot(bot.pos[0] - before[0], bot.pos[2] - before[2]);
    if (r.moving) {
      mt.moveSecs += dt;
      mt._win = (mt._win || 0) + mv; mt._winT = (mt._winT || 0) + dt;
      if (mt._winT >= 1) {
        if (mt._win < 0.3) { mt.stuck += mt._winT; mt.stuckBy = mt.stuckBy || {}; mt.stuckBy[r.state] = (mt.stuckBy[r.state] || 0) + mt._winT; }
        mt._win = 0; mt._winT = 0;
      }
    }
    if (bot.spr) mt.sprintSecs += dt;
    // turns faster than even a pro player flicks (over 2000 deg/s), e.g. snapping straight round
    const turn = Math.abs(Math.atan2(Math.sin((bot.ry || 0) - ry0), Math.cos((bot.ry || 0) - ry0))) * 180 / Math.PI;
    if (dt > 0 && turn / dt > 2000) mt.snapTurns = (mt.snapTurns || 0) + 1;
    mt.cells.add(`${Math.floor(bot.pos[0] / 2)},${Math.floor(bot.pos[2] / 2)},${Math.round(bot.pos[1] / 2.5)}`);
  }
}

// A grenade went off: score it for the thrower, and count who dodged it.
function onDetonate(room, r) {
  const b = brainOf(room), owner = room.players.get(r.owner);
  if (owner && owner.bot && b.metrics.has(r.owner)) {
    const mt = metricsOf(room, r.owner), enemies = r.hits.filter((h) => h.id !== r.owner && !(room.players.get(h.id) || {}).bot);
    if (r.kind === 'frag') {
      const dmg = enemies.reduce((a, h) => a + h.dmg, 0);
      if (dmg) { mt.kit.fragHits++; mt.kit.fragDmg += dmg; }
      if (enemies.some((h) => { const q = room.players.get(h.id); return q && q.hp <= 0; })) mt.kit.fragKills++;
      const tid = enemies[0] ? enemies[0].id : owner.ai && owner.ai.seen ? owner.ai.seen.tid : null;
      const m = tid ? b.models.get(tid) : null;
      if (m && dmg) m.note(Date.now(), `grenade hit the player for ${dmg}`);
    } else if (enemies.some((h) => h.k > 0.3)) mt.kit.flashBlinded++;
  }
  if (owner && !owner.bot && r.kind === 'frag') {
    for (const [bid, q] of room.players) {
      if (!q.bot || !q.ai || !b.metrics.has(bid)) continue;
      const mt = metricsOf(room, bid), hit = r.hits.find((h) => h.id === bid);
      if (Math.hypot(q.pos[0] - r.pos[0], q.pos[2] - r.pos[2]) < K.NADES.frag.radius + 4 || hit) mt.kit.nadesFaced++;
      if (hit) mt.kit.nadeDmgTaken += hit.dmg;
      if (q.ai.act && q.ai.act.type === 'evade' || q.ai.evadedAt && Date.now() - q.ai.evadedAt < 3000) mt.kit[hit ? 'evadeFail' : 'evadeOk']++;
    }
  }
}

// Facing check at the moment a delayed shot fires (called from nemesis-bot.js).
function onShotFired(room, bid, bot, aim) {
  const b = brainOf(room), mt = metricsOf(room, bid);
  const fx = -Math.sin(bot.ry || 0), fz = -Math.cos(bot.ry || 0);
  const dx = aim[0] - bot.pos[0], dz = aim[1] - bot.pos[2], d = Math.hypot(dx, dz) || 1;
  const angle = (Math.acos(Math.max(-1, Math.min(1, (fx * dx + fz * dz) / d))) * 180) / Math.PI;
  if (angle > 30) mt.facingErr++;
  if (b.version === 1) { mt.shots++; if (angle > 30) mt.firedAway++; return true; }   // v0.1 fired regardless (the bug)
  if (angle > 35) { mt.cancelled++; return false; }       // v0.2: turned away during the reaction delay
  if (angle > 30) mt.firedAway++;
  bot.ry = Math.atan2(-dx, -dz);
  mt.shots++;
  return true;
}

function onShotHit(room, bid) { metricsOf(room, bid).hits++; }

// A human fired. Counts toward their accuracy, and the first shot of each fight gives a reaction time.
function onPlayerShot(room, id) {
  const b = brainOf(room);
  if (!b.models.has(id) && !room.players.has(id)) return;
  const m = modelOf(room, id), now = Date.now();
  m.shots++;
  const q = room.players.get(id);
  if (q) m.lastShot = { pos: q.pos.slice(), at: now };
  if (m.fightStart && !m.fightShot) { m.fightShot = true; m.reactions.push((now - m.fightStart) / 1000); if (m.reactions.length > 30) m.reactions.shift(); }
}

// Lock the bot's facing toward its aim point for the reaction delay of a queued shot.
function lockAim(bot, aim, ms) {
  if (bot.ai && bot.ai.v === 2) bot.ai.aimLock = { until: Date.now() + ms, x: aim[0], z: aim[1] };
}

// Everything the AI view needs to show what this bot is thinking.
function povExtras(room, botId, targetId) {
  const b = brainOf(room), bot = room.players.get(botId);
  if (!bot) return {};
  const s = bot.ai || {};
  const out = {
    version: b.version, learn: b.learn,
    botState: s.state || 'patrol', botRy: bot.ry || 0, botPitch: bot.pitch || 0,
    botFlags: { spr: !!bot.spr, sl: !!bot.sl, air: !!bot.air, w: bot.w },
    botGoal: bot.route && bot.route.goal ? [bot.route.goal[0], bot.route.goal[2]] : null,
    route: bot.route ? bot.route.pts.slice(bot.route.i, bot.route.i + 40).map((p) => [+p[0].toFixed(1), +p[1].toFixed(1), +p[2].toFixed(1)]) : [],
    plan: s.eng ? s.eng.plan.id : null,
    why: s.campApproach && Date.now() - s.campApproach.at < 20000 && !s.act ? 'player keeps camping one spot facing the same way: coming up from behind' : s.why && Date.now() - (s.whyAt || 0) < 4000 ? s.why : null, options: s.options || [], act: s.act ? s.act.type : null,
    kit: bot.kit ? { ammo: bot.kit.ammo[bot.w], mag: K.WEAPONS[bot.w].mag, frag: bot.kit.nades.frag, flash: bot.kit.nades.flash, rel: !!bot.rel, ads: !!bot.ads, fl: !!bot.fl } : null,
    lifeSecs: s.lifeStart ? Math.round((Date.now() - s.lifeStart) / 1000) : 0,
  };
  const mt = b.metrics.get(botId);
  if (mt) out.score = { kills: mt.kills, deaths: mt.deaths, lives: mt.deaths + 1 };
  const m = targetId ? b.models.get(targetId) : null;
  if (m) {
    out.expertise = { level: m.level, score: m.skillScore, confidence: m.confidence };
    out.habits = m.summary();
    out.lessons = m.lessons.slice(0, 4).map((l) => l.text);
    if (s.eng) out.planTable = m.bandit.table(s.eng.ctx).sort((x, y) => y.value - x.value).slice(0, 4);
    if (!b.learnedSentAt || Date.now() - b.learnedSentAt >= 1000) {
      b.learnedSentAt = Date.now();
      out.learned = {
        heat: m.heatFor(room.map).top(80).map((c) => c.map((v) => +v.toFixed(2))),
        danger: m.dangerFor(room.map).top(30).map((c) => c.map((v) => +v.toFixed(2))),
        threats: m.threatsFor(room.map).map((p) => p.map((v) => +v.toFixed(2))),
      };
    }
  }
  return out;
}

function resetLearning(room) { const b = brainOf(room); b.models.clear(); }

module.exports = { onDetonate, tickBots, onDamage, onShotFired, onShotHit, onPlayerShot, lockAim, povExtras, resetLearning, brainOf, modelOf, metricsOf, legacy };
