// RideshareB API client: one function per endpoint in docs/API.md.
// Rules: base /api, bearer token in Authorization and X-RB-Authorization, JSON in and out,
// errors become ApiError(detail) with .status and .field, a 401 clears the token and notifies the auth context.
const BASE = '/api';

export class ApiError extends Error {
  constructor(message, status = 0, field = '', retryAfter = 0) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.field = field;
    this.retryAfter = retryAfter;
  }
}

// ---- Token storage, namespaced by ?as=rider|driver (so two tabs can hold two sessions) ----
let memToken = null;
let memNs = null;

export function namespace() {
  try {
    const as = new URLSearchParams(window.location.search).get('as');
    return as === 'rider' || as === 'driver' ? as : '';
  } catch { return ''; }
}
const keyFor = (ns) => (ns ? `rb_token.${ns}` : 'rb_token');
export const tokenKey = () => keyFor(namespace());

export function getToken() {
  try {
    const v = localStorage.getItem(tokenKey());
    if (v) return v;
  } catch { /* fall back to memory */ }
  return memNs === namespace() ? memToken : null;
}
export function setToken(t) {
  memToken = t || null;
  memNs = namespace();
  try {
    if (t) localStorage.setItem(tokenKey(), t);
    else localStorage.removeItem(tokenKey());
  } catch { /* in-memory fallback is already set */ }
}
// After a Stripe redirect the namespaced token may be missing: look under rb_token, then rb_token.rider.
export function findReturnToken() {
  for (const k of [tokenKey(), 'rb_token', 'rb_token.rider']) {
    try { const v = localStorage.getItem(k); if (v) return v; } catch { /* ignore */ }
  }
  return null;
}

// A demo session still valid for a role is reused by "Demo as ..." instead of minting another throwaway account (the pool is shared).
const demoKey = (as) => `rb_demo_session.${as}`;
export const getDemoSession = (as) => {
  try {
    const v = JSON.parse(localStorage.getItem(demoKey(as)) || 'null');
    return v && typeof v.token === 'string' && Date.now() - v.at < 20 * 3600 * 1000 ? v : null;
  } catch { return null; }
};
export const setDemoSession = (as, token) => { try { localStorage.setItem(demoKey(as), JSON.stringify({ token, at: Date.now() })); } catch { /* ignore */ } };
export const clearDemoSession = (as) => { try { localStorage.removeItem(demoKey(as)); } catch { /* ignore */ } };
// Is this token still good? Never touches the stored session or the unauthorized handler.
export async function peekMe(token) {
  try {
    const res = await fetch(`${BASE}/auth/me`, { headers: { Accept: 'application/json', Authorization: `Bearer ${token}`, 'X-RB-Authorization': `Bearer ${token}` } });
    return res.ok ? await res.json() : null;
  } catch { return null; }
}

export const getDemoPair = () => { try { return localStorage.getItem('rb_demo_pair') || ''; } catch { return ''; } };
export const setDemoPair = (p) => { try { if (p) localStorage.setItem('rb_demo_pair', p); } catch { /* ignore */ } };

let unauthorizedHandler = null;
export const onUnauthorized = (fn) => { unauthorizedHandler = fn; return () => { if (unauthorizedHandler === fn) unauthorizedHandler = null; }; };

function authHeaders() {
  const token = getToken();
  return token ? { Authorization: `Bearer ${token}`, 'X-RB-Authorization': `Bearer ${token}` } : {};
}

async function parseError(res) {
  let body = null;
  try { body = await res.json(); } catch { /* not JSON */ }
  const detail = typeof body?.detail === 'string' && body.detail ? body.detail : (res.statusText || 'Request failed');
  return new ApiError(detail, res.status, body?.field || '', Number(res.headers.get('Retry-After')) || 0);
}

// opts: { method, body, query, public, keepSession }
async function request(path, opts = {}) {
  const { method = 'GET', body, query, keepSession = false } = opts;
  let url = `${BASE}${path}`;
  if (query) {
    const qs = new URLSearchParams();
    Object.entries(query).forEach(([k, v]) => { if (v !== undefined && v !== null && v !== '') qs.set(k, String(v)); });
    const s = qs.toString();
    if (s) url += `?${s}`;
  }
  const headers = { Accept: 'application/json', ...(opts.public ? {} : authHeaders()) };
  const init = { method, headers };
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
    init.body = JSON.stringify(body);
  }
  let res;
  try { res = await fetch(url, init); } catch { throw new ApiError('Cannot reach the server. Check your connection.', 0); }
  if (res.status === 401 && !keepSession) {
    setToken(null);
    if (unauthorizedHandler) unauthorizedHandler();
  }
  if (!res.ok) throw await parseError(res);
  if (res.status === 204) return null;
  return res.json();
}

const get = (path, query, extra) => request(path, { query, ...extra });
const post = (path, body = {}, extra) => request(path, { method: 'POST', body, ...extra });
const put = (path, body, extra) => request(path, { method: 'PUT', body, ...extra });
const del = (path, body, extra) => request(path, { method: 'DELETE', body, ...extra });

// ---- System and demo ----
export const health = () => get('/health', null, { public: true });
export const demoLogin = (as, pair) => post('/demo/login', pair ? { as, pair } : { as }, { public: true, keepSession: true });

// ---- Auth ----
export const signup = (data) => post('/auth/signup', data, { public: true, keepSession: true });
export const login = (data) => post('/auth/login', data, { public: true, keepSession: true });
export const logoutAll = () => post('/auth/logout-all');
export const changePassword = (current_password, new_password) => put('/auth/password', { current_password, new_password });
export const fetchMe = () => get('/auth/me');
export const updateMe = (data) => put('/auth/me', data);
export const deleteAccount = (password, cancel_active = false) => del('/auth/me', cancel_active ? { password, cancel_active: true } : { password });

// ---- Rides ----
export const quote = (data) => post('/rides/quote', data);
export const nearbyDrivers = (lat, lng, tier) => get('/rides/nearby', { lat, lng, tier });
export const createRide = (data) => post('/rides', data);
export const myRides = (params = {}) => get('/rides', params);
export const availableRides = (params = {}) => get('/rides/available', params);
export const drivingRides = (params = {}) => get('/rides/driving', params);
export const handoffOffers = () => get('/rides/handoffs');
export const getRide = (id) => get(`/rides/${id}`);
export const acceptRide = (id, vehicle_id) => post(`/rides/${id}/accept`, vehicle_id ? { vehicle_id } : {});
export const setRideStatus = (id, status) => post(`/rides/${id}/status`, { status });
export const cancelRide = (id, reason) => post(`/rides/${id}/cancel`, reason ? { reason } : {});
export const reportRide = (id, reason, note) => post(`/rides/${id}/report`, note ? { reason, note } : { reason });
export const extendRide = (id, hours) => post(`/rides/${id}/extend`, { hours });
export const addStop = (id, stop) => post(`/rides/${id}/stops`, stop);
export const nextStop = (id) => post(`/rides/${id}/stops/next`, {});
export const demoAdvance = (id) => post(`/rides/${id}/demo/advance`, {});

// ---- Delivery, custody and relay ----
export const verifyPickup = (id, pin) => post(`/rides/${id}/pickup`, { pin });
export const offerHandoff = (id, meet_address, note) => post(`/rides/${id}/handoff/offer`, note ? { meet_address, note } : { meet_address });
export const acceptHandoff = (id, pin) => post(`/rides/${id}/handoff/accept`, { pin });
export const cancelHandoff = (id) => post(`/rides/${id}/handoff/cancel`, {});
export const deliverRide = (id, data) => post(`/rides/${id}/deliver`, data);
export const reportException = (id, reason) => post(`/rides/${id}/exception`, { reason });
export const rotatePins = (id, which) => post(`/rides/${id}/pins/rotate`, which ? { which } : {});
export const custody = (id) => get(`/rides/${id}/custody`);

// Browsers cannot attach the token to <img src>, so the proof image is fetched with the header and shown as a blob: URL.
export async function fetchProof(id) {
  let res;
  try { res = await fetch(`${BASE}/rides/${id}/proof`, { headers: authHeaders() }); } catch { throw new ApiError('Cannot reach the server. Check your connection.', 0); }
  if (res.status === 401) { setToken(null); if (unauthorizedHandler) unauthorizedHandler(); }
  if (!res.ok) throw await parseError(res);
  return URL.createObjectURL(await res.blob());
}

// ---- Ratings, receipts, payments ----
export const rateRide = (id, stars, tip = 0, comment = '') => post(`/rides/${id}/rate`, { stars, tip, ...(comment ? { comment } : {}) });
export const receipt = (id) => get(`/rides/${id}/receipt`);
export const payRide = (id, method) => post(`/rides/${id}/pay`, method ? { method } : {});
export const payReceived = (id) => post(`/rides/${id}/pay/received`, {});
export const confirmPay = (id, body = {}, extra) => post(`/rides/${id}/pay/confirm`, body, extra);
export const paymentMethods = () => get('/payments/methods', null, { public: true });
export const paymentHistory = () => get('/payments/history');

// ---- Public tracking (no auth) ----
export const track = (token) => get(`/track/${encodeURIComponent(token)}`, null, { public: true });

// ---- Driver ----
export const setOnline = (is_online, lat, lng) => post('/drivers/online', {
  is_online, ...(lat != null && lng != null ? { lat, lng } : {}),
});
export const myVehicles = () => get('/drivers/vehicles');
export const addVehicle = (data) => post('/drivers/vehicles', data);
export const deleteVehicle = (id) => del(`/drivers/vehicles/${id}`);
export const earnings = () => get('/drivers/earnings');
export const fuelList = (limit) => get('/drivers/fuel', { limit });
export const fuelAdd = (data) => post('/drivers/fuel', data);
export const fuelDelete = (id) => del(`/drivers/fuel/${id}`);
export const fuelSummary = () => get('/drivers/fuel/summary');
