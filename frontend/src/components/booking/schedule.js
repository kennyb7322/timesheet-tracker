// Scheduling helpers: the form keeps a local "YYYY-MM-DDTHH:mm" string; the API wants an ISO instant (>= now+15 min, <= now+30 days).
const pad = (n) => String(n).padStart(2, '0');
export const toLocalInput = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;

export const MIN_LEAD_MIN = 15;
export const MAX_DAYS = 30;

export function scheduleBounds(now = new Date()) {
  const min = new Date(now.getTime() + (MIN_LEAD_MIN + 1) * 60000);
  const max = new Date(now.getTime() + MAX_DAYS * 86400000 - 60000);
  return { min: toLocalInput(min), max: toLocalInput(max) };
}

// A sensible default for "Later": one hour ahead, rounded up to the next quarter hour.
export function defaultSchedule(now = new Date()) {
  const d = new Date(now.getTime() + 60 * 60000);
  d.setMinutes(Math.ceil(d.getMinutes() / 15) * 15, 0, 0);
  return toLocalInput(d);
}

export function validateSchedule(local, now = new Date()) {
  if (!local) return 'Pick a date and time for pickup.';
  const t = new Date(local);
  if (Number.isNaN(t.getTime())) return 'Pick a valid date and time.';
  if (t.getTime() < now.getTime() + MIN_LEAD_MIN * 60000) return `Pickup must be at least ${MIN_LEAD_MIN} minutes from now.`;
  if (t.getTime() > now.getTime() + MAX_DAYS * 86400000) return `Pickup must be within ${MAX_DAYS} days.`;
  return '';
}

export const scheduleToIso = (local) => new Date(local).toISOString().replace(/\.\d{3}Z$/, 'Z');
