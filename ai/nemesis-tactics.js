'use strict';
// Nemesis tactical planner (v0.5): the bot knows its kit and chooses when to use each piece.
//
// Every 250 ms it lists what it could do right now, scores each option (utility), and takes the
// best one if it beats carrying on with its current plan. Each option says what it needs (a
// grenade left, a wall beside it, line of sight...), what it costs, and why it is worth it, so
// every choice can be explained in the AI view. With learning on, every tool also has a score per
// player (did it work on THIS player?), learned the same way as the fight plans.
//
//   evade        a frag it noticed will catch it: run to a spot outside the blast or behind cover
//   look away    a flashbang it noticed is about to pop in view: turn its back to it
//   reload       empty: swap to the pistol if the fight is close, otherwise reload (from cover if it can)
//   reload early half empty and nobody around: top up before the next fight
//   punish       the player is reloading or blinded: rush them
//   frag         the player is holding a spot, or hiding where the bot predicts: throw a grenade there,
//                planned by simulating the throw (bounces included), cooked so it pops on landing
//   flash + push about to push a spot the player is predicted to hold: flash it, look away, then push
//   wall jump    losing a close fight next to a wall: kick off it to break the player's aim
//   slide in     shotgun out and the player in close range: slide to close the gap
// Aiming down sights and the flashlight are not one-off actions; they are decided every tick.
const K = require('./nemesis-kit.js');
const MOVE = require('./nemesis-move.js');
const { navFor } = require('./nemesis-nav.js');

const THINK_MS = 250;
const TOOLS = ['frag', 'flash', 'punish', 'wall', 'slide'];
const between = (a, b) => a + Math.random() * (b - a);
const d2 = (a, b) => Math.hypot(a[0] - b[0], a[2] - b[2]);
function gaussian() { const u = Math.random() || 1e-9, v = Math.random(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); }

// ---------------------------------------------------------------- per-player tool learning
// Each tool keeps a running average ADVANTAGE against each player: how much better the next few
// seconds went than this bot's usual stretch of fighting against them (the baseline). Against an
// expert the bot loses most fights, so raw rewards are all negative; without a baseline every tool
// would look bad and it would stop using the ones that help. Thompson sampling picks from it:
// tools that beat the baseline get used more, untried ones still get tried. Learning off = 1.
function toolStats(m) {
  if (!m.tools) m.tools = Object.fromEntries(TOOLS.map((t) => [t, { n: 0, mean: 0 }]));
  if (m.toolBase === undefined) { m.toolBase = 0; m.toolBaseN = 0; }
  return m.tools;
}
// Learning can only make the bot use a tool LESS on this player, once it has clearly failed
// (5+ uses, clearly worse than usual on average). It never pushes the bot past what its skill profile uses:
// an earlier version let good scores raise usage too, and that made it worse against experts.
function toolValue(m, tool, learn) {
  if (!learn || !m) return 1;
  const s = toolStats(m)[tool];
  return s.n >= 5 && s.mean < -0.3 ? Math.max(0.35, 1 + s.mean) : 1;
}
// the baseline: every few seconds of fighting, tool or not, updates it
function baselineSample(m, r) {
  if (!m) return;
  toolStats(m);
  m.toolBaseN = Math.min(m.toolBaseN + 1, 30);
  m.toolBase += (r - m.toolBase) / m.toolBaseN;
}
function rewardTool(m, tool, r, learn, note) {
  if (!learn || !m) return;
  const s = toolStats(m)[tool];
  const adv = Math.max(-1.5, Math.min(1.5, r - m.toolBase));
  s.n += 1; s.mean += (adv - s.mean) / s.n;
  if (note) m.note(Date.now(), `${note} \u2192 ${tool} ${adv >= 0 ? 'better' : 'worse'} than usual (${s.mean >= 0 ? '+' : ''}${s.mean.toFixed(2)})`);
}

// A tool use is judged over the next few seconds: damage dealt minus taken, plus kills and deaths.
const windowReward = (w) => (w.dealt - w.taken) / 100 + w.kill - w.death;
function openWindow(s, tool, ms, tid) { (s.windows = s.windows || []).push({ tool, until: Date.now() + ms, tid, dealt: 0, taken: 0, kill: 0, death: 0 }); }
function windowEvent(bot, kind, amount) {
  for (const w of (bot.ai && bot.ai.windows) || []) w[kind] += amount;
}
function closeWindows(room, bot, m, learn, force = false) {
  const s = bot.ai, now = Date.now();
  if (!s.windows) return;
  s.windows = s.windows.filter((w) => {
    if (!force && now < w.until && !w.kill && !w.death) return true;
    if (w.tool === 'base') { baselineSample(m, windowReward(w)); return false; }
    rewardTool(m, w.tool, windowReward(w), learn, w.kill ? `${w.tool} led to a kill` : w.death ? `died after using ${w.tool}` : null);
    return false;
  });
}

// ---------------------------------------------------------------- perception of grenades
// A bot notices a grenade like a person would: it sees it (in front, in line of sight, under 25 m),
// hears it land nearby (under 12 m), or saw the player throw it. It reacts after its reaction time.
function noticedNades(room, api, bid, bot, prof, now) {
  const out = [];
  const fx = -Math.sin(bot.ry || 0), fz = -Math.cos(bot.ry || 0);
  for (const n of K.nadesOf(room)) {
    if (n.owner === bid) continue;
    if (!n.seenBy.has(bid)) {
      const d = d2(n.pos, bot.pos);
      const ahead = (fx * (n.pos[0] - bot.pos[0]) + fz * (n.pos[2] - bot.pos[2])) / (d || 1) > Math.cos(1.1);
      const seen = d < 25 && ahead && !api.segmentBlocked(room.map, bot.pos[0], bot.pos[1] + 1.6, bot.pos[2], n.pos[0], n.pos[1] + 0.1, n.pos[2]);
      const heard = d < 12 && (n.bounces > 0 || n.rest);
      const sawThrow = bot.ai && bot.ai.eng && bot.ai.eng.tid === n.owner && now - bot.ai.eng.lastSeen < 300 && now - n.thrownAt < 300;
      if (seen || heard || sawThrow) { n.seenBy.add(bid); n['seen_' + bid] = now; }
    }
    if (n.seenBy.has(bid) && now - n['seen_' + bid] >= prof.reaction * 1000) out.push(n);
  }
  return out;
}

// A reachable spot the blast cannot reach in time: outside the radius, or at least 4 m away with
// something solid (taller than a crate) between it and the grenade. Same floor only, so it never
// picks a ledge it would need a long detour to climb. Prefers open distance over cover.
function escapeSpot(room, api, bot, blast, msLeft) {
  const nav = navFor(room.map), R = K.NADES.frag.radius + 1.5;
  let best = null, bestScore = Infinity;
  for (let i = 0; i < 32; i++) {
    const a = (i / 32) * Math.PI * 2, r = between(4, 13);
    const n = nav.nearest(bot.pos[0] + Math.cos(a) * r, bot.pos[1], bot.pos[2] + Math.sin(a) * r, 2);
    if (n < 0) continue;
    const p = nav.pos(n), d = d2(p, bot.pos), fromBlast = d2(p, blast);
    if (Math.abs(p[1] - bot.pos[1]) > 1.2) continue;
    if (d / 10.5 > msLeft / 1000 - 0.2) continue;   // cannot get there before it pops
    const covered = fromBlast > 4 && api.segmentBlocked(room.map, blast[0], blast[1] + 0.5, blast[2], p[0], p[1] + 1.4, p[2]);
    if (fromBlast <= R && !covered) continue;
    const score = d + (fromBlast > R ? 0 : 3);
    if (score < bestScore) { bestScore = score; best = p; }
  }
  return best;
}

function wallBeside(room, bot) {
  const nav = navFor(room.map);
  for (const a of [0, Math.PI / 2, Math.PI, -Math.PI / 2]) {
    const x = bot.pos[0] + Math.cos(a) * 0.9, z = bot.pos[2] + Math.sin(a) * 0.9;
    if (nav.floorNear(x, bot.pos[1], z, 0.6) === null) return [Math.cos(a), Math.sin(a)];
  }
  return null;
}

// ---------------------------------------------------------------- the planner
// ctx: { b, s, m, prof, target, now, learn, predict(seconds) }
function think(room, api, bid, bot, ctx) {
  const { s, m, prof, target, now, learn } = ctx;
  if (now - (s.thinkAt || 0) < THINK_MS) return null;
  s.thinkAt = now;
  const kit = K.kitOf(bot), opts = [];
  // how much of the kit this skill profile uses: a beginner-level bot plays like a beginner
  const pk = prof.kit || { frag: 1, flash: 1, punish: 1, wall: 1, slide: 1, cook: true, dodge: 1, topUp: true };
  const add = (u, type, why, data = {}) => { if (u > 0) opts.push({ u, type, why, ...data }); };
  const tDist = target ? target.dist : null;
  const tp = target ? target.p : null;

  // dodging comes first
  for (const n of noticedNades(room, api, bid, bot, prof, now)) {
    if (n['judged_' + bid] === undefined) n['judged_' + bid] = Math.random() < pk.dodge;   // does it react in time at all?
    if (!n['judged_' + bid]) continue;
    const left = n.popAt - now, bp = K.blastPoint(room, n);
    if (n.kind === 'frag') {
      const exposed = d2(bp, bot.pos) < K.NADES.frag.radius + 1 &&
        !api.segmentBlocked(room.map, bp[0], bp[1] + 0.12, bp[2], bot.pos[0], bot.pos[1] + 1.1, bot.pos[2]);
      if (exposed && left > 150) {
        const spot = escapeSpot(room, api, bot, bp, left);
        if (spot && !(s.act && s.act.type === 'evade' && s.act.nade === n.id)) add(10, 'evade', `grenade landing ${d2(bp, bot.pos).toFixed(0)} m away, ${(left / 1000).toFixed(1)} s left: running out of the blast`, { spot, nade: n.id });
      }
    } else if (left < 700 && K.flashAmount(room.map, bp, [bot.pos[0], bot.pos[1] + 1.6, bot.pos[2]], bot.ry) > 0.2) {
      add(9, 'lookaway', 'flashbang about to pop in view: turning away', { from: bp, until: n.popAt + 150 });
    }
  }

  // ammo
  const mag = K.WEAPONS[bot.w].mag, ammo = kit.ammo[bot.w];
  if (!K.reloading(bot, now)) {
    if (ammo === 0) {
      if (target && tDist < 14 && bot.w !== 4 && kit.ammo[4] > 0 && prof.switchWeapons) add(8, 'swap', 'empty in a close fight: pistol is faster than a reload', { w: 4 });
      else add(8, 'reload', target ? 'empty: reloading (into cover if it can)' : 'empty: reloading');
    } else if (pk.topUp && ammo < mag * 0.4 && !target && (!s.seen || now - s.seen.at > 2500)) {
      add(3, 'reload', `${ammo}/${mag} rounds and nobody in sight: topping up before the next fight`);
    }
  }

  // punish a reload or a blinded player
  if (tp && !tp.bot && (tp.rel || K.blind(tp, now)) && tDist < 30 && bot.hp > 40 && ammo > 0 && now > (s.punishCd || 0)) {
    add(6 * pk.punish * toolValue(m, 'punish', learn), 'punish', tp.rel ? 'player is reloading: rushing them' : 'player is blinded: rushing them', { tid: target.id });
  }

  // grenades
  if (now - (s.lastNadeAt || 0) > 6000 && bot.hp > 30) {
    let spot = null, p = 0, why = '';
    if (tp && tDist > 10 && tDist < 28 && s.holdSince && now - s.holdSince > 1500) {
      spot = tp.pos; p = 0.75; why = 'player has been holding the same spot';
    } else if (!target && s.seen && now - s.seen.at < 4500) {
      const pred = ctx.predict((now - s.seen.at) / 1000);
      spot = pred || s.seen.pos;
      p = now - s.seen.at < 1500 ? 0.7 : m && m.predConfident() ? m.predHit : 0.3;
      why = pred ? 'player is out of sight where it PREDICTS they are' : 'player just ducked out of sight here';
    }
    const far = spot && d2(spot, bot.pos) > K.NADES.frag.radius + 2 && d2(spot, bot.pos) < 28;
    if (far && kit.nades.frag > 0 && now - (s.planAt || 0) > 800) {
      s.planAt = now;
      const t = K.planThrow(room.map, bot.pos, spot, 'frag', { cook: pk.cook });
      if (t) add(5 * p * pk.frag * toolValue(m, 'frag', learn), 'frag', `${why}: grenade there${t.cookMs > 300 ? ` (cooked ${(t.cookMs / 1000).toFixed(1)} s)` : ''}`, { throw: t, spot });
    }
    // flash a spot it is about to push
    const pushing = ctx.plan && ['push', 'flank'].includes(ctx.plan.approach);
    if (!target && s.seen && now - s.seen.at < 5000 && kit.nades.flash > 0 && (pushing || s.state === 'hunt')) {
      const fs = ctx.predict((now - s.seen.at) / 1000) || s.seen.pos, d = d2(fs, bot.pos);
      if (d > 6 && d < 20 && now - (s.planAt || 0) > 800) {
        s.planAt = now;
        const t = K.planThrow(room.map, bot.pos, fs, 'flash', { tol: 5 });
        const pf = now - s.seen.at < 1500 ? 0.7 : m && m.predConfident() ? m.predHit : 0.3;
        if (t) add(4.5 * pf * pk.flash * toolValue(m, 'flash', learn), 'flash', 'about to push where the player should be: flash it first, then push', { throw: t, spot: fs });
      }
    }
  }

  // movement tricks in a fight
  if (tp && tDist < 16 && !bot.air && now - (s.wallAt || 0) > 3500) {
    const losing = bot.hp < 55 || (s.eng && s.eng.taken > s.eng.dealt + 20);
    const wall = losing ? wallBeside(room, bot) : null;
    if (wall) add(5 * pk.wall * toolValue(m, 'wall', learn), 'wall', 'losing a close fight next to a wall: wall-jumping to throw off the player\'s aim', { wall });
  }
  if (tp && bot.w === 2 && tDist > 5 && tDist < 12 && now > s.slideCd && !bot.air) {
    add(3.5 * pk.slide * toolValue(m, 'slide', learn), 'slide', 'shotgun out, player in range: sliding in to close the gap', { tid: target.id });
  }

  opts.sort((a, b) => b.u - a.u);
  s.options = opts.slice(0, 3).map((o) => `${o.type} ${o.u.toFixed(1)}`);
  const cur = s.state === 'act' && s.act ? s.act.u : 0;
  const best = opts[0];
  return best && best.u > Math.max(2.5, cur + 0.5) ? best : null;
}

// Start an action chosen by think(). Returns false if it could not start.
function begin(room, api, bid, bot, a, ctx) {
  const s = bot.ai, now = Date.now(), kit = K.kitOf(bot), mt = ctx.metrics;
  s.why = a.why; s.whyAt = now;
  switch (a.type) {
    case 'evade':
      if (!MOVE.routeTo(navFor(room.map), bot, a.spot)) return false;
      s.act = { ...a, until: now + 2500 }; mt.kit.evades++; s.evadedAt = now;
      break;
    case 'lookaway':
      s.act = { ...a }; break;
    case 'swap':
      bot.w = a.w; bot.switchUntil = now + K.SWAP_MS; mt.switches++; mt.kit.swapsInsteadOfReload++;
      s.why = a.why; return 'instant';
    case 'reload':
      K.startReload(bot, now); mt.kit.reloads++;
      if (!ctx.target) mt.kit.reloadsSafe++;
      if (ctx.target && ctx.cover) { const c = ctx.cover(); if (c && MOVE.routeTo(navFor(room.map), bot, c)) { s.act = { ...a, until: now + K.WEAPONS[bot.w].reload, moving: true }; break; } }
      return 'instant';
    case 'punish':
      s.act = { ...a, until: now + 2500 }; mt.kit.punishes++; s.punishCd = now + 4000; if (a.push) mt.kit.flashPushes = (mt.kit.flashPushes || 0) + 1;
      openWindow(s, 'punish', 4000, a.tid);
      break;
    case 'frag': case 'flash':
      kit.nades[a.type]--; s.lastNadeAt = now;
      s.act = { ...a, until: now + 450, releaseAt: now + 300 };   // wind-up, like the client's throw animation
      mt.kit[a.type + 'Thrown']++;
      break;
    case 'wall':
      MOVE.jump(bot, 1.0);
      s.wallAt = now; mt.kit.wallJumps++;
      s.act = { ...a, until: now + 900, kicked: false };
      openWindow(s, 'wall', 3000, ctx.target && ctx.target.id);
      break;
    case 'slide':
      s.slideUntil = now + 550; s.slideCd = now + 3000; mt.slides++; mt.kit.purposeSlides++;
      s.act = { ...a, until: now + 550 };
      openWindow(s, 'slide', 3000, a.tid);
      break;
    default: return false;
  }
  s.act.u = a.u;
  s.state = 'act';
  return true;
}

// Run the current action for one tick. Returns { speed, wantMove, shoot, done }.
function step(room, api, bid, bot, ctx, dt) {
  const s = bot.ai, a = s.act, now = Date.now(), nav = navFor(room.map), tp = ctx.target ? ctx.target.p : null;
  const out = { wantMove: false, shoot: false, done: false };
  if (!a) { out.done = true; return out; }
  switch (a.type) {
    case 'evade': {
      out.wantMove = true; s.sprint = true;
      const r = MOVE.follow(nav, bot, 10.5, dt);
      if (bot.moveDir) ctx.face(bot.pos[0] + bot.moveDir[0], bot.pos[2] + bot.moveDir[1]);
      if (r !== 'moving' || now > a.until) out.done = true;
      break;
    }
    case 'lookaway':
      ctx.face(2 * bot.pos[0] - a.from[0], 2 * bot.pos[2] - a.from[2]);
      if (now > a.until) out.done = true;
      break;
    case 'reload': {
      out.wantMove = true; s.sprint = true;
      const r = MOVE.follow(nav, bot, 10.5, dt);
      if (bot.moveDir) ctx.face(bot.pos[0] + bot.moveDir[0], bot.pos[2] + bot.moveDir[1]);
      if (r !== 'moving' || !K.reloading(bot, now)) out.done = true;
      break;
    }
    case 'punish': {
      // rush along a planned route (not a straight line into a wall), re-planned twice a second
      const goal = tp ? tp.pos : a.at || (s.seen ? s.seen.pos : null);
      if (!goal) { out.done = true; break; }
      const d = d2(goal, bot.pos);
      if (d > 4) {
        if (!a.routedAt || now - a.routedAt > 500) { a.routedAt = now; MOVE.routeTo(nav, bot, goal); }
        out.wantMove = true; s.sprint = !tp;
        if (MOVE.follow(nav, bot, tp ? 7.5 : 10.5, dt) === 'blocked') a.routedAt = 0;
        if (d < 10 && now > s.slideCd && tp) { s.slideUntil = now + 550; s.slideCd = now + 3000; }
      }
      ctx.face(tp ? goal[0] : bot.moveDir ? bot.pos[0] + bot.moveDir[0] : goal[0], tp ? goal[2] : bot.moveDir ? bot.pos[2] + bot.moveDir[1] : goal[2]);
      out.shoot = !!tp;
      if (now > a.until || d <= 4 || (!a.push && tp && !tp.rel && !K.blind(tp, now))) out.done = true;
      break;
    }
    case 'frag': case 'flash': {
      ctx.face(a.spot[0], a.spot[2]);
      if (!a.thrown && now >= a.releaseAt) {
        a.thrown = true;
        const t = a.throw;
        const vel = t.vel.map((v) => v * between(0.97, 1.03));   // a hand is never perfectly repeatable
        const n = K.spawnNade(room, api, bid, a.type, [bot.pos[0], bot.pos[1] + 1.5, bot.pos[2]], vel, K.NADES[a.type].fuse - t.cookMs);
        n.forTool = a.type;
        if (a.type === 'flash') { s.flashPush = { popAt: n.popAt, spot: a.spot }; openWindow(s, 'flash', K.NADES.flash.fuse + 4500, s.seen && s.seen.tid); }
        else { n.target = s.seen ? s.seen.tid : null; openWindow(s, 'frag', K.NADES.frag.fuse - t.cookMs + 3000, n.target); }
      }
      if (now > a.until) out.done = true;
      break;
    }
    case 'wall': {
      // near the top of the jump, kick off the wall: up and away from it, like the player's wall jump
      if (!a.kicked && bot.air && bot.vy < 1.5) { bot.vy = 7.6; a.kicked = true; a.kickUntil = now + 380; bot.wjAt = now; }
      if (a.kicked && now < a.kickUntil) MOVE.tryMove(nav, bot, -a.wall[0] * 6 * dt, -a.wall[1] * 6 * dt);
      if (tp) ctx.face(tp.pos[0], tp.pos[2]);
      out.shoot = !!tp;
      if (now > a.until && !bot.air) out.done = true;
      break;
    }
    case 'slide': {
      if (tp) {
        const dx = tp.pos[0] - bot.pos[0], dz = tp.pos[2] - bot.pos[2], d = Math.hypot(dx, dz) || 1;
        if (d < 3.5 || !MOVE.tryMove(nav, bot, (dx / d) * 13 * dt, (dz / d) * 13 * dt)) { s.slideUntil = now; out.done = true; }
        ctx.face(tp.pos[0], tp.pos[2]);
      } else out.done = true;
      out.wantMove = !out.done; out.shoot = !!tp;
      if (now > a.until) out.done = true;
      break;
    }
    default: out.done = true;
  }
  return out;
}

// Aim down sights: tighter aim and slower moves at range; hip fire up close or on the move.
function wantsAds(bot, target, moving) {
  if (!target || bot.sl || bot.air) return false;
  return bot.w === 3 || (target.dist > 15 && bot.w !== 2) || (!moving && target.dist > 9 && bot.w !== 2);
}

// Flashlight on night maps: on while searching (it needs to see), off when it wants to stay hidden
// (holding an ambush, or the player is probably close), on in a fight it is already in.
function wantsLight(room, bot, s, prof, now, playerNear) {
  if (!K.DARK_MAPS.has(room.map)) return false;
  if (!prof.preaim) return true;   // beginner profile: keeps it on, like a new player
  if (s.state === 'ambush') return false;
  if (s.eng && now - s.eng.lastSeen < 1500) return true;
  return !playerNear;
}

module.exports = { baselineSample, think, begin, step, wantsAds, wantsLight, openWindow, windowEvent, closeWindows, rewardTool, toolStats, TOOLS };
