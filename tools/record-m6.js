// Records the Milestone 6 video: camping habits, trajectory matching, and the honest measurement.
// Usage: node tools/record-m4.js [port] [outFile]   (server must be running, NEMESIS_MEMORY=0)
//   1. title card and the question
//   2. against a camper: the bot learns the camp spot and comes up from behind (waits for it to happen)
//   3. against a rusher: it predicts the route and waits for them (waits for an ambush)
//   4. results cards from docs/MILESTONE6.md
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const FF = process.env.FFMPEG || '/Volumes/workplace/HW/Capstone_Proposal/venv/lib/python3.14/site-packages/imageio_ffmpeg/binaries/ffmpeg-macos-aarch64-v9.0';
const PORT = process.argv[2] || 8091;
const OUT = path.resolve(process.argv[3] || 'docs/media/nemesis_m6.mp4');
const TMP = fs.mkdtempSync('/tmp/rec-m6-');
const ff = (args) => execFileSync(FF, ['-loglevel', 'error', '-y', ...args]);
const LAUNCH = { args: ['--use-gl=angle', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] };

// caption bar and corner tag drawn on the page
function captionJs([tag, text, color]) {
  let el = document.getElementById('cap');
  if (!el) {
    el = document.createElement('div'); el.id = 'cap';
    el.style.cssText = 'position:fixed;left:50%;bottom:24px;transform:translateX(-50%);width:88%;max-width:1000px;padding:11px 18px;background:#000d;color:#fff;font:600 18px/1.4 Helvetica,Arial,sans-serif;border-radius:10px;z-index:9999;text-align:center';
    document.body.appendChild(el);
    const t = document.createElement('div'); t.id = 'capTag';
    t.style.cssText = 'position:fixed;right:20px;top:60px;padding:6px 14px;color:#fff;font:800 15px Helvetica,Arial,sans-serif;letter-spacing:2px;border-radius:6px;z-index:9999';
    document.body.appendChild(t);
  }
  el.innerHTML = text; el.style.display = text ? 'block' : 'none';
  el.style.borderBottom = `3px solid ${color}`;
  const t = document.getElementById('capTag'); t.textContent = tag; t.style.background = color; t.style.display = tag ? 'block' : 'none';
}

async function openDemo(browser, w, h, query) {
  const ctx = await browser.newContext({ viewport: { width: w, height: h }, recordVideo: { dir: TMP, size: { width: w, height: h } } });
  const page = await ctx.newPage();
  const t0 = Date.now();
  await page.goto(`http://127.0.0.1:${PORT}/cod/?demo=1&${query}`);
  await page.waitForFunction(() => window.__aipov && window.__aipov.data, null, { timeout: 30000 });
  await page.evaluate(() => { window.__aipov.noKeys = true; });
  const cam = (m) => page.evaluate((c) => { const a = window.__aipov; a.camMode = c; a.cam = null; a.look = null; if (a.fly) a.fly.pos = null; }, m);
  const cap = (tag, text, color = '#ff5544') => page.evaluate(captionJs, [tag, text, color]);
  const at = () => (Date.now() - t0) / 1000;
  const state = () => page.evaluate(() => (window.__aipov.data || {}).botState);
  return { ctx, page, cam, cap, at, state, wait: (s) => page.waitForTimeout(s * 1000) };
}

async function finish(d) { const v = await d.page.video().path(); await d.ctx.close(); return v; }

// a still card (title / results) rendered to a PNG, then made into a clip
async function cardClip(browser, html, secs, name) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  await page.setContent(`<html><body style="margin:0;width:1280px;height:720px;background:linear-gradient(135deg,#0b0f14,#2a0d0d);color:#fff;font-family:Helvetica,Arial,sans-serif;display:flex;flex-direction:column;align-items:center;justify-content:center;text-align:center">${html}</body></html>`);
  const png = path.join(TMP, name + '.png');
  await page.screenshot({ path: png });
  await page.close();
  const mp4 = path.join(TMP, name + '.mp4');
  ff(['-loop', '1', '-t', String(secs), '-i', png, '-vf', 'fps=30,format=yuv420p', '-c:v', 'libx264', mp4]);
  return mp4;
}

const norm = (src, ss, to, name, vf = 'scale=1280:720') => {
  const mp4 = path.join(TMP, name + '.mp4');
  ff(['-ss', String(ss), '-to', String(to), '-i', src, '-vf', `${vf},fps=30,format=yuv420p`, '-an', '-c:v', 'libx264', '-crf', '22', mp4]);
  return mp4;
};
const img64 = (f) => 'data:image/png;base64,' + fs.readFileSync(path.join(__dirname, '..', f)).toString('base64');

(async () => {
  const browser = await chromium.launch(LAUNCH);
  const clips = [];
  const text = (h1, h2, body, secs, name) => cardClip(browser, `
    <div style="font-size:${h2 ? 56 : 38}px;font-weight:900;letter-spacing:${h2 ? 6 : 3}px;color:#ff5544">${h1}</div>
    ${h2 ? `<div style="font-size:28px;margin-top:10px">${h2}</div>` : ''}
    <div style="font-size:21px;margin-top:26px;color:#cbd5dc;line-height:1.7;max-width:1050px">${body}</div>`, secs, name);

  clips.push(await cardClip(browser, `
    <div style="font-size:56px;font-weight:900;letter-spacing:6px;color:#ff5544">NEMESIS ENGINE</div>
    <div style="font-size:28px;margin-top:10px">Milestone 6 &middot; Can learning the player pay off on its own?</div>
    <div style="font-size:19px;margin-top:26px;color:#cbd5dc;line-height:1.6">Trajectory matching, camping habits, three kinds of test player,<br>and 1,872 measured matches.</div>
    <div style="font-size:16px;margin-top:30px;color:#8a99a5">Siddharth Pathak &middot; Full Sail CSMS Capstone &middot; December 2026</div>`, 6, 'title'));
  clips.push(await text('THE QUESTION', '', 'In Milestone 5 the bot got much better from its kit and its planner.<br>But learning the player <b>on its own</b> made no measurable difference.<br><br>This milestone asks why, and whether it helps against players with stronger habits.', 8, 'q'));

  // record one long match; keep a clip when the wanted behavior happens
  async function scene(query, wants, maxSecs) {
    const d = await openDemo(browser, 1280, 720, query);
    await d.cam('third');
    const segs = [], t0 = d.at();
    for (const [test, tag, cap, color, secs] of wants) {
      let found = false;
      while (d.at() - t0 < maxSecs) {
        const x = await d.page.evaluate(() => window.__aipov.data || {});
        if (test(x)) { found = true; break; }
        await d.wait(0.3);
      }
      if (!found) { console.warn('not seen:', tag); continue; }
      const s0 = d.at();
      await d.cap(tag, cap, color); await d.wait(secs); await d.cap('', '');
      segs.push([s0, d.at()]);
    }
    const v = await finish(d);
    return segs.map(([s, e], i) => norm(v, s, e, query.replace(/\W/g, '') + i));
  }

  clips.push(await text('NEW TEST PLAYERS', '', 'Scripted players now have habits, like real ones:<br><b>roamer</b> loops 4&ndash;5 spots &middot; <b>rusher</b> sprints between two spots &middot; <b>camper</b> holds a favorite spot, facing the same way', 7, 'habits'));
  clips.push(...await scene('map=killhouse&skill=average&ver=2&habit=camper', [
    [(x) => !!x.targetId, 'CAMPER', 'This player keeps going back to the same spot and holding it, facing the same way.', '#cc88ff', 7],
    [(x) => /camping/.test(x.why || '') && x.botState === 'patrol', 'COMES UP BEHIND', '<span style="color:#ffd84a">Player keeps camping one spot facing the same way: coming up from behind.</span><br><span style="font-size:15px;color:#cbd5dc">It learned the spot and the facing after 3 visits, and routes around the side the player watches.</span>', '#cc88ff', 9],
    [(x) => x.botState === 'engage' || x.botState === 'act', 'THE FIGHT', 'It arrives from the side the player is not watching.', '#cc88ff', 6],
  ], 480));
  clips.push(...await scene('map=shipment&skill=average&ver=2&habit=rusher', [
    [(x) => !!x.targetId, 'RUSHER', 'This player sprints back and forth between the same two spots.', '#4a90d9', 6],
    [(x) => x.botState === 'ambush', 'PREDICTS THE ROUTE', 'It matched the player\'s recent path to their history, predicted where they are going, and waits there pre-aimed.', '#4a90d9', 8],
  ], 300));

  const img = (f, w) => `<img src="${img64(f)}" style="width:${w}px;margin:12px 0;border-radius:6px;background:#fff">`;
  clips.push(await cardClip(browser, `
    <div style="font-size:30px;font-weight:900;color:#ff5544;letter-spacing:2px">DOES LEARNING HELP ON ITS OWN?</div>
    ${img('docs/images/m6/charts/learning_effect.png', 1000)}
    <div style="font-size:18px;color:#cbd5dc">Slightly ahead against every habit now. Clear only against expert rushers: +0.08 kills per death.</div>`, 11, 'r1'));
  clips.push(await cardClip(browser, `
    <div style="font-size:30px;font-weight:900;color:#ff5544;letter-spacing:2px">PREDICTION NEEDS A HABIT TO FIND</div>
    <table style="font-size:24px;margin-top:24px;border-collapse:collapse">
      <tr><td style="padding:8px 26px;text-align:left">Roamer</td><td style="padding:8px 26px;color:#4fe08f;font-weight:800">33%</td></tr>
      <tr><td style="padding:8px 26px;text-align:left">Rusher</td><td style="padding:8px 26px;color:#4fe08f;font-weight:800">35%</td></tr>
      <tr><td style="padding:8px 26px;text-align:left">Camper</td><td style="padding:8px 26px;color:#4fe08f;font-weight:800">72%</td></tr></table>
    <div style="font-size:18px;color:#cbd5dc;margin-top:20px">Share of path predictions within 6 m, 4 seconds ahead. Same predictor; the difference is the player.</div>`, 9, 'r2'));
  clips.push(await cardClip(browser, `
    <div style="font-size:30px;font-weight:900;color:#ff5544;letter-spacing:2px">COMING UP BEHIND CAMPERS</div>
    ${img('docs/images/m6/charts/camp_fights.png', 960)}
    <div style="font-size:18px;color:#cbd5dc">It works mechanically, but wins about as often as other fights: the scripted players see 140&ndash;215&deg; around them.<br>A real person sees far less. That needs real players to test.</div>`, 11, 'r3'));
  clips.push(await text('A LESSON ABOUT MEASURING', '', 'The same comparison, run twice with almost the same code, gave <b>+0.32</b> and then <b>+0.03</b>.<br>A match is chaotic: a small change reshuffles every fight.<br><br>Every claim now needs at least 8 seeds and a repeat run.', 9, 'r4'));
  clips.push(await text('NEXT', '', '&bull; IRB approval and pilot sessions, January 6&ndash;8<br>&bull; User study with 16 players, January 11&ndash;30<br>&bull; Log what the bot learns about each real player', 7, 'next'));

  await browser.close();
  const list = path.join(TMP, 'list.txt');
  fs.writeFileSync(list, clips.map((c) => `file '${c}'`).join('\n'));
  ff(['-f', 'concat', '-safe', '0', '-i', list, '-c:v', 'libx264', '-crf', '22', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', OUT]);
  console.log('wrote', OUT);
})();
