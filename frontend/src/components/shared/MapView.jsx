import { useId } from 'react';
import { DEFAULT_CENTER } from '../../places';

// Stylised, illustrative map (inline SVG, no tiles, no GPS). Shows a pickup pin, optional stops and drop-off joined by a route line,
// nearby cars around the pickup, and a driver marker placed along the route from the ride status. The caption says so.
const W = 320;
const known = (p) => !!p && Number.isFinite(p.lat) && Number.isFinite(p.lng) && !(p.lat === 0 && p.lng === 0);
const ll = (d) => ({ lat: d.lat ?? d.current_lat, lng: d.lng ?? d.current_lng });
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

function layoutRoute(pts, H) {
  const n = pts.length;
  if (pts.every(known)) {
    const cos = Math.cos((pts[0].lat * Math.PI) / 180);
    const xs = pts.map((p) => p.lng * cos);
    const ys = pts.map((p) => -p.lat);
    const minX = Math.min(...xs); const minY = Math.min(...ys);
    const spanX = Math.max(Math.max(...xs) - minX, 1e-4);
    const spanY = Math.max(Math.max(...ys) - minY, 1e-4);
    const pad = 38;
    const scale = Math.min((W - 2 * pad) / spanX, (H - 2 * pad) / spanY);
    const offX = (W - spanX * scale) / 2; const offY = (H - spanY * scale) / 2;
    return xs.map((x, i) => ({ x: offX + (x - minX) * scale, y: offY + (ys[i] - minY) * scale }));
  }
  // Addresses without coordinates: an illustrative zig-zag from bottom-left to top-right.
  return pts.map((_, i) => {
    const t = n === 1 ? 0 : i / (n - 1);
    const wobble = i === 0 || i === n - 1 ? 0 : (i % 2 ? -1 : 1) * 22;
    return { x: 44 + t * (W - 88), y: H * (0.72 - t * 0.44) + wobble };
  });
}

function along(points, t) {
  if (points.length === 1) return points[0];
  const segs = points.slice(1).map((p, i) => Math.hypot(p.x - points[i].x, p.y - points[i].y));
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

const CarGlyph = ({ color = '#16E0A3', selected = false }) => (
  <g>
    <circle r="15" fill={color} stroke={selected ? 'var(--text)' : '#04130E'} strokeWidth={selected ? 3 : 1.5} />
    <g transform="translate(-9,-9) scale(0.75)" fill="none" stroke="#04130E" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M5 17h14l-1.5-5.5a2 2 0 0 0-1.9-1.5H8.4a2 2 0 0 0-1.9 1.5L5 17Z" /><path d="M3 17h18" />
      <circle cx="7.5" cy="17.5" r="1.5" /><circle cx="16.5" cy="17.5" r="1.5" />
    </g>
  </g>
);

export default function MapView({
  pickup, dropoff, stops = [], drivers = [], driver = null, status, progress = 0, center,
  pickupLabel = 'Pickup', dropoffLabel = 'Drop-off', tall = false, badge, selectedDriverId, caption = true,
}) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const H = tall ? 250 : 190;
  const P = known(pickup) ? pickup : (known(center) ? center : DEFAULT_CENTER);
  const hasDrop = !!dropoff;
  const unknownPt = { lat: 0, lng: 0 };
  const routePts = [P, ...stops.map((st) => (known(st) ? st : unknownPt))];
  if (hasDrop) routePts.push(known(dropoff) ? dropoff : unknownPt);
  const hasRoute = routePts.length > 1;
  const pts = hasRoute ? layoutRoute(routePts, H) : [{ x: W / 2, y: H / 2 }];
  const nStops = stops.length;

  // Nearby cars (radar around the pickup) only when there is no route to draw.
  const cars = hasRoute ? [] : drivers.map((d) => {
    const c = ll(d);
    if (!known(c)) return null;
    const span = 0.04;
    return {
      id: d.id, color: d.avatar_color,
      x: clamp(W / 2 + ((c.lng - P.lng) / span) * W, 24, W - 24),
      y: clamp(H / 2 - ((c.lat - P.lat) / span) * H, 24, H - 24),
    };
  }).filter(Boolean);

  // Driver marker on a tracked ride.
  let driverXY = null;
  if (driver) {
    const start = pts[0];
    if (status === 'accepted' || status === 'arriving') {
      const pre = { x: clamp(start.x - 74, 22, W - 22), y: clamp(start.y + 52, 22, H - 22) };
      const f = status === 'arriving' ? 0.78 : 0.3;
      driverXY = { x: pre.x + (start.x - pre.x) * f, y: pre.y + (start.y - pre.y) * f };
    } else if (status === 'in_progress') driverXY = along(pts, progress);
    else if (status === 'completed') driverXY = pts[pts.length - 1];
    else if (status === 'requested') driverXY = null;
  }

  const aria = hasRoute
    ? `Illustrative route map from ${pickupLabel} to ${hasDrop ? dropoffLabel : 'your stops'}${nStops ? ` with ${nStops} stop${nStops > 1 ? 's' : ''}` : ''}. Not live GPS.`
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
            <polyline points={pts.map((p) => `${p.x},${p.y}`).join(' ')} fill="none" stroke="var(--map-route)" strokeWidth="9" strokeOpacity="0.22" strokeLinecap="round" strokeLinejoin="round" />
            <polyline points={pts.map((p) => `${p.x},${p.y}`).join(' ')} fill="none" stroke="var(--map-route)" strokeWidth="3.5" strokeDasharray="1 8" strokeLinecap="round" strokeLinejoin="round" />
          </>
        )}
        {pts.slice(1, hasDrop ? -1 : undefined).map((p, i) => (
          <g key={`s${i}`} transform={`translate(${p.x} ${p.y})`}>
            <circle r="9" fill="var(--bg-elev)" stroke="var(--map-route)" strokeWidth="2.5" />
            <text textAnchor="middle" y="3.6" fontSize="10" fontWeight="800" fill="var(--text)">{i + 1}</text>
          </g>
        ))}
        {hasRoute && hasDrop && (
          <g transform={`translate(${pts[pts.length - 1].x} ${pts[pts.length - 1].y})`}>
            <rect x="-9" y="-9" width="18" height="18" rx="4" fill="var(--gold)" stroke="var(--bg)" strokeWidth="2.5" />
            <text className="map-label" textAnchor="middle" y="-15">{dropoffLabel}</text>
          </g>
        )}
        <g transform={`translate(${pts[0].x} ${pts[0].y})`}>
          <circle r="16" fill="var(--accent)" fillOpacity="0.2" />
          <circle r="8" fill="var(--accent)" stroke="var(--bg)" strokeWidth="3" />
          <text className="map-label" textAnchor="middle" y="-20">{pickupLabel}</text>
        </g>
        {cars.map((c) => (
          <g key={c.id} transform={`translate(${c.x} ${c.y})`}><CarGlyph color={c.color || '#16E0A3'} selected={c.id === selectedDriverId} /></g>
        ))}
        {driverXY && (
          <g transform={`translate(${driverXY.x} ${driverXY.y})`}><CarGlyph color={driver.avatar_color || '#16E0A3'} selected /></g>
        )}
      </svg>
      {caption && <span className="map-caption">Illustrative route - not live GPS</span>}
    </div>
  );
}
