// Memory over a long match: 4 bots + 2 scripted players on one map, heap sampled every simulated
// 30 s after a forced garbage collection. A leak shows as a heap that keeps climbing.
// Usage: node --expose-gc tools/perf-memory.js [map=districts] [minutes=30]
let NOW = Date.UTC(2026, 11, 20, 12); Date.now = () => NOW;
const W = require('../world.js'), BRAIN = require('../ai/nemesis-brain.js'), NEMESIS = require('../ai/nemesis-bot.js'), SIMP = require('../ai/nemesis-simplayer.js');
const { navFor } = require('../ai/nemesis-nav.js');
const map = process.argv[2] || 'districts', minutes = Number(process.argv[3]) || 30, DT = 0.05;
let s = 11; Math.random = () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
navFor(map);
const room = { code: 'mem', map, mode: 'dm', started: true, players: new Map(), nemesisVersion: 2, nemesisLearn: true };
const later = [];
const apply = (r, k, t, dmg) => { const q = r.players.get(t), a = r.players.get(k); if (!q || q.dead) return; q.hp -= dmg; BRAIN.onDamage(r, k, t, dmg, q.hp <= 0); SIMP.onSimHurt(r, t, k);
  if (q.hp <= 0) { q.dead = true; q.deaths++; a.kills++; later.push([NOW + 3000, () => { q.dead = false; q.hp = 100; q.pos = W.pickSpawn(r); }]); } };
const api = { posBlocked: W.posBlocked, segmentBlocked: W.segmentBlocked, pickSpawn: W.pickSpawn, broadcastRoom() {}, applyDamage: apply,
  weaponDamage: { 1: 25, 2: 60, 3: 70, 4: 45 }, cooldowns: { 1: 380, 2: 1100, 3: 1900, 4: 700 }, onPlayerShot: BRAIN.onPlayerShot };
const nemApi = { broadcastRoom() {}, applyDamage: apply, segmentBlocked: W.segmentBlocked, weaponDamage: api.weaponDamage, onShotFired: BRAIN.onShotFired, onShotHit: BRAIN.onShotHit };
for (let i = 0; i < 4; i++) room.players.set('b' + i, { ws: { readyState: 3, send() {} }, bot: true, name: 'BOT ' + i, pos: W.pickSpawn(room), ry: 0, pitch: 0, hp: 100, kills: 0, deaths: 0, dead: false, inGame: true, w: 1 });
for (let i = 0; i < 2; i++) { const id = SIMP.addSimPlayer(room, { pickSpawn: W.pickSpawn, skill: 'expert', seed: 5 + i, habit: i ? 'rusher' : 'roamer' }); room.players.get(id).inGame = true; }
const rows = [];
for (let k = 0; k <= minutes * 60 / DT; k++) {
  if (k % (30 / DT) === 0) { global.gc(); const m = process.memoryUsage(); rows.push({ min: +(k * DT / 60).toFixed(1), heapMB: +(m.heapUsed / 1048576).toFixed(2), rssMB: +(m.rss / 1048576).toFixed(1) }); }
  NOW += DT * 1000;
  for (let j = later.length - 1; j >= 0; j--) if (later[j][0] <= NOW) { later[j][1](); later.splice(j, 1); }
  SIMP.tickSims(room, DT, api); NEMESIS.observe(room); BRAIN.tickBots(room, DT, api); NEMESIS.tick(room, nemApi);
}
const b = BRAIN.brainOf(room); let sizes = {};
for (const [id, m] of b.models) sizes[id] = { hist: m.hist ? [...m.hist.values()].reduce((a, h) => a + h.pos.length, 0) : 0, trans: m.trans ? [...m.trans.values()].reduce((a, t) => a + t.size, 0) : 0 };
console.log(JSON.stringify({ rows, sizes, metricsEvents: [...b.metrics.values()].map((x) => x.events.length) }));
