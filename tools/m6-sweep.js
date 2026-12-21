// Milestone 6 sweep: one bot config on 6 maps x 3 skills x the given seeds, against one player habit.
// Usage: HABIT=camper|roamer|rusher node tools/m6-sweep.js <config> <seeds,comma> <out.json>
//   config: nolearn | none (learning, no level change) | full | <feature>[+feature] (learning on, those off)
//   CODE=<path to an older checkout> runs that version instead (used for v0.5).
// one learned behavior off at a time; learning on, no difficulty change; all maps and skills
const { runOne } = require(process.env.CODE ? process.env.CODE + '/tools/arena-eval.js' : './arena-eval.js');
const fs = require('fs');
const MAPS = ['shipment', 'killhouse', 'range', 'blackout', 'districts', 'monastery'], SK = ['beginner', 'average', 'expert'];
const [feats, seeds, out] = [process.argv[2].split(','), process.argv[3].split(',').map(Number), process.argv[4]];
const res = [];
for (const f of feats) for (const m of MAPS) for (const sk of SK) for (const s of seeds) {
  const cfg = f === 'nolearn' ? { id: f, version: 2, learn: false } : f === 'full' ? { id: f, version: 2, learn: true } : { id: f, version: 2, learn: true, adapt: false, off: f === 'none' ? [] : f.split('+') };
  const r = runOne(m, sk, cfg, s, 10);
  res.push({ f, map: m, skill: sk, seed: s, k: r.botKills, d: r.botDeaths, ph: r.predHit, amb: r.ambushes, cf: r.campFlanks, fights: r.fights });
}
fs.writeFileSync(out, JSON.stringify(res));
