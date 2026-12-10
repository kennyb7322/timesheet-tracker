// Small formatting helpers shared by every screen.
export const formatMoney = (n) => {
  const v = Number.isFinite(Number(n)) ? Number(n) : 0;
  return `${Math.round(v * 100) < 0 ? '-' : ''}$${Math.abs(v).toFixed(2)}`;
};

const toDate = (iso) => (iso instanceof Date ? iso : new Date(iso));

export const formatTime = (iso) => {
  if (!iso) return '';
  return toDate(iso).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
};

export const formatDate = (iso) => {
  if (!iso) return '';
  return toDate(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
};

export const formatDateTime = (iso) => {
  if (!iso) return '';
  const d = toDate(iso);
  return `${d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' })}, ${formatTime(d)}`;
};

// 3725 -> "1:02:05", 125 -> "2:05"
export const formatClock = (sec) => {
  const s = Math.max(0, Math.floor(sec));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  const r = s % 60;
  const mm = String(m).padStart(h ? 2 : 1, '0');
  return `${h ? `${h}:` : ''}${mm}:${String(r).padStart(2, '0')}`;
};

export const formatHours = (h) => `${Number(h)} hour${Number(h) === 1 ? '' : 's'}`;

export const KIND_LABELS = { ride: 'Ride', delivery: 'Delivery', freight: 'Freight' };
export const TIER_LABELS = { standard: 'Standard', xl: 'XL', lux: 'Lux', cargo: 'Cargo van' };
export const STATUS_LABELS = {
  requested: 'Requested', accepted: 'Driver assigned', arriving: 'Driver arriving',
  in_progress: 'In progress', completed: 'Completed', cancelled: 'Cancelled',
};
export const kindLabel = (k) => KIND_LABELS[k] || 'Ride';
export const tierLabel = (t) => TIER_LABELS[t] || t;
export const statusLabel = (s) => STATUS_LABELS[s] || s;

export const vehicleLabel = (v) => (v ? [v.color, v.make, v.model].filter(Boolean).join(' ') : '');
export const initial = (name) => (name || '?').trim().charAt(0).toUpperCase();

export const DEMO_COPY = 'Demo - no money moves. Please do not enter real personal data.';
