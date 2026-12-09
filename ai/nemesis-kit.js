'use strict';
// The player's kit, simulated on the server with the same numbers as the game client
// (public/cod/game.js), so bots and scripted players play by the player's rules:
//   magazines and reload times, frag grenades and flashbangs (2 each per life, same fuse, throw speed,
//   bounce, blast radius and damage), flash blindness (distance, line of sight, looking away),
//   and darkness (on night maps you only see far if the other side has a light on or just fired).
const W = require('../world.js');

const GRAVITY = 22;
const WEAPONS = {            // magazine size and reload time (ms), from the client
  1: { mag: 30, reload: 2400 },   // rifle
  2: { mag: 6, reload: 2200 },    // shotgun
  3: { mag: 5, reload: 2500 },    // sniper
  4: { mag: 7, reload: 2400 },    // deagle
};
const SWAP_MS = 600;
const NADES = {
  frag: { max: 2, fuse: 2800, speed: 16.5, up: 5.2, radius: 8, maxDmg: 135, minDmg: 18 },
  flash: { max: 2, fuse: 1900, speed: 16.5, up: 5.2, radius: 16 },
};
const DARK_MAPS = new Set(['blackout']);
const DARK_SIGHT = 18, LIGHT_SIGHT = 35;   // meters you can make someone out at night, without / with a flashlight on them

// ---------------------------------------------------------------- ammo
function freshKit() {
  return { ammo: { 1: 30, 2: 6, 3: 5, 4: 7 }, nades: { frag: NADES.frag.max, flash: NADES.flash.max }, reloadUntil: 0, reloads: 0 };
}
function kitOf(p) { if (!p.kit || p.kit.life !== p.deaths) { p.kit = freshKit(); p.kit.life = p.deaths; } return p.kit; }
const reloading = (p, now) => !!p.kit && now < p.kit.reloadUntil;
function startReload(p, now) {
  const k = kitOf(p);
  if (reloading(p, now) || k.ammo[p.w] >= WEAPONS[p.w].mag) return false;
  k.reloadUntil = now + WEAPONS[p.w].reload; k.reloadW = p.w; k.reloads++;
  return true;
}
// call every tick: finishes reloads, keeps the network flag in sync
function tickAmmo(p, now) {
  const k = kitOf(p);
  if (k.reloadUntil && now >= k.reloadUntil) { if (k.reloadW === p.w) k.ammo[p.w] = WEAPONS[p.w].mag; k.reloadUntil = 0; }
  if (k.reloadUntil && k.reloadW !== p.w) k.reloadUntil = 0;   // swapping weapons cancels a reload
  p.rel = reloading(p, now);
}
function spend(p) { const k = kitOf(p); if (k.ammo[p.w] <= 0) return false; k.ammo[p.w]--; return true; }

// ---------------------------------------------------------------- grenade physics (same as the client)
function floorAt(map, x, z, y, boxes) {
  let h = W.groundHeightAtServer(map, x, z);
  for (const [x0, , z0, x1, y1, z1] of boxes || W.MAP_AABBS[map] || []) {
    if (x > x0 - 0.05 && x < x1 + 0.05 && z > z0 - 0.05 && z < z1 + 0.05 && y1 <= y + 0.06) h = Math.max(h, y1);
  }
  return h;
}

function stepNade(map, n, dt, boxes) {
  if (n.rest) return;
  const R = 0.06, REST = 0.42;
  n.vel[1] -= GRAVITY * dt;
  const prevY = n.pos[1];
  for (let i = 0; i < 3; i++) n.pos[i] += n.vel[i] * dt;
  for (const [x0, y0, z0, x1, y1, z1] of boxes || W.MAP_AABBS[map] || []) {
    if (n.pos[1] - R >= y1 || n.pos[1] + R <= y0) continue;
    const cx = Math.max(x0, Math.min(n.pos[0], x1)), cz = Math.max(z0, Math.min(n.pos[2], z1));
    const dx = n.pos[0] - cx, dz = n.pos[2] - cz, d2 = dx * dx + dz * dz;
    if (d2 >= R * R || prevY - R >= y1 - 0.02) continue;
    if (d2 > 1e-9) {
      const d = Math.sqrt(d2), nx = dx / d, nz = dz / d;
      n.pos[0] += nx * (R - d); n.pos[2] += nz * (R - d);
      const dot = n.vel[0] * nx + n.vel[2] * nz;
      if (dot < 0) { n.vel[0] -= (1 + REST) * dot * nx; n.vel[2] -= (1 + REST) * dot * nz; n.bounces++; }
    } else {
      const pen = [n.pos[0] - x0, x1 - n.pos[0], n.pos[2] - z0, z1 - n.pos[2]], m = Math.min(...pen);
      if (m === pen[0]) { n.pos[0] = x0 - R; n.vel[0] = -Math.abs(n.vel[0]) * REST; }
      else if (m === pen[1]) { n.pos[0] = x1 + R; n.vel[0] = Math.abs(n.vel[0]) * REST; }
      else if (m === pen[2]) { n.pos[2] = z0 - R; n.vel[2] = -Math.abs(n.vel[2]) * REST; }
      else { n.pos[2] = z1 + R; n.vel[2] = Math.abs(n.vel[2]) * REST; }
      n.bounces++;
    }
  }
  const floor = floorAt(map, n.pos[0], n.pos[2], prevY, boxes);
  if (n.pos[1] < floor + R) {
    n.pos[1] = floor + R;
    if (Math.abs(n.vel[1]) > 1.6) { n.vel[1] = -n.vel[1] * REST; n.vel[0] *= 0.72; n.vel[2] *= 0.72; n.bounces++; }
    else {
      n.vel[1] = 0;
      const f = Math.exp(-dt * 3.2);
      n.vel[0] *= f; n.vel[2] *= f;
      if (n.vel[0] ** 2 + n.vel[2] ** 2 < 0.02) { n.vel = [0, 0, 0]; n.rest = true; }
    }
  }
  if (n.pos[1] < -20) n.rest = true;
}

// where a throw with this velocity ends up after `fuse` ms (the blast point)
function landing(map, pos, vel, fuse) {
  const n = { pos: pos.slice(), vel: vel.slice(), rest: false, bounces: 0 };
  for (let t = 0; t < fuse / 1000 && !n.rest; t += 0.05) stepNade(map, n, 0.05);
  return n.pos;
}

// Plan a throw like a person lining one up: try a range of aim angles toward the target, simulate
// each with the real physics (bounces off walls included), keep the one that pops closest to the
// target. `cook` lets the fuse run down in hand so it goes off near landing. Returns null if no
// angle lands within `tol` meters.
function planThrow(map, from, target, kind, { cook = false, tol = 3.5 } = {}) {
  const cfg = NADES[kind];
  const origin = [from[0], from[1] + 1.5, from[2]];
  const yaw = Math.atan2(target[0] - origin[0], target[2] - origin[2]);
  // only the boxes a throw this long could touch (a grenade flies at most ~40 m before it pops)
  const reach = 42, boxes = (W.MAP_AABBS[map] || []).filter(([x0, , z0, x1, , z1]) =>
    x1 > origin[0] - reach && x0 < origin[0] + reach && z1 > origin[2] - reach && z0 < origin[2] + reach);
  const tryPitch = (pitch) => {
    const h = Math.cos(pitch);
    const dir = [Math.sin(yaw) * h, Math.sin(pitch), Math.cos(yaw) * h];
    const vel = [dir[0] * cfg.speed, dir[1] * cfg.speed + cfg.up, dir[2] * cfg.speed];
    // one simulation: note when it first touches down (for cooking) and where it is at each moment
    const sim = { pos: origin.slice(), vel: vel.slice(), rest: false, bounces: 0 };
    const track = [];
    let tLand = cfg.fuse;
    for (let t = 0.05; t <= cfg.fuse / 1000 + 1e-9; t += 0.05) {
      const b = sim.bounces;
      if (!sim.rest) stepNade(map, sim, 0.05, boxes);
      track.push(sim.pos.slice());
      if (tLand === cfg.fuse && sim.bounces > b && sim.pos[1] <= floorAt(map, sim.pos[0], sim.pos[2], sim.pos[1] + 0.5, boxes) + 0.2) tLand = t * 1000;
    }
    const fuse = cook ? Math.max(700, Math.min(cfg.fuse, tLand + 350)) : cfg.fuse;
    const p = track[Math.min(track.length - 1, Math.round(fuse / 50) - 1)];
    const err = Math.hypot(p[0] - target[0], p[2] - target[2]) + Math.abs(p[1] - target[1]) * 0.5;
    return { err, vel, origin, fuse, cookMs: cfg.fuse - fuse, at: p, pitch };
  };
  // coarse sweep of throw angles, then refine around the best one
  let best = null;
  for (let pitch = -0.35; pitch <= 0.75; pitch += 0.1) { const r = tryPitch(pitch); if (!best || r.err < best.err) best = r; }
  for (const dp of [-0.05, 0.05, -0.025, 0.025]) { const r = tryPitch(best.pitch + dp); if (r.err < best.err) best = r; }
  return best && best.err <= tol ? best : null;
}

// ---------------------------------------------------------------- live grenades in a room
function nadesOf(room) { return room.liveNades || (room.liveNades = []); }

// owner may be a human (their client applies the damage; the server only tracks it so bots can see
// and dodge it), a bot, or a scripted player (the server applies damage and blindness).
function spawnNade(room, api, ownerId, kind, pos, vel, fuse, { broadcast = true } = {}) {
  const now = Date.now();
  const n = { id: (room._nadeId = (room._nadeId || 0) + 1), owner: ownerId, kind, pos: pos.slice(), vel: vel.slice(),
    rest: false, bounces: 0, popAt: now + fuse, thrownAt: now, seenBy: new Set() };
  nadesOf(room).push(n);
  if (broadcast && api.broadcastRoom) api.broadcastRoom(room, { t: 'nade', from: ownerId, kind, pos: n.pos, vel: n.vel, fuse: Math.round(fuse) });
  return n;
}

// Where a live grenade will be when it pops (simulated forward from its current state).
function blastPoint(room, n) {
  const left = n.popAt - Date.now();
  if (n.rest || left <= 0) return n.pos;
  if (!n._pred || Date.now() - n._predAt > 150) { n._pred = landing(room.map, n.pos, n.vel, left); n._predAt = Date.now(); }
  return n._pred;
}

// Flash strength on someone at `eye` facing `ry`: the client's formula.
function flashAmount(map, blast, eye, ry) {
  const d = Math.hypot(eye[0] - blast[0], eye[1] - blast[1], eye[2] - blast[2]);
  if (d >= NADES.flash.radius) return 0;
  let k = 1 - d / NADES.flash.radius;
  if (W.segmentBlocked(map, blast[0], blast[1] + 0.12, blast[2], eye[0], eye[1], eye[2])) k *= 0.12;
  else {
    const fx = -Math.sin(ry || 0), fz = -Math.cos(ry || 0);
    const tx = blast[0] - eye[0], tz = blast[2] - eye[2], tl = Math.hypot(tx, tz) || 1;
    if ((fx * tx + fz * tz) / tl < 0.1) k *= 0.35;
  }
  return k > 0.04 ? k : 0;
}
const blindMs = (k) => 300 + 1500 * k + (700 + 2300 * k) * 0.5;   // full white + half of the fade

function tickNades(room, dt, api, hooks = {}) {
  const list = nadesOf(room), now = Date.now();
  for (let i = list.length - 1; i >= 0; i--) {
    const n = list[i];
    stepNade(room.map, n, dt);
    if (now < n.popAt) continue;
    list.splice(i, 1);
    detonate(room, api, n, hooks);
  }
}

function detonate(room, api, n, hooks) {
  const owner = room.players.get(n.owner);
  const serverOwned = !owner || owner.bot || owner.sim;   // a human's client applies its own grenade damage
  const blast = [n.pos[0], n.pos[1] + 0.12, n.pos[2]];
  const result = { kind: n.kind, owner: n.owner, pos: n.pos.slice(), hits: [] };
  for (const [id, q] of room.players) {
    if (!q.inGame || q.dead || q.spectator) continue;
    if (n.kind === 'frag') {
      if (id === n.owner) continue;
      const chest = [q.pos[0], q.pos[1] + 1.1, q.pos[2]];
      const d = Math.hypot(chest[0] - blast[0], chest[1] - blast[1], chest[2] - blast[2]);
      if (d > NADES.frag.radius || W.segmentBlocked(room.map, blast[0], blast[1], blast[2], chest[0], chest[1], chest[2])) continue;
      const dmg = Math.max(1, Math.round(NADES.frag.maxDmg + (NADES.frag.minDmg - NADES.frag.maxDmg) * (d / NADES.frag.radius)));
      result.hits.push({ id, dmg });
      if (serverOwned && owner) api.applyDamage(room, n.owner, id, dmg, false, 0, 'GRENADE');
    } else if (q.bot || q.sim) {
      // humans compute their own blindness from the broadcast grenade
      const k = flashAmount(room.map, blast, [q.pos[0], q.pos[1] + 1.6, q.pos[2]], q.ry);
      if (k > 0) { q.blindUntil = Math.max(q.blindUntil || 0, Date.now() + blindMs(k)); result.hits.push({ id, k }); }
    } else if (id !== n.owner) {
      const k = flashAmount(room.map, blast, [q.pos[0], q.pos[1] + 1.6, q.pos[2]], q.ry);
      if (k > 0) result.hits.push({ id, k, human: true });
    }
  }
  if (hooks.onDetonate) hooks.onDetonate(room, result);
}

const blind = (p, now) => now < (p.blindUntil || 0);

// ---------------------------------------------------------------- darkness
// On a night map you only make someone out up close, unless they have a flashlight on, your
// flashlight is on them, or they just fired (muzzle flash).
function sightRange(room, viewer, target, dist, now) {
  if (!DARK_MAPS.has(room.map)) return Infinity;
  if (target.fl || now - (target.firedAt || 0) < 400) return Infinity;
  if (viewer.fl) {
    const fx = -Math.sin(viewer.ry || 0), fz = -Math.cos(viewer.ry || 0);
    const dot = (fx * (target.pos[0] - viewer.pos[0]) + fz * (target.pos[2] - viewer.pos[2])) / (dist || 1);
    if (dot > Math.cos(0.45)) return LIGHT_SIGHT;
  }
  return DARK_SIGHT;
}

module.exports = { WEAPONS, NADES, SWAP_MS, DARK_MAPS, kitOf, reloading, startReload, tickAmmo, spend, stepNade, landing,
  planThrow, spawnNade, tickNades, blastPoint, nadesOf, flashAmount, blind, sightRange, floorAt };
