// Records the ~2 minute Milestone 5 video: the v0.4 bot vs. the v0.5 bot that knows its kit.
// Usage: node tools/record-m4.js [port] [outFile]   (server must be running, NEMESIS_MEMORY=0)
//   1. title card
//   2. before (v0.4) and after (v0.5) side by side, same map, expert player
//   3. v0.5 close up: waits for each tool to really happen (frag, flash, reload, dodge, wall jump)
//   4. measured results (numbers from docs/MILESTONE5.md)
const { chromium } = require('playwright');
const fs = require('fs'), path = require('path'), { execFileSync } = require('child_process');
const FF = process.env.FFMPEG || '/Volumes/workplace/HW/Capstone_Proposal/venv/lib/python3.14/site-packages/imageio_ffmpeg/binaries/ffmpeg-macos-aarch64-v9.0';
const PORT = process.argv[2] || 8091;
const OUT = path.resolve(process.argv[3] || 'docs/media/nemesis_m5_kit.mp4');
const TMP = fs.mkdtempSync('/tmp/rec-m5-');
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
    <div style="font-size:28px;margin-top:10px">Milestone 5 &middot; A bot that knows its kit</div>
    <div style="font-size:20px;margin-top:26px;color:#cbd5dc;line-height:1.6">Grenades, flashbangs, reloads, aiming down sights and wall jumps,<br>chosen by a planner that can explain every decision.</div>
    <div style="font-size:16px;margin-top:30px;color:#8a99a5">Siddharth Pathak &middot; Full Sail CSMS Capstone &middot; December 2026</div>`, 6, 'title'));

  // ---- 2. side by side: v0.4 left, v0.5 right, same map, expert player
  const sides = [];
  for (const [ver, tag, color, lines] of [
    [4, 'BEFORE · v0.4', '#9aa5ad', ['Endless ammo and no grenades: it can only run and shoot.', 'It never sees a grenade coming, and never chooses a tool.', 'Same map, same expert player.']],
    [5, 'AFTER · v0.5', '#2fb67a', ['Reloads, throws grenades and flashbangs, aims down sights.', 'Every action has a reason, shown in yellow in the panel.', 'Ammo and grenades left are on the weapon line.']],
  ]) {
    const d = await openDemo(browser, 640, 720, `map=killhouse&skill=expert&ver=${ver}`);
    await d.cam('third');
    await d.page.keyboard.press('KeyH');
    await d.wait(8);
    const start = d.at();
    for (const l of lines) { await d.cap(tag, l, color); await d.wait(10); }
    sides.push([await finish(d), start]);
  }
  const sbs = path.join(TMP, 'sbs.mp4');
  ff(['-ss', String(sides[0][1]), '-t', '30', '-i', sides[0][0], '-ss', String(sides[1][1]), '-t', '30', '-i', sides[1][0],
    '-filter_complex', '[0:v]scale=640:720,fps=30[a];[1:v]scale=640:720,fps=30[b];[a][b]hstack=inputs=2,format=yuv420p', '-an', '-c:v', 'libx264', '-crf', '22', sbs]);
  clips.push(sbs);

  // ---- 3. v0.5 close up: one long match; keep a clip each time a tool is really used
  const d = await openDemo(browser, 1280, 720, 'map=killhouse&skill=expert&ver=2');
  await d.cam('third');
  await d.wait(6);
  const act = () => d.page.evaluate(() => { const x = window.__aipov.data || {}; return x.act ? { type: x.act, why: x.why || '' } : null; });
  const segs = [];
  const want = [
    ['frag', 'GRENADE', 'It simulates 15 throw angles, bounces included, and throws the one that lands closest to the player.', '#ff8844'],
    ['flash', 'FLASHBANG', 'Then it looks away from its own flash and pushes in while the player is blind.', '#ffffff'],
    ['reload', 'RELOAD', 'It reloads from cover when it can, and swaps to the pistol instead in a close fight.', '#5df'],
    ['evade', 'DODGE', 'It noticed the player\'s grenade and runs out of the blast before it goes off.', '#7f7'],
    ['wall', 'WALL JUMP', 'A wall jump makes it much harder to hit than a straight strafe.', '#cc88ff'],
    ['punish', 'PUNISH', 'A player who can\'t shoot back right now is the best moment to attack.', '#ff5544'],
  ];
  const done = new Set();
  const t0 = d.at();
  while (done.size < want.length && d.at() - t0 < 540) {
    const a = await act();
    const w = a && a.why && want.find((x) => x[0] === a.type && !done.has(x[0]));
    if (w) {
      done.add(w[0]);
      const s0 = d.at();
      // the caption is the bot's own reason for this action, so caption and panel always agree
      await d.cap(w[1], `<span style="color:#ffd84a">${a.why.charAt(0).toUpperCase() + a.why.slice(1)}.</span><br><span style="font-size:15px;color:#cbd5dc">${w[2]}</span>`, w[3]);
      await d.wait(5);
      await d.cap('', '');
      segs.push([s0, d.at()]);
      if (done.size === 2) {   // once, show the panel reasoning up close in first person
        await d.cam('first'); await d.wait(0.5);
        const s1 = d.at();
        await d.cap('1ST PERSON', 'Through the bot\'s eyes. The yellow <b>why</b> line says why it chose what it is doing; below it, the other options it weighed.', '#ffd84a');
        await d.wait(8); await d.cap('', ''); segs.push([s1, d.at()]);
        await d.cam('third');
      }
    }
    await d.wait(0.2);
  }
  console.log('tools shown:', [...done].join(', '));
  const long = await finish(d);
  segs.forEach(([s, e], i) => clips.push(norm(long, s, e, 'seg' + i)));

  // ---- 4. measured results (docs/MILESTONE5.md, 540 simulated matches)
  const row = (a, b, c) => `<tr><td style="padding:7px 18px;text-align:left">${a}</td><td style="padding:7px 18px;color:#9aa5ad">${b}</td><td style="padding:7px 18px;color:#4fe08f;font-weight:800">${c}</td></tr>`;
  const head = (a, b) => `<tr style="color:#8a99a5;font-size:15px"><td></td><td style="padding:4px 18px">${a}</td><td style="padding:4px 18px">${b}</td></tr>`;
  clips.push(await cardClip(browser, `
    <div style="font-size:34px;font-weight:900;color:#ff5544;letter-spacing:3px">MEASURED: v0.4 vs v0.5</div>
    <div style="font-size:16px;color:#8a99a5;margin:8px 0 18px">540 simulated matches &middot; 6 maps &times; 3 player skill levels &times; 5 seeds &middot; 10 minutes each</div>
    <table style="font-size:21px;border-collapse:collapse">${head('v0.4', 'v0.5')}
      ${row('Kills per death vs. expert players', '0.53', '0.86')}
      ${row('Kills per death vs. average players', '0.79', '1.36')}
      ${row('Hit rate', '21.0%', '23.9%')}
      ${row('Damage taken per grenade thrown at it', '33', '23')}
      ${row('Grenades it ran from and escaped', '&ndash;', '66 of 69')}
    </table>`, 11, 'res1'));
  clips.push(await cardClip(browser, `
    <div style="font-size:30px;font-weight:900;color:#ff5544;letter-spacing:2px">IT PLAYS AT THE PLAYER'S LEVEL</div>
    <img src="${img64('docs/images/m5/charts/kit_by_skill.png')}" style="width:980px;margin:14px 0;border-radius:6px;background:#fff">
    <div style="font-size:18px;color:#cbd5dc">Against a beginner it barely uses its kit. Against an expert it uses all of it.</div>`, 9, 'res2'));
  clips.push(await cardClip(browser, `
    <div style="font-size:34px;font-weight:900;color:#ff5544;letter-spacing:3px">NEXT</div>
    <div style="font-size:21px;margin-top:22px;color:#e6ecf0;line-height:1.8;text-align:left">
      &bull; Make learning the player pay off on its own, now that the bot has more ways to act on it<br>
      &bull; Predict the player from their last few positions, not just one<br>
      &bull; Test against real players in the user study</div>`, 7, 'next'));

  await browser.close();
  const list = path.join(TMP, 'list.txt');
  fs.writeFileSync(list, clips.map((c) => `file '${c}'`).join('\n'));
  ff(['-f', 'concat', '-safe', '0', '-i', list, '-c:v', 'libx264', '-crf', '22', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', OUT]);
  console.log('wrote', OUT);
})();
