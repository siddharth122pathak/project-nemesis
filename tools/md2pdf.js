// Renders docs/<name>.html to docs/<name>.pdf with Chromium. Usage: node tools/md2pdf.js MILESTONE5
const { chromium } = require('playwright');
const path = require('path');
(async () => {
  const name = process.argv[2], dir = path.resolve(__dirname, '..', 'docs');
  const b = await chromium.launch(); const p = await b.newPage();
  await p.goto('file://' + path.join(dir, name + '.html')); await p.waitForLoadState('networkidle');
  await p.pdf({ path: path.join(dir, name + '.pdf'), format: 'Letter', margin: { top: '0.6in', bottom: '0.6in', left: '0.6in', right: '0.6in' } });
  await b.close();
})();
