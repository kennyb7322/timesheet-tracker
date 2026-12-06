// Captures beforeinstallprompt as early as possible (it can fire before any component mounts).
import { useSyncExternalStore } from 'react';

let deferred = null;
let installed = false;
let version = 0;
const listeners = new Set();
const notify = () => { version += 1; listeners.forEach((l) => l()); };

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => { e.preventDefault(); deferred = e; notify(); });
  window.addEventListener('appinstalled', () => { deferred = null; installed = true; notify(); });
}

const isStandalone = () => {
  try { return window.matchMedia('(display-mode: standalone)').matches || window.navigator.standalone === true; } catch { return false; }
};
const isIos = () => {
  const ua = window.navigator.userAgent || '';
  return /iphone|ipad|ipod/i.test(ua) || (window.navigator.platform === 'MacIntel' && window.navigator.maxTouchPoints > 1);
};

export function useInstall() {
  useSyncExternalStore((cb) => { listeners.add(cb); return () => listeners.delete(cb); }, () => version);
  const standalone = installed || isStandalone();
  return {
    standalone,
    canPrompt: !!deferred && !standalone,
    showIosHelp: !standalone && !deferred && isIos(),
    async prompt() {
      if (!deferred) return 'unavailable';
      const ev = deferred;
      deferred = null;
      notify();
      await ev.prompt();
      const choice = await ev.userChoice.catch(() => ({ outcome: 'dismissed' }));
      return choice.outcome;
    },
  };
}
