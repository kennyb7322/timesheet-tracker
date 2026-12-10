// Shared helpers for the frontend part 2 Playwright specs (CommonJS). Usage in a spec:
//   const T = require('./lib.cjs'); const { ok, step } = T;
// Environment: BASE (or argv[2]) server URL, VP=WxH viewport (default 390x844), SHOTS=0 turns screenshots off.
const path = require('node:path');
const fs = require('node:fs');
const { chromium } = require('playwright');

const BASE = (process.argv[2] || process.env.BASE || 'http://127.0.0.1:8112').replace(/\/$/, '');
const VP = (process.env.VP || '390x844').split('x').map(Number);
const VIEWPORT = { width: VP[0], height: VP[1] };
const TAG = `${VP[0]}x${VP[1]}`;
const SHOTS = process.env.SHOTS !== '0';
const SHOT_DIR = path.join(__dirname, '..', '..', 'docs', 'screenshots');
const failures = [];
const consoleErrors = [];
let browser = null;

const ok = (cond, msg) => { if (!cond) { failures.push(msg); console.log('  FAIL', msg); } else console.log('  ok  ', msg); };
const step = (name) => console.log(`\n[${TAG}] ${name}`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function api(pathname, { method = 'GET', body, token } = {}) {
  const res = await fetch(`${BASE}/api${pathname}`, {
    method,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...(token ? { Authorization: `Bearer ${token}`, 'X-RB-Authorization': `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch { /* not JSON */ }
  return { status: res.status, data };
}

const randomPair = () => Array.from({ length: 16 }, () => Math.floor(Math.random() * 16).toString(16)).join('');

// A throwaway demo account in a partition (pair). Returns { token, user, pair }.
async function demoUser(as, pair) {
  const r = await api('/demo/login', { method: 'POST', body: { as, pair } });
  if (r.status !== 200) throw new Error(`demo login failed: ${r.status} ${JSON.stringify(r.data)}`);
  return { token: r.data.token, user: r.data.user, pair: r.data.pair };
}

async function launch() {
  if (!browser) browser = await chromium.launch();
  return browser;
}

// A page with a token preloaded under rb_token.<ns>. Records console errors (resource 4xx/5xx noise is ignored).
async function openPage({ ns, token, viewport = VIEWPORT, geolocation, light = false, extra = {} } = {}) {
  const b = await launch();
  const ctx = await b.newContext({
    viewport, deviceScaleFactor: 1, serviceWorkers: 'block',
    ...(geolocation ? { permissions: ['geolocation'], geolocation } : {}),
    ...extra,
  });
  if (token) await ctx.addInitScript(([k, v]) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } }, [`rb_token.${ns}`, token]);
  if (light) await ctx.addInitScript(() => { try { localStorage.setItem('rb_theme', 'light'); } catch { /* ignore */ } });
  const page = await ctx.newPage();
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|net::ERR/.test(m.text())) consoleErrors.push(`${m.text()}`); });
  page.on('pageerror', (e) => consoleErrors.push(`pageerror: ${e.message}`));
  page.setDefaultTimeout(20000);
  return { ctx, page };
}

// Screenshots wait for sheet animations to settle and hide transient toasts so the images show the screen itself.
async function shot(page, name) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOT_DIR, { recursive: true });
  await page.waitForTimeout(450);
  const hide = await page.addStyleTag({ content: '.toast-stack{visibility:hidden!important}' });
  await page.screenshot({ path: path.join(SHOT_DIR, `${name}-${TAG}.jpg`), type: 'jpeg', quality: 74 });
  await hide.evaluate((n) => n.remove());
}

// ---- accessibility probes (run in the page) ----
async function smallTargets(page) {
  return page.evaluate(() => {
    const out = [];
    document.querySelectorAll('button, a.btn, input:not([type=hidden]), select, textarea, [role=radio], [role=switch]').forEach((el) => {
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      if (!r.width || !r.height || cs.visibility === 'hidden' || cs.display === 'none') return;
      if (el.closest('[hidden]')) return;
      if (el.type === 'checkbox' && el.closest('label')) { const lr = el.closest('label').getBoundingClientRect(); if (lr.height >= 44) return; }
      if (r.width < 43.5 || r.height < 43.5) out.push(`${el.tagName.toLowerCase()} "${(el.getAttribute('aria-label') || el.textContent || el.id || '').trim().slice(0, 30)}" ${Math.round(r.width)}x${Math.round(r.height)}`);
    });
    return out;
  });
}
async function unlabelled(page) {
  return page.evaluate(() => {
    const out = [];
    document.querySelectorAll('input:not([type=hidden]), select, textarea').forEach((el) => {
      const r = el.getBoundingClientRect();
      if (!r.width || el.closest('[hidden]')) return;
      const hasLabel = (el.labels && el.labels.length) || el.getAttribute('aria-label') || el.getAttribute('aria-labelledby');
      if (!hasLabel) out.push(el.outerHTML.slice(0, 80));
      if (el.type !== 'file' && parseFloat(getComputedStyle(el).fontSize) < 16) out.push(`font<16: ${el.outerHTML.slice(0, 60)}`);
    });
    return out;
  });
}
const hOverflow = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

async function a11y(page, label) {
  const small = await smallTargets(page);
  ok(small.length === 0, `${label}: every control is at least 44x44 px${small.length ? ` (${small.slice(0, 4).join('; ')})` : ''}`);
  const un = await unlabelled(page);
  ok(un.length === 0, `${label}: every input has a label and a 16px font${un.length ? ` (${un.slice(0, 3).join('; ')})` : ''}`);
  ok((await hOverflow(page)) <= 0, `${label}: no horizontal scroll`);
  ok((await page.evaluate(() => { const f = document.querySelector('.frame'); return f ? f.scrollTop : 0; })) === 0, `${label}: the app frame never scrolls by itself`);
}


// WCAG contrast of every visible text element against its effective background (4.5:1, or 3:1 for large text).
async function contrastIssues(page) {
  return page.evaluate(() => {
    const parse = (c) => { const m = c.match(/rgba?\(([^)]+)\)/); if (!m) return null; const [r, g, b, a = 1] = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return { r, g, b, a }; };
    const lum = ({ r, g, b }) => { const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b); };
    const bgOf = (el) => {
      for (let n = el; n; n = n.parentElement) {
        const cs = getComputedStyle(n);
        if (cs.backgroundImage && cs.backgroundImage.includes('gradient')) { const m = cs.backgroundImage.match(/rgba?\([^)]+\)/); if (m) return parse(m[0]); }
        const c = parse(cs.backgroundColor);
        if (c && c.a > 0.5) return c;
      }
      return { r: 255, g: 255, b: 255 };
    };
    const out = [];
    const seen = new Set();
    document.querySelectorAll('body *').forEach((el) => {
      const own = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim());
      if (!own) return;
      const r = el.getBoundingClientRect();
      const cs = getComputedStyle(el);
      if (!r.width || !r.height || cs.visibility === 'hidden' || cs.display === 'none' || el.closest('svg') || el.closest('.demo-ribbon') || el.closest('[hidden]')) return;
      const fg = parse(cs.color); const bg = bgOf(el);
      if (!fg) return;
      const ratio = (Math.max(lum(fg), lum(bg)) + 0.05) / (Math.min(lum(fg), lum(bg)) + 0.05);
      const size = parseFloat(cs.fontSize); const bold = Number(cs.fontWeight) >= 700;
      const need = size >= 24 || (bold && size >= 18.66) ? 3 : 4.5;
      const disabled = el.closest('button:disabled, input:disabled, [aria-disabled="true"]');
      if (ratio < need && !disabled) {
        const key = `${el.tagName}.${el.className}:${el.textContent.trim().slice(0, 24)}`;
        if (!seen.has(key)) { seen.add(key); out.push(`${ratio.toFixed(2)} < ${need} ${key}`); }
      }
    });
    return out;
  });
}

// A large noisy JPEG (about 1600x1200) produced in the browser, to prove client-side downscaling to <= 400 KB.
async function bigJpeg(page) {
  const b64 = await page.evaluate(() => {
    const c = document.createElement('canvas'); c.width = 1600; c.height = 1200;
    const g = c.getContext('2d');
    const grad = g.createLinearGradient(0, 0, 1600, 1200); grad.addColorStop(0, '#2b6cb0'); grad.addColorStop(1, '#f6ad55');
    g.fillStyle = grad; g.fillRect(0, 0, 1600, 1200);
    for (let i = 0; i < 6000; i += 1) { g.fillStyle = `rgba(${(i * 37) % 255},${(i * 91) % 255},${(i * 53) % 255},0.5)`; g.fillRect((i * 131) % 1600, (i * 71) % 1200, 40, 40); }
    return c.toDataURL('image/jpeg', 0.95).split(',')[1];
  });
  return Buffer.from(b64, 'base64');
}

const money = (t) => { const m = /\$(\d+(?:,\d{3})*\.\d{2})/.exec(t || ''); return m ? m[1] : null; };

async function finish(name) {
  if (browser) await browser.close();
  const real = consoleErrors.filter((e) => !/status of (401|403|404|409|422|429)/.test(e));
  if (real.length) { console.log('\nConsole errors:'); real.slice(0, 8).forEach((e) => console.log('  -', e)); }
  ok(real.length === 0, `${name}: no unexpected console or page errors`);
  console.log(`\n${name} [${TAG}]: ${failures.length ? `${failures.length} FAILED` : 'all checks passed'}`);
  if (failures.length) failures.forEach((f) => console.log('  - ' + f));
  process.exit(failures.length ? 1 : 0);
}

// Words that must not appear on a page: the old brand names (built in, written so this file does not match itself) plus the private
// list read from a file outside the repository (same lookup order and format as tools/wordlist.py).
function forbiddenPatterns() {
  const os = require('node:os');
  const root = path.join(__dirname, '..', '..');
  const cands = [process.env.RB_WORDLIST_FILE, path.join(root, '.wordlist.local'),
    path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'rideshareb', 'wordlist.txt')].filter(Boolean);
  const pats = [/\bU[C]S[\s_-]*R[i]des/i, /\bU[C][\s_-]+S[o]lutions/i];
  for (const f of cands) {
    let text;
    try { text = fs.readFileSync(f, 'utf8'); } catch { continue; }
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
    if (!lines.length) continue;
    for (const l of lines) {
      const src = l.startsWith('re:') ? l.slice(3).trim() : l.split(/\s+/).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('[\\s_-]*');
      pats.push(new RegExp(src, 'i'));
    }
    break;
  }
  return pats;
}

module.exports = { forbiddenPatterns, contrastIssues, BASE, VIEWPORT, TAG, ok, step, sleep, api, demoUser, randomPair, openPage, shot, a11y, smallTargets, unlabelled, hOverflow, bigJpeg, money, finish, launch };
