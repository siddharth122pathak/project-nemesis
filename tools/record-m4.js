// Records the ~2 minute Milestone 4 before/after video.
// Usage: node tools/record-m4.js [port] [outFile]   (server must be running, NEMESIS_MEMORY=0)
//   1. title card
//   2. before (v0.1) and after (v0.4) side by side on the same map
//   3. v0.4 close up: human-speed turning, what it learned, ambush, skill rating
//   4. measured results (numbers from docs/MILESTONE4.md) and the learning-over-the-match chart
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const FF = process.env.FFMPEG || '/Volumes/workplace/HW/Capstone_Proposal/venv/lib/python3.14/site-packages/imageio_ffmpeg/binaries/ffmpeg-macos-aarch64-v9.0';
const PORT = process.argv[2] || 8091;
const OUT = path.resolve(process.argv[3] || 'docs/media/nemesis_m4_before_after.mp4');
const TMP = fs.mkdtempSync('/tmp/rec-m4-');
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

  clips.push(await cardClip(browser, `
    <div style="font-size:56px;font-weight:900;letter-spacing:6px;color:#ff5544">NEMESIS ENGINE</div>
    <div style="font-size:28px;margin-top:10px">Milestone 4 &middot; Before and after</div>
    <div style="font-size:20px;margin-top:26px;color:#cbd5dc;line-height:1.6">A game bot that learns how you play,<br>and now plays the way a person does.</div>
    <div style="font-size:16px;margin-top:30px;color:#8a99a5">Siddharth Pathak &middot; Full Sail CSMS Capstone &middot; December 2026</div>`, 6, 'title'));

  // ---- 2. side by side: same map, v0.1 on the left, v0.4 on the right (recorded one after the other)
  const sides = [];
  for (const [ver, tag, color, lines] of [
    [1, 'BEFORE &middot; v0.1', '#9aa5ad', ['No route planning: it walks into walls and gets stuck.', 'It snaps straight round to aim, faster than any person could.']],
    [2, 'AFTER &middot; v0.4', '#2fb67a', ['Plans a route through every room, door and stairway.', 'Sprints, slides and turns at a human speed.']],
  ]) {
    const d = await openDemo(browser, 640, 720, `map=killhouse&skill=average&ver=${ver}`);
    await d.cam('third');
    await d.page.keyboard.press('KeyH');   // small panel so the bot stays visible
    await d.wait(6);
    const start = d.at();
    await d.cap(tag.replace('&middot;', '·'), lines[0], color); await d.wait(12);
    await d.cap(tag.replace('&middot;', '·'), lines[1], color); await d.wait(12);
    sides.push([await finish(d), start]);
  }
  const sbs = path.join(TMP, 'sbs.mp4');
  ff(['-ss', String(sides[0][1]), '-t', '24', '-i', sides[0][0], '-ss', String(sides[1][1]), '-t', '24', '-i', sides[1][0],
    '-filter_complex', '[0:v]scale=640:720,fps=30[a];[1:v]scale=640:720,fps=30[b];[a][b]hstack=inputs=2,format=yuv420p', '-an', '-c:v', 'libx264', '-crf', '22', sbs]);
  clips.push(sbs);

  // ---- 3. v0.4 close up. It needs a few minutes of watching the player before it trusts its path
  // predictions, so this records one long match and keeps only the marked parts.
  const d = await openDemo(browser, 1280, 720, 'map=districts&skill=average&ver=2');
  const segs = [];
  const seg = async (secs, tag, text, color, camMode, settle = 0.8) => {
    if (camMode) await d.cam(camMode);
    await d.wait(settle);
    const s = d.at();
    await d.cap(tag, text, color);
    await d.wait(secs);
    await d.cap('', '');
    segs.push([s, d.at()]);
  };
  await d.cam('third');
  await d.wait(10);
  await seg(11, '1ST PERSON', 'Through the bot\'s eyes. It turns no faster than a person moving a mouse, so a player who gets behind it has a moment to react.', '#5df', 'first');
  await d.cam('third');
  await d.wait(40);
  await d.page.keyboard.press('KeyL');   // show what it learned
  await seg(11, 'LEARNING', '<span style="color:#fc3">Yellow tiles</span>: where this player usually goes. <span style="color:#f45">Red</span>: where the bot died and where it was shot from.', '#fc3', 'world');
  await d.cam('third');
  await seg(9, 'LEARNING', 'Every second it checks its own guess of where the player would be against where they really went, and drops guesses that were wrong.', '#fc3');
  // wait for an ambush (up to 7 more minutes)
  let ambush = false;
  for (let i = 0; i < 1680 && !ambush; i++) { await d.wait(0.25); ambush = (await d.state()) === 'ambush'; }
  if (ambush) {
    await seg(11, 'AMBUSH', 'Its prediction has proven right, so it stops roaming and <b>waits, pre-aimed</b>, where it expects the player to come through, like a person holding an angle.', '#cc88ff', null, 0);
  } else console.warn('no ambush seen; the video skips that part');
  // show the skill part while its rating matches how the player is scripted (the panel shows both)
  const ratedRight = () => d.page.evaluate(() => /player skill:\s*AVERAGE[^\n]*scripted as average/i.test(document.body.innerText));
  for (let i = 0; i < 120 && !(await ratedRight()); i++) await d.wait(0.5);
  await seg(9, 'SKILL LEVEL', 'It also rates the player\'s skill every 5 seconds (beginner, average or expert) and changes how hard it plays to match.', '#ff5544');
  const long = await finish(d);
  segs.forEach(([s, e], i) => clips.push(norm(long, s, e, 'seg' + i)));

  // ---- 4. measured results (docs/MILESTONE4.md, 360 simulated matches)
  const row = (a, b, c) => `<tr><td style="padding:7px 18px;text-align:left">${a}</td><td style="padding:7px 18px;color:#9aa5ad">${b}</td><td style="padding:7px 18px;color:#4fe08f;font-weight:800">${c}</td></tr>`;
  const head = (a, b) => `<tr style="color:#8a99a5;font-size:15px"><td></td><td style="padding:4px 18px">${a}</td><td style="padding:4px 18px">${b}</td></tr>`;
  clips.push(await cardClip(browser, `
    <div style="font-size:34px;font-weight:900;color:#ff5544;letter-spacing:3px">MEASURED: BEFORE vs AFTER</div>
    <div style="font-size:16px;color:#8a99a5;margin:8px 0 18px">360 simulated matches &middot; 6 maps &times; 3 player skill levels &times; 5 seeds &middot; 10 minutes each</div>
    <table style="font-size:21px;border-collapse:collapse">${head('v0.1', 'v0.4')}
      ${row('Time stuck while moving', '18.6%', '0.04%')}
      ${row('Shots fired while facing away', '304', '0')}
      ${row('Turns faster than a person can flick', '286,735', '0')}
      ${row('Share of the map it reaches', '25%', '50%')}
      ${row('Kills per death against expert players', '0.25', '0.54')}
    </table>`, 11, 'res1'));
  clips.push(await cardClip(browser, `
    <div style="font-size:34px;font-weight:900;color:#ff5544;letter-spacing:3px">IMPROVED SINCE MILESTONE 2</div>
    <div style="font-size:16px;color:#8a99a5;margin:8px 0 18px">Same seeds, same maps, same simulated players</div>
    <table style="font-size:21px;border-collapse:collapse">${head('Milestone 2', 'Milestone 4')}
      ${row('Hit rate while sprinting, sliding, jumping', '16.8%', '22.5%')}
      ${row('Experts still rated "expert" at match end', '18 of 30', '26 of 30')}
      ${row('Beginners rated correctly', '25 of 30', '30 of 30')}
      ${row('Fights won when it starts from an ambush', '&ndash;', '45%')}
      ${row('Fights won otherwise', '&ndash;', '38%')}
    </table>`, 11, 'res2'));
  clips.push(await cardClip(browser, `
    <div style="font-size:30px;font-weight:900;color:#ff5544;letter-spacing:2px">GETTING BETTER DURING THE MATCH</div>
    <img src="${img64('docs/images/m4/charts/learning_curve_expert.png')}" style="width:1000px;margin:14px 0;border-radius:6px;background:#fff">
    <div style="font-size:18px;color:#cbd5dc">Against expert players the full bot wins more fights from the start, and every version wins more as the match goes on.</div>`, 10, 'res3'));
  clips.push(await cardClip(browser, `
    <div style="font-size:34px;font-weight:900;color:#ff5544;letter-spacing:3px">NEXT</div>
    <div style="font-size:21px;margin-top:22px;color:#e6ecf0;line-height:1.8;text-align:left">
      &bull; Predict the player's path from their last few positions, so it can ambush more often<br>
      &bull; Start a returning player's match with the plan that beat them last time<br>
      &bull; Test against real players in the user study</div>`, 7, 'next'));

  await browser.close();
  const list = path.join(TMP, 'list.txt');
  fs.writeFileSync(list, clips.map((c) => `file '${c}'`).join('\n'));
  ff(['-f', 'concat', '-safe', '0', '-i', list, '-c:v', 'libx264', '-crf', '22', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', OUT]);
  console.log('wrote', OUT, 'ambush shown:', ambush);
})();
