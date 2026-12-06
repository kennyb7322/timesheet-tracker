// Theme: dark by default, light on request. Stored in localStorage (try/catch), applied as data-theme on <html>.
import { useSyncExternalStore } from 'react';

const KEY = 'rb_theme';
export const THEME_COLORS = { dark: '#0A0E14', light: '#F1F5FA' };
const listeners = new Set();

export function getTheme() {
  try {
    const v = localStorage.getItem(KEY);
    if (v === 'light' || v === 'dark') return v;
  } catch { /* storage unavailable */ }
  return 'dark';
}

let current = getTheme();

export function applyTheme(t) {
  document.documentElement.setAttribute('data-theme', t);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', THEME_COLORS[t]);
}

export function setTheme(t) {
  current = t;
  try { localStorage.setItem(KEY, t); } catch { /* ignore */ }
  applyTheme(t);
  listeners.forEach((l) => l());
}

export function useTheme() {
  const theme = useSyncExternalStore(
    (cb) => { listeners.add(cb); return () => listeners.delete(cb); },
    () => current,
  );
  return [theme, (t) => setTheme(t || (current === 'dark' ? 'light' : 'dark'))];
}
