// Generates the PWA icons by rasterising an SVG with Playwright's chromium.
// Usage: node tools/gen_icons.cjs   (writes frontend/public/icons/*.png and frontend/public/favicon.svg)
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');

const OUT = path.join(__dirname, '..', 'frontend', 'public');
const ICONS = path.join(OUT, 'icons');

// RB mark: dark tile, mint rounded square with a bold "B" built from strokes. `pad` shrinks the art for maskable safe zones.
function svg({ size, bleed = false, scale = 1 }) {
  const r = bleed ? 0 : size * 0.22;
  const art = size * 0.72 * scale;
  const off = (size - art) / 2;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#16E0A3"/><stop offset="1" stop-color="#0FB587"/></linearGradient>
  </defs>
  <rect width="${size}" height="${size}" rx="${r}" fill="#0A0E14"/>
  <g transform="translate(${off} ${off}) scale(${art / 64})">
    <rect width="64" height="64" rx="16" fill="url(#g)"/>
    <path d="M18 46V18h13a8 8 0 0 1 0 16H18m12 0h4a7 7 0 0 1 0 14H18" fill="none" stroke="#04130E" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round"/>
  </g>
</svg>`;
}

(async () => {
  fs.mkdirSync(ICONS, { recursive: true });
  const jobs = [
    ['icons/icon-192.png', { size: 192 }],
    ['icons/icon-512.png', { size: 512 }],
    ['icons/icon-maskable-512.png', { size: 512, bleed: true, scale: 0.8 }], // full-bleed background, art inside the safe zone
    ['icons/apple-touch-icon.png', { size: 180, bleed: true, scale: 0.9 }], // iOS rounds the corners itself
  ];
  const browser = await chromium.launch();
  const page = await browser.newPage();
  for (const [file, opts] of jobs) {
    await page.setViewportSize({ width: opts.size, height: opts.size });
    await page.setContent(`<html><body style="margin:0;background:transparent">${svg(opts)}</body></html>`);
    await page.screenshot({ path: path.join(OUT, file), omitBackground: true, clip: { x: 0, y: 0, width: opts.size, height: opts.size } });
    console.log('wrote', file);
  }
  await browser.close();
  fs.writeFileSync(path.join(OUT, 'favicon.svg'), svg({ size: 64 }));
  console.log('wrote favicon.svg');
})().catch((e) => { console.error(e); process.exit(1); });
