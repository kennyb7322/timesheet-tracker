// Driver presence lives outside React so the 60-second heartbeat keeps running while the driver looks at Earnings, Fuel or Account
// (a driver without a heartbeat for 5 minutes stops being live, API 1.7). The store ends itself on sign-out or a 401.
import { useSyncExternalStore } from 'react';
import * as api from '../api/client';
import { DEFAULT_CENTER } from '../places';

const fresh = (userId = 0, online = false) => ({
  userId, online, busy: false, wentOffline: false, geoMsg: '',
  pos: { lat: DEFAULT_CENTER.lat, lng: DEFAULT_CENTER.lng, source: 'demo' },
});
let state = fresh();
const subs = new Set();
let timer = null;
let listening = false;
const emit = () => subs.forEach((f) => f());
const set = (patch) => { state = { ...state, ...patch }; emit(); };
const subscribe = (f) => { subs.add(f); return () => subs.delete(f); };
export const usePresenceState = () => useSyncExternalStore(subscribe, () => state);

function stopTimer() { if (timer) { clearInterval(timer); timer = null; } }

async function beat() {
  if (document.hidden || !state.online) return;
  if (!api.getToken()) { stopTimer(); state = fresh(); emit(); return; }
  try { await api.setOnline(true, state.pos.lat, state.pos.lng); }
  catch (e) {
    if (e.status === 401) { stopTimer(); state = fresh(); emit(); }
    else if (e.status === 409 || e.status === 403) { stopTimer(); set({ online: false, wentOffline: true }); }
  }
}

// Back on screen after a while: make sure the server still has us online, then beat at once.
async function onVisible() {
  if (document.hidden || !state.online) return;
  try {
    const me = await api.fetchMe();
    if (!me.is_online) { stopTimer(); set({ online: false, wentOffline: true }); return; }
  } catch { /* the next beat will say */ }
  beat();
}

function startTimer() {
  stopTimer();
  beat();
  timer = setInterval(beat, 60000);
  if (!listening) { document.addEventListener('visibilitychange', onVisible); listening = true; }
}

// Called by the Drive tab on mount. Keeps the state across tab changes; resets for a different account.
export function initPresence(user) {
  if (state.userId === user.id) return;
  stopTimer();
  state = fresh(user.id, !!user.is_online);
  emit();
  if (state.online) startTimer();
}

export async function togglePresence() {
  const next = !state.online;
  set({ busy: true, wentOffline: false });
  try {
    await api.setOnline(next, state.pos.lat, state.pos.lng);
    set({ online: next, busy: false });
    if (next) startTimer(); else stopTimer();
    return next;
  } catch (e) { set({ busy: false }); throw e; }
}

export function locateOnce() {
  set({ geoMsg: '' });
  if (!navigator.geolocation) { set({ geoMsg: 'Location is not available on this device. Using the demo area.' }); return; }
  navigator.geolocation.getCurrentPosition(
    (p) => {
      const pos = { lat: +p.coords.latitude.toFixed(5), lng: +p.coords.longitude.toFixed(5), source: 'device' };
      set({ pos });
      if (state.online) api.setOnline(true, pos.lat, pos.lng).catch(() => {});
    },
    () => set({ geoMsg: 'Location permission was not granted. Using the demo area.' }),
    { enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 },
  );
}
