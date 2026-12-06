// Side-by-side demo page: the rider app (left) and the driver app (right), each in a phone frame and signed in with its own
// throwaway demo account. Both frames share one demo "pair" so they see each other's rides and drivers (API 3.1).
import '../index.css';
import './demo.css';

const HEX16 = /^[0-9a-f]{16}$/;
const STORE = 'rb_demo_pair';

function randomPair() {
  const b = new Uint8Array(8);
  (window.crypto || window.msCrypto).getRandomValues(b);
  return Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');
}

function pickPair() {
  const q = new URLSearchParams(window.location.search).get('pair');
  if (q && HEX16.test(q)) return q;
  try { const s = localStorage.getItem(STORE); if (s && HEX16.test(s)) return s; } catch { /* storage blocked */ }
  return randomPair();
}

function el(tag, attrs = {}, ...kids) {
  const n = document.createElement(tag);
  Object.entries(attrs).forEach(([k, v]) => { if (k === 'class') n.className = v; else if (v !== false && v != null) n.setAttribute(k, v); });
  kids.flat().forEach((k) => n.append(k instanceof Node ? k : document.createTextNode(k)));
  return n;
}

function phone(role, label, src) {
  return el('section', { class: 'demo-phone', 'aria-label': `${label} app` },
    el('h2', { class: 'demo-phone-title' }, label),
    el('div', { class: 'demo-bezel' },
      el('iframe', { class: 'demo-frame', id: `frame-${role}`, src, title: `${label} app (demo)`, loading: 'eager', allow: 'geolocation; camera' })));
}

async function isDemo() {
  try { const r = await fetch('/api/health', { headers: { Accept: 'application/json' } }); return !!(await r.json()).demo; } catch { return false; }
}

async function main() {
  const root = document.getElementById('demo-root');
  const pair = pickPair();
  try { localStorage.setItem(STORE, pair); } catch { /* ignore */ }
  const demo = await isDemo();

  const header = el('header', { class: 'demo-head' },
    el('a', { class: 'demo-brand', href: '/', 'aria-label': 'RideshareB home' },
      el('img', { src: '/favicon.svg', alt: '', width: '34', height: '34' }),
      el('span', {}, 'RideshareB', el('small', {}, 'by You See Solutions'))),
    el('h1', {}, 'Side-by-side demo'),
    el('p', { class: 'demo-tag' }, 'Ride. Hire by the hour. Hand off deliveries.'));
  root.append(header);

  if (!demo) {
    root.append(el('p', { class: 'demo-off', role: 'status' }, 'Demo mode is switched off on this server, so the side-by-side demo is not available. ',
      el('a', { href: '/' }, 'Open the app')));
    return;
  }

  const stage = el('div', { class: 'demo-stage' },
    phone('rider', 'Rider', `/?as=rider&pair=${pair}`),
    phone('driver', 'Driver', `/?as=driver&pair=${pair}`));
  root.append(stage);

  const second = el('a', { id: 'second-driver', href: `/?as=driver&pair=${pair}`, target: '_blank', rel: 'noopener' }, 'Add a second driver');
  const reset = el('button', { type: 'button', class: 'demo-reset', id: 'reset-demo' }, 'Start over with new demo accounts');
  reset.addEventListener('click', () => {
    try { localStorage.removeItem('rb_token.rider'); localStorage.removeItem('rb_token.driver'); } catch { /* ignore */ }
    window.location.reload();
  });

  root.append(el('footer', { class: 'demo-caption' },
    el('p', { class: 'demo-copy' }, el('b', {}, 'Demo - no money moves. Please do not enter real personal data.')),
    el('p', {}, 'Left is the rider app and right is the driver app. Each frame is signed in with its own throwaway demo account, and both share one demo group so they see each other. Demo drivers are simulated near your pickup.'),
    el('ol', { class: 'demo-steps' },
      el('li', {}, 'In the driver frame, tap the switch to go online. Open requests appear under it.'),
      el('li', {}, 'In the rider frame, book a ride or a delivery. A live driver gets 60 seconds to accept it, or tap "Demo: send a simulated driver now".'),
      el('li', {}, 'Deliveries: give the pickup PIN from the rider frame to the driver, then the delivery PIN at drop-off.'),
      el('li', {}, 'Relay: the driver offers a hand-off; open a second driver below and enter the PIN, or wait for a simulated driver.')),
    el('p', { class: 'demo-pair' }, 'Demo group ', el('code', { id: 'demo-pair' }, pair), ' - ', second, ' - ', reset)));
}

main();
