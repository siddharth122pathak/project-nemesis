// Server CPU benchmark: N Nemesis bots + 1 scripted player in one room, real bot code, simulated clock.
// Reports per-tick time of the bot AI against the 50 ms tick budget (20 ticks/s).
// Usage: node tools/perf-bench.js [map=districts] [bots=1,2,4,8] [seconds=120]
const { performance } = require('perf_hooks');
let NOW = Date.UTC(2026, 11, 20, 12); Date.now = () => NOW;
const W = require('../world.js');
const BRAIN = require('../ai/nemesis-brain.js');
const NEMESIS = require('../ai/nemesis-bot.js');
const SIMP = require('../ai/nemesis-simplayer.js');
const map = process.argv[2] || 'districts';
const counts = (process.argv[3] || '1,2,4,8').split(',').map(Number);
const secs = Number(process.argv[4]) || 120;
const DT = 0.05;
let s = 7; Math.random = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
const out = [];
if (process.env.PREBUILD !== '0') { const { navFor } = require('../ai/nemesis-nav.js'); for (const m of W.MAP_IDS) navFor(m); }   // as the server now does at startup
for (const n of counts) {
  const room = { code: 'bench' + n, map, mode: 'dm', started: true, players: new Map(), nemesisVersion: 2, nemesisLearn: true };
  const apply = (r, k, t, dmg) => { const q = r.players.get(t), a = r.players.get(k); if (!q || q.dead) return; q.hp -= dmg; BRAIN.onDamage(r, k, t, dmg, q.hp <= 0); SIMP.onSimHurt(r, t, k);
    if (q.hp <= 0) { q.dead = true; q.deaths++; a.kills++; setTimeout0(() => { q.dead = false; q.hp = 100; q.pos = W.pickSpawn(r); }); } };
  const later = []; const setTimeout0 = (f) => later.push([NOW + 3000, f]);
  const api = { posBlocked: W.posBlocked, segmentBlocked: W.segmentBlocked, pickSpawn: W.pickSpawn, broadcastRoom() {}, applyDamage: apply,
    weaponDamage: { 1: 25, 2: 60, 3: 70, 4: 45 }, cooldowns: { 1: 380, 2: 1100, 3: 1900, 4: 700 }, onPlayerShot: BRAIN.onPlayerShot };
  const nemApi = { broadcastRoom() {}, applyDamage: apply, segmentBlocked: W.segmentBlocked, weaponDamage: api.weaponDamage, onShotFired: BRAIN.onShotFired, onShotHit: BRAIN.onShotHit };
  for (let i = 0; i < n; i++) room.players.set('b' + i, { ws: { readyState: 3, send() {} }, bot: true, name: 'BOT ' + i, pos: W.pickSpawn(room), ry: 0, pitch: 0, hp: 100, kills: 0, deaths: 0, dead: false, inGame: true, w: 1 });
  for (let i = 0; i < Math.max(1, n / 2); i++) { const id = SIMP.addSimPlayer(room, { pickSpawn: W.pickSpawn, skill: 'expert', seed: 3 + i }); room.players.get(id).inGame = true; }
  const t = [];
  const mem0 = process.memoryUsage().heapUsed;
  for (let k = 0; k < secs / DT; k++) {
    NOW += DT * 1000;
    for (let j = later.length - 1; j >= 0; j--) if (later[j][0] <= NOW) { later[j][1](); later.splice(j, 1); }
    const a = performance.now();
    SIMP.tickSims(room, DT, api); NEMESIS.observe(room); BRAIN.tickBots(room, DT, api); NEMESIS.tick(room, nemApi);
    t.push(performance.now() - a);
  }
  const w = t.slice(Math.round(t.length * 0.1)).sort((x, y) => x - y);   // skip warm-up (grid build, JIT)
  const q = (p) => w[Math.min(w.length - 1, Math.floor(p * w.length))];
  const r = { map, bots: n, ticks: t.length, mean: +(w.reduce((x, y) => x + y, 0) / w.length).toFixed(3), p50: +q(0.5).toFixed(3), p99: +q(0.99).toFixed(3),
    max: +w[w.length - 1].toFixed(2), over50: w.filter((x) => x > 50).length, first: +t[0].toFixed(1), heapMB: +((process.memoryUsage().heapUsed - mem0) / 1048576).toFixed(1) };
  out.push(r); console.log(JSON.stringify(r));
}
if (process.env.OUT) require('fs').writeFileSync(process.env.OUT, JSON.stringify(out, null, 1));
