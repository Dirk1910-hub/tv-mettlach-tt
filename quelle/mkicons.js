const { chromium } = require('playwright');
const fs = require('fs');
(async () => {
  const svg = fs.readFileSync('icon.svg', 'utf8');
  const b = await chromium.launch();
  for (const [name, size, pad] of [['icon-192.png', 192, 0], ['icon-512.png', 512, 0], ['apple-touch-icon.png', 180, 0], ['icon-maskable-512.png', 512, 0.14]]) {
    const p = await b.newPage({ viewport: { width: size, height: size } });
    const inner = pad ? Math.round(size * (1 - 2 * pad)) : size;
    await p.setContent(`<body style="margin:0;background:#1a4f86;display:grid;place-items:center;width:${size}px;height:${size}px"><div style="width:${inner}px;height:${inner}px">${svg.replace('<svg ', '<svg width="100%" height="100%" ')}</div></body>`);
    await p.screenshot({ path: 'icons/' + name });
    await p.close();
  }
  await b.close();
})();
