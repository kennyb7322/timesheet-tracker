const clamp = (v, a, b) => Math.max(a, Math.min(b, v));

// Where the car is for a given trip state. `progress` (0..1) is the share of the route driven while in transit.
export function carFraction({ status, milestone, progress }) {
  const s = status || ({ authorized: 'accepted', in_transit: 'in_progress', delivered: 'completed' }[milestone] || '');
  if (s === 'in_progress') return { phase: 'route', t: Number.isFinite(progress) ? clamp(progress, 0.04, 0.96) : 0.5 };
  if (s === 'completed') return { phase: 'route', t: 1 };
  if (s === 'accepted') return { phase: 'approach', t: 0.3 };
  if (s === 'arriving') return { phase: 'approach', t: 0.78 };
  return { phase: 'none', t: 0 };
}
