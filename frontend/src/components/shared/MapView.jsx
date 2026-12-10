import { useId } from 'react';
import { DEFAULT_CENTER } from '../../places';
import { carFraction } from './mapMath';

// Stylised, illustrative map (inline SVG, no tiles, no GPS). Draws pins for the pickup, numbered stops and the drop-off joined by a
// route line, an optional relay hand-off marker, nearby cars around the pickup, and a car placed along the route from the trip
// milestone. The car glides between positions (CSS transition, switched off for reduced motion). The caption says it is illustrative.
const W = 320;
const known = (p) => !!p && Number.isFinite(p.lat) && Number.isFinite(p.lng) && !(p.lat === 0 && p.lng === 0);
const ll = (d) => ({ lat: d.lat ?? d.current_lat, lng: d.lng ?? d.current_lng });
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const PIN = 'M0 0C-3-5-11-12-11-20A11 11 0 1 1 11-20C11-12 3-5 0 0Z';

function layoutRoute(pts, H) {
  const n = pts.length;
  const padX = 40; const padTop = 54; const padBottom = 26;
  if (pts.every(known)) {
    const cos = Math.cos((pts[0].lat * Math.PI) / 180);
    const xs = pts.map((p) => p.lng * cos);
    const ys = pts.map((p) => -p.lat);
    const minX = Math.min(...xs); const minY = Math.min(...ys);
    const spanX = Math.max(Math.max(...xs) - minX, 1e-4);
    const spanY = Math.max(Math.max(...ys) - minY, 1e-4);
    const scale = Math.min((W - 2 * padX) / spanX, (H - padTop - padBottom) / spanY);
    const offX = (W - spanX * scale) / 2; const offY = padTop + (H - padTop - padBottom - spanY * scale) / 2;
    return xs.map((x, i) => ({ x: offX + (x - minX) * scale, y: offY + (ys[i] - minY) * scale }));
  }
  // Addresses without coordinates: an illustrative zig-zag from bottom-left to top-right.
  return pts.map((_, i) => {
    const t = n === 1 ? 0 : i / (n - 1);
    const wobble = i === 0 || i === n - 1 ? 0 : (i % 2 ? -1 : 1) * 22;
    return { x: 46 + t * (W - 92), y: padTop + (H - padTop - padBottom) * (1 - t) + wobble };
  });
}

function segLengths(points) { return points.slice(1).map((p, i) => Math.hypot(p.x - points[i].x, p.y - points[i].y)); }

// Point at fraction t (0..1) along the polyline.
function along(points, t) {
  if (points.length === 1) return points[0];
  const segs = segLengths(points);
  const total = segs.reduce((a, b) => a + b, 0) || 1;
  let want = clamp(t, 0, 1) * total;
  for (let i = 0; i < segs.length; i += 1) {
    if (want <= segs[i] || i === segs.length - 1) {
      const f = segs[i] ? want / segs[i] : 0;
      return { x: points[i].x + (points[i + 1].x - points[i].x) * f, y: points[i].y + (points[i + 1].y - points[i].y) * f };
    }
    want -= segs[i];
  }
  return points[points.length - 1];
}

// The part of the route already travelled, as a point list ending at fraction t.
function upTo(points, t) {
  const segs = segLengths(points);
  const total = segs.reduce((a, b) => a + b, 0) || 1;
  let want = clamp(t, 0, 1) * total;
  const out = [points[0]];
  for (let i = 0; i < segs.length; i += 1) {
    if (want >= segs[i]) { out.push(points[i + 1]); want -= segs[i]; } else { out.push(along(points.slice(i, i + 2), segs[i] ? want / segs[i] : 0)); break; }
  }
  return out;
}

// Cars at nearly the same coordinates would pile up on each other and on the pickup pin, so nudge them apart (deterministic, a few passes).
// The positions are illustrative anyway; this only keeps every car and the pin readable.
function spreadCars(cars, anchors, h) {
  const out = cars.map((c) => ({ ...c }));
  const CAR_GAP = 34; const PIN_GAP = 30;
  for (let pass = 0; pass < 40; pass += 1) {
    let moved = false;
    for (let i = 0; i < out.length; i += 1) {
      for (let j = i + 1; j < out.length; j += 1) {
        const dx = out[j].x - out[i].x; const dy = out[j].y - out[i].y;
        const d = Math.hypot(dx, dy);
        if (d >= CAR_GAP) continue;
        const ang = d > 0.01 ? Math.atan2(dy, dx) : i * 2.4 + 1;
        const push = (CAR_GAP - d) / 2 + 0.5;
        out[i].x -= Math.cos(ang) * push; out[i].y -= Math.sin(ang) * push;
        out[j].x += Math.cos(ang) * push; out[j].y += Math.sin(ang) * push;
        moved = true;
      }
      anchors.forEach((a) => {
        const dx = out[i].x - a.x; const dy = out[i].y - a.y;
        const d = Math.hypot(dx, dy);
        if (d >= PIN_GAP) return;
        const ang = d > 0.01 ? Math.atan2(dy, dx) : i * 2.4 + 1;
        const push = PIN_GAP - d + 0.5;
        out[i].x += Math.cos(ang) * push; out[i].y += Math.sin(ang) * push;
        moved = true;
      });
    }
    out.forEach((c) => { c.x = clamp(c.x, 24, W - 24); c.y = clamp(c.y, 40, h - 24); });
    if (!moved) break;
  }
  return out;
}

const CarGlyph = ({ color = '#16E0A3', selected = false, size = 15 }) => (
  <g>
    <circle r={size} fill={color} stroke={selected ? 'var(--text)' : '#04130E'} strokeWidth={selected ? 3 : 1.5} />
    <g transform="translate(-9,-9) scale(0.75)" fill="none" stroke="#04130E" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 17h14l-1.5-5.5a2 2 0 0 0-1.9-1.5H8.4a2 2 0 0 0-1.9 1.5L5 17Z" /><path d="M3 17h18" />
      <circle cx="7.5" cy="17.5" r="1.5" /><circle cx="16.5" cy="17.5" r="1.5" />
    </g>
  </g>
);

export default function MapView({
  pickup, dropoff, stops = [], drivers = [], driver = null, status, milestone, progress, center, relay = false, leg = 1,
  pickupLabel = 'Pickup', dropoffLabel = 'Drop-off', tall = false, compact = false, badge, selectedDriverId, caption = true,
}) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const H = tall ? 260 : (compact ? 132 : 196);
  const P = known(pickup) ? pickup : (known(center) ? center : DEFAULT_CENTER);
  const hasDrop = !!dropoff;
  const unknownPt = { lat: 0, lng: 0 };
  const routePts = [P, ...stops.map((st) => (known(st) ? st : unknownPt))];
  if (hasDrop) routePts.push(known(dropoff) ? dropoff : unknownPt);
  const hasRoute = routePts.length > 1;
  const pts = hasRoute ? layoutRoute(routePts, H) : [{ x: W / 2, y: H / 2 + 14 }];
  const nStops = stops.length;
  const routeStr = pts.map((p) => `${p.x},${p.y}`).join(' ');

  // Nearby cars (radar around the pickup) only when there is no route to draw.
  const nearby = hasRoute ? [] : drivers.map((d) => {
    const c = ll(d);
    if (!known(c)) return null;
    const span = 0.04;
    return {
      id: d.id, color: d.avatar_color,
      x: clamp(W / 2 + ((c.lng - P.lng) / span) * W, 24, W - 24),
      y: clamp(H / 2 - ((c.lat - P.lat) / span) * H, 40, H - 24),
    };
  }).filter(Boolean);
  // the pickup pin (tip, head and its label) is the anchor the cars keep clear of
  const cars = spreadCars(nearby, [{ x: pts[0].x, y: pts[0].y }, { x: pts[0].x, y: pts[0].y - 20 }, { x: pts[0].x, y: pts[0].y - 38 }], H);

  // The trip car: approach to the pickup, then along the route.
  let carXY = null;
  let travelled = null;
  if (driver || status || milestone) {
    const { phase, t } = hasRoute ? carFraction({ status, milestone, progress }) : { phase: 'none', t: 0 };
    const start = pts[0];
    if (phase === 'approach') {
      const pre = { x: clamp(start.x - 78, 24, W - 24), y: clamp(start.y + 54, 54, H - 24) };
      carXY = { x: pre.x + (start.x - pre.x) * t, y: pre.y + (start.y - pre.y) * t };
    } else if (phase === 'route') {
      carXY = along(pts, t);
      if (t > 0.02) travelled = upTo(pts, t).map((p) => `${p.x},${p.y}`).join(' ');
    }
  }
  const meet = relay && hasRoute && hasDrop ? along(pts, 0.5) : null;
  const carColor = driver?.avatar_color || '#16E0A3';

  const aria = hasRoute
    ? `Illustrative route map from ${pickupLabel} to ${hasDrop ? dropoffLabel : 'your stops'}${nStops ? ` with ${nStops} stop${nStops > 1 ? 's' : ''}` : ''}${relay ? ' with a hand-off point' : ''}. Not live GPS.`
    : `Illustrative map around ${pickupLabel} showing ${cars.length} nearby car${cars.length === 1 ? '' : 's'}. Not live GPS.`;

  return (
    <div className="map">
      {badge && <div className="map-badge"><span className="dot" aria-hidden="true" />{badge}</div>}
      <svg className="map-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={aria}>
        <defs>
          <pattern id={`g${uid}`} width="32" height="32" patternUnits="userSpaceOnUse">
            <path d="M32 0H0V32" fill="none" stroke="var(--map-grid)" strokeWidth="1" />
          </pattern>
        </defs>
        <rect width={W} height={H} fill="var(--map-bg)" />
        <rect width={W} height={H} fill={`url(#g${uid})`} />
        <path d={`M-10 ${H * 0.35} L${W + 10} ${H * 0.28}`} stroke="var(--map-road)" strokeWidth="11" fill="none" />
        <path d={`M${W * 0.62} -10 L${W * 0.55} ${H + 10}`} stroke="var(--map-road)" strokeWidth="9" fill="none" />
        <path d={`M-10 ${H * 0.82} L${W + 10} ${H * 0.9}`} stroke="var(--map-road)" strokeWidth="7" fill="none" />
        {hasRoute && (
          <>
            <polyline points={routeStr} fill="none" stroke="var(--map-route)" strokeWidth="9" strokeOpacity="0.2" strokeLinecap="round" strokeLinejoin="round" />
            <polyline className="map-route-dash" points={routeStr} fill="none" stroke="var(--map-route)" strokeWidth="3.5" strokeDasharray="1 8" strokeLinecap="round" strokeLinejoin="round" />
            {travelled && <polyline points={travelled} fill="none" stroke="var(--map-route)" strokeWidth="4.5" strokeLinecap="round" strokeLinejoin="round" />}
          </>
        )}
        {pts.slice(1, hasDrop ? -1 : undefined).map((p, i) => (
          <g key={`s${i}`} transform={`translate(${p.x} ${p.y})`}>
            <circle r="9.5" fill="var(--bg-elev)" stroke="var(--map-route)" strokeWidth="2.5" />
            <text textAnchor="middle" y="3.6" fontSize="10" fontWeight="800" fill="var(--text)">{i + 1}</text>
          </g>
        ))}
        {meet && (
          <g transform={`translate(${meet.x} ${meet.y})`}>
            <rect x="-8" y="-8" width="16" height="16" rx="3" transform="rotate(45)" fill="var(--purple)" stroke="var(--bg)" strokeWidth="2.5" />
            <text className="map-label" textAnchor="middle" y="23">Hand-off</text>
          </g>
        )}
        {cars.map((c) => (
          <g key={c.id} transform={`translate(${c.x} ${c.y})`}><CarGlyph color={c.color || '#16E0A3'} selected={c.id === selectedDriverId} /></g>
        ))}
        <g transform={`translate(${pts[0].x} ${pts[0].y})`}>
          <circle r="17" fill="var(--accent)" fillOpacity="0.16" cy="-1" />
          <path d={PIN} fill="var(--accent)" stroke="var(--bg)" strokeWidth="2.5" />
          <circle cy="-20" r="4.5" fill="var(--bg)" />
          <text className="map-label" textAnchor="middle" y="-36">{pickupLabel}</text>
        </g>
        {carXY && (
          <g className="map-car" data-leg={leg} style={{ transform: `translate(${carXY.x}px, ${carXY.y}px)` }}><CarGlyph color={carColor} selected /></g>
        )}
        {/* drawn after the car so a finished trip shows the whole pin with the car parked under it */}
        {hasRoute && hasDrop && (
          <g transform={`translate(${pts[pts.length - 1].x} ${pts[pts.length - 1].y})`}>
            <path d={PIN} fill="var(--gold)" stroke="var(--bg)" strokeWidth="2.5" />
            <rect x="-4" y="-24" width="8" height="8" rx="1.5" fill="var(--bg)" />
            <text className="map-label" textAnchor="middle" y="-36">{dropoffLabel}</text>
          </g>
        )}
      </svg>
      {caption && <span className="map-caption">Illustrative route - not live GPS</span>}
    </div>
  );
}
