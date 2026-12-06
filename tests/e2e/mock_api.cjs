// Throwaway mock of the RideshareB API (docs/API.md) for frontend smoke tests. Serves frontend/dist and /api on one port.
// Usage: node tests/e2e/mock_api.cjs [port]    env: MOCK_DEMO=0 turns demo mode off, MOCK_DISPATCH=ms sets the auto-dispatch delay.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const PORT = Number(process.argv[2] || process.env.PORT || 8111);
const DIST = path.join(__dirname, '..', '..', 'frontend', 'dist');
const DEMO = process.env.MOCK_DEMO !== '0';
const DISPATCH = Number(process.env.MOCK_DISPATCH || 5000);

const users = new Map();
const rides = new Map();
const payments = [];
let uid = 100;
let rid = 40;
let pid = 1;
const iso = (t = Date.now()) => new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');
const r2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const COLORS = ['#5B8DEF', '#22C55E', '#F59E0B', '#EC4899', '#8B5CF6'];

const TIERS = {
  standard: { base: 2.5, mile: 1.4, min: 0.3, mult: 1 }, xl: { base: 4, mile: 2.1, min: 0.45, mult: 1.35 },
  lux: { base: 7, mile: 3.4, min: 0.7, mult: 1.8 }, cargo: { base: 5, mile: 2, min: 0.4, mult: 1.5 },
};
const DRIVERS = [
  { id: 1, name: 'Marcus L.', rating: 4.9, rating_count: 20, avatar_color: COLORS[0], hourly_rate: 42, dlat: 0.0041, dlng: -0.0021, tier: 'standard', make: 'Toyota', model: 'Camry', color: 'Silver', plate: 'DEMO-101', seats: 4 },
  { id: 2, name: 'Priya N.', rating: 4.95, rating_count: 20, avatar_color: COLORS[1], hourly_rate: 48, dlat: -0.0029, dlng: -0.0046, tier: 'xl', make: 'Honda', model: 'CR-V', color: 'Black', plate: 'DEMO-102', seats: 6 },
  { id: 3, name: 'Diego R.', rating: 4.8, rating_count: 20, avatar_color: COLORS[2], hourly_rate: 65, dlat: 0.0061, dlng: 0.0084, tier: 'lux', make: 'Tesla', model: 'Model S', color: 'White', plate: 'DEMO-103', seats: 4 },
  { id: 4, name: 'Tom B.', rating: 4.7, rating_count: 20, avatar_color: COLORS[3], hourly_rate: 50, dlat: 0.0006, dlng: -0.0086, tier: 'cargo', make: 'Ford', model: 'Transit', color: 'White', plate: 'DEMO-104', seats: 2 },
];
const vehicle = (d) => ({ id: d.id, driver_id: d.id, make: d.make, model: d.model, year: 2022, color: d.color, plate: d.plate, seats: d.seats, tier: d.tier, is_default: true });
const driverMini = (d) => ({ id: d.id, name: d.name.replace(/ (\w)\.$/, ' $1'), rating: d.rating, rating_count: d.rating_count, avatar_color: d.avatar_color, current_lat: 37.78, current_lng: -122.41, hourly_rate: d.hourly_rate, vehicle: vehicle(d), is_demo: true });

function haversine(a, b, c, d) {
  const R = 3958.8; const rad = (x) => (x * Math.PI) / 180;
  const dLat = rad(c - a); const dLng = rad(d - b);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a)) * Math.cos(rad(c)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

class HttpError extends Error { constructor(status, detail, field) { super(detail); this.status = status; this.field = field; } }
const bad = (detail, field) => new HttpError(422, detail, field);

function quote(b) {
  const kind = b.kind || 'ride'; const mode = b.mode || 'dropoff'; const tier = b.tier || (kind === 'freight' ? 'cargo' : 'standard');
  if (!['ride', 'delivery', 'freight'].includes(kind)) throw new HttpError(400, 'Unknown kind', 'kind');
  if (!['dropoff', 'hourly'].includes(mode)) throw new HttpError(400, 'Unknown mode', 'mode');
  if (!TIERS[tier]) throw new HttpError(400, 'Unknown tier', 'tier');
  if (kind === 'ride' && tier === 'cargo') throw bad('Rides cannot use the cargo tier', 'tier');
  const stops = b.stops ?? 0;
  if (!Number.isInteger(stops) || stops < 0 || stops > 8) throw bad('Stops must be 0 to 8', 'stops');
  const t = TIERS[tier]; const lines = [];
  let total; let out;
  if (mode === 'hourly') {
    const h = Number(b.duration_hours);
    if (!(h >= 1 && h <= 24) || (h * 2) % 1 !== 0) throw bad('Hours must be 1 to 24 in steps of 0.5', 'duration_hours');
    let base = 45;
    if (b.preferred_driver_id) { const d = DRIVERS.find((x) => x.id === b.preferred_driver_id); if (!d) throw bad('Driver unavailable'); base = d.hourly_rate; }
    const rate = r2(base * t.mult); const time = r2(rate * h); const stopC = r2(stops * 1.5); total = r2(time + stopC + 2.5);
    lines.push({ key: 'hourly', label: `Hire ${h} h at $${rate.toFixed(2)}/h`, amount: time });
    if (stopC) lines.push({ key: 'stops', label: `Stops (${stops})`, amount: stopC });
    lines.push({ key: 'booking_fee', label: 'Booking fee', amount: 2.5 });
    out = { kind, mode, tier, hourly_rate: rate, hours: h, time_charge: time, stop_charge: stopC, booking_fee: 2.5, total, lines };
  } else {
    let dist; let source = 'estimate';
    if (b.pickup_lat != null && b.dropoff_lat) { dist = r2(Math.round(haversine(b.pickup_lat, b.pickup_lng, b.dropoff_lat, b.dropoff_lng) * 1.25 * 10) / 10); source = 'coordinates'; if (dist > 500) throw bad('Trip is too long', 'dropoff_address'); }
    else { dist = Number(b.distance_miles); if (!(dist >= 0.5 && dist <= 500)) throw bad('Distance must be 0.5 to 500 miles', 'distance_miles'); dist = Math.round(dist * 10) / 10; }
    const minutes = Math.max((dist / 22) * 60, 3); const dc = r2(dist * t.mile); const tc = r2(minutes * t.min);
    const sub = t.base + dc + tc; const floor = Math.max(sub + 2.5, 7); const adj = r2(floor - (sub + 2.5)); const stopC = r2(stops * 1.5);
    total = r2(floor + stopC);
    lines.push({ key: 'base', label: 'Base fare', amount: t.base }, { key: 'distance', label: `Distance (${dist} mi)`, amount: dc }, { key: 'time', label: `Time (${Math.round(minutes)} min)`, amount: tc });
    if (adj) lines.push({ key: 'min_fare_adjustment', label: 'Minimum fare adjustment', amount: adj });
    if (stopC) lines.push({ key: 'stops', label: `Stops (${stops})`, amount: stopC });
    lines.push({ key: 'booking_fee', label: 'Booking fee', amount: 2.5 });
    out = { kind, mode, tier, base: t.base, distance_miles: dist, distance_source: source, distance_charge: dc, est_minutes: Math.round(minutes), time_charge: tc, stop_charge: stopC, booking_fee: 2.5, min_fare_adjustment: adj, total, lines };
  }
  return out;
}

const MILESTONES = [['planned', 'Planned'], ['authorized', 'Authorized'], ['in_transit', 'In transit'], ['delivered', 'Delivered']];
function tick(r) {
  const now = Date.now();
  if (r.status === 'cancelled' || r.status === 'completed') return;
  if (r.status === 'requested' && !r.scheduled_at_ms && r.dispatch_at && now >= r.dispatch_at) {
    r.status = 'accepted'; r.accepted_ms = r.dispatch_at; r.go = r.dispatch_at;
    r.driver_id = 1; r.driver = DRIVERS[Math.min(DRIVERS.findIndex((d) => d.tier === r.tier), 3)] || DRIVERS[0];
    if (r.tier === 'standard') r.driver = DRIVERS[0];
    r.events.push({ type: 'accepted', ts: r.accepted_ms, note: '(demo driver)' });
  }
  if (r.go && ['accepted', 'arriving', 'in_progress'].includes(r.status)) {
    const e = (now - r.go) / 1000;
    if (r.status === 'accepted' && e >= 4) { r.status = 'arriving'; r.events.push({ type: 'arriving', ts: r.go + 4000 }); }
    if (r.status === 'arriving' && e >= 8) { r.status = 'in_progress'; r.started_ms = r.go + 8000; r.events.push({ type: 'started', ts: r.started_ms }); }
    if (r.status === 'in_progress' && e >= (r.mode === 'hourly' ? 60 : 18)) {
      r.status = 'completed'; r.completed_ms = r.go + (r.mode === 'hourly' ? 60000 : 18000);
      r.final_fare = r.mode === 'hourly' ? r2(r.rate * 1 + r.stopC + 2.5) : r.fare_estimate;
      if (r.payment_method === 'cash') { r.payment_status = 'paid'; r.payment_reference = 'cash'; payments.push({ id: pid++, ride_id: r.id, user: r.rider_id, amount: r.final_fare, method: 'cash', status: 'paid', reference: 'cash', created_at: iso() }); }
      r.events.push({ type: 'completed', ts: r.completed_ms });
    }
  }
}

function view(r) {
  tick(r);
  const idx = { requested: 0, accepted: 1, arriving: 1, in_progress: 2, completed: 3, cancelled: -1 }[r.status];
  const reached = { planned: r.created_ms, authorized: r.accepted_ms, in_transit: r.started_ms, delivered: r.completed_ms };
  const milestones = MILESTONES.map(([key, label], i) => ({ key, label: key === 'delivered' && r.kind === 'ride' ? 'Arrived' : label, done: r.status === 'cancelled' ? !!reached[key] : i <= idx, at: reached[key] ? iso(reached[key]) : null }));
  const d = r.driver ? driverMini(r.driver) : null;
  return {
    id: r.id, kind: r.kind, mode: r.mode, tier: r.tier, status: r.status, milestone: r.status === 'cancelled' ? 'cancelled' : ['planned', 'authorized', 'authorized', 'in_transit', 'delivered'][['requested', 'accepted', 'arriving', 'in_progress', 'completed'].indexOf(r.status)], milestones,
    rider_id: r.rider_id, driver_id: r.driver_id || null, custodian_id: r.driver_id || null, preferred_driver_id: r.preferred || null, reserved_until: r.preferred && r.status === 'requested' ? iso(r.created_ms + 120000) : null, reserved_for_me: false,
    pickup_address: r.pickup_address, pickup_lat: r.pickup_lat, pickup_lng: r.pickup_lng, dropoff_address: r.dropoff_address, dropoff_lat: r.dropoff_lat, dropoff_lng: r.dropoff_lng,
    pickup_distance_mi: null, pickup_eta_min: null, stops: r.stops, stops_count: r.stops.length, stops_done: r.stops_done, preferences: r.preferences,
    scheduled_time: r.scheduled_time, scheduled_at: r.scheduled_at_ms ? iso(r.scheduled_at_ms) : null, expires_at: r.status === 'requested' ? iso((r.scheduled_at_ms || r.created_ms) + 1800000) : null, upcoming: !!r.scheduled_at_ms && r.status === 'accepted',
    duration_hours: r.duration_hours, distance_miles: r.distance_miles, distance_source: r.distance_source, est_minutes: r.est_minutes, passengers: r.passengers, notes: r.notes,
    item_desc: '', item_size: '', recipient_name: '', recipient_phone: '', handoff_instructions: '', leave_with: '', relay: false, consent: r.consent, share_phone: r.share_phone,
    share_contact_name: r.share_contact_name, share_contact_phone: '', fare_estimate: r.fare_estimate, final_fare: r.final_fare || 0, tip: r.tip || 0, payment_method: r.payment_method, payment_status: r.payment_status, payment_reference: r.payment_reference || '', end_requested_at: r.end_requested_at ? iso(r.end_requested_at) : null,
    created_at: iso(r.created_ms), accepted_at: r.accepted_ms ? iso(r.accepted_ms) : null, started_at: r.started_ms ? iso(r.started_ms) : null, completed_at: r.completed_ms ? iso(r.completed_ms) : null,
    legs: [], custody_events: [{ id: 1, ts: iso(r.created_ms), type: 'created', actor_id: r.rider_id, actor_name: 'You', actor_role: 'rider', note: '', verified: false }, ...r.events.map((e, i) => ({ id: i + 2, ts: iso(e.ts), type: e.type, actor_id: null, actor_name: 'System', actor_role: 'system', note: e.note || '', verified: false }))],
    flag: r.flag || null, handoff_open: false, handoff: null, has_proof: false, driver: d, my_rating: r.my_rating || null, pins: null, share_token: r.share_token,
  };
}

function userView(u) { const { password, ...rest } = u; return rest; } // eslint-disable-line no-unused-vars
function newUser(extra) {
  const id = uid++;
  const u = { id, name: 'Demo Rider', email: `u${id}@example.test`, phone: '', role: 'rider', default_payment_method: 'cash', rating: 5, rating_count: 0, avatar_color: COLORS[id % 5], is_online: false, hourly_rate: 45, is_demo: false, password: 'password123', ...extra };
  users.set(id, u);
  return u;
}
const token = (u) => Buffer.from(JSON.stringify({ uid: u.id, exp: Math.floor(Date.now() / 1000) + 86400 })).toString('base64url') + '.mock';

function methods() {
  const base = [['stripe', 'Credit / Debit Card'], ['cashapp', 'Cash App'], ['venmo', 'Venmo'], ['paypal', 'PayPal'], ['zelle', 'Zelle'], ['cash', 'Cash']];
  return base.map(([method, label]) => ({ method, label, enabled: method === 'cash', live: method === 'cash', selectable: method === 'cash' || DEMO, note: method !== 'cash' && DEMO ? 'Demo - simulated' : '', handle_hidden: true }));
}

function route(method, url, body, user) {
  const p = url.pathname.replace(/^\/api/, '').replace(/\/$/, '') || '/';
  const need = () => { if (!user) throw new HttpError(401, 'Not authenticated'); return user; };
  if (p === '/health') return { ok: true, status: 'ok', service: 'rideshareb', version: '1.1.0', db: true, demo: DEMO };
  if (p === '/demo/login' && method === 'POST') {
    if (!DEMO) throw new HttpError(404, 'Not found');
    const u = newUser({ name: body.as === 'driver' ? 'Demo Driver' : 'Demo Rider', role: 'both', is_demo: true, email: `demo-${uid}@demo.invalid` });
    return { token: token(u), user: userView(u), expires_in: 86400, pair: body.pair || 'a1b2c3d4e5f60718' };
  }
  if (p === '/auth/signup' && method === 'POST') {
    if ([...users.values()].some((u) => u.email === String(body.email).toLowerCase())) throw new HttpError(409, 'An account with that email already exists');
    if (!body.name || String(body.password || '').length < 8) throw bad('Name and a password of at least 8 characters are required');
    const u = newUser({ name: body.name, email: String(body.email).toLowerCase(), phone: body.phone || '', role: body.role || 'rider', password: body.password });
    return { token: token(u), user: userView(u), expires_in: 604800, status: 201 };
  }
  if (p === '/auth/login' && method === 'POST') {
    const u = [...users.values()].find((x) => x.email === String(body.email).toLowerCase() && x.password === body.password && !x.is_demo);
    if (!u) throw new HttpError(401, 'Incorrect email or password');
    return { token: token(u), user: userView(u), expires_in: 604800 };
  }
  if (p === '/auth/me') {
    need();
    if (method === 'GET') return userView(user);
    if (method === 'PUT') {
      if (user.is_demo && ['name', 'phone', 'role'].some((k) => k in body)) throw new HttpError(403, 'Demo accounts cannot change that');
      if ('hourly_rate' in body && !(body.hourly_rate >= 30 && body.hourly_rate <= 100)) throw bad('Hourly rate must be 30 to 100', 'hourly_rate');
      Object.assign(user, body); return userView(user);
    }
    if (method === 'DELETE') {
      if (user.is_demo) throw new HttpError(403, 'Demo accounts cannot be deleted');
      if (body.password !== user.password) throw new HttpError(403, 'Incorrect password');
      const open = [...rides.values()].some((r) => r.rider_id === user.id && ['requested', 'accepted', 'arriving', 'in_progress'].includes(r.status));
      if (open && !body.cancel_active) throw new HttpError(409, 'Finish or cancel your active rides first');
      rides.forEach((r) => { if (r.rider_id === user.id && !['completed', 'cancelled'].includes(r.status)) r.status = 'cancelled'; });
      users.delete(user.id); return { ok: true };
    }
  }
  if (p === '/auth/logout-all') { need(); return { ok: true }; }
  if (p === '/auth/password') { need(); if (body.current_password !== user.password) throw new HttpError(403, 'Incorrect password'); user.password = body.new_password; return { token: token(user), user: userView(user), expires_in: 604800 }; }
  if (p === '/payments/methods') return methods();
  if (p === '/payments/history') { need(); return payments.filter((x) => x.user === user.id).map(({ user: _u, ...x }) => x).reverse(); }
  if (p === '/rides/quote' && method === 'POST') { if (body.preferred_driver_id) need(); return quote(body); }
  if (p === '/rides/nearby') {
    need();
    const lat = Number(url.searchParams.get('lat')); const lng = Number(url.searchParams.get('lng'));
    return DRIVERS.filter((d) => d.tier !== 'cargo' || url.searchParams.get('tier') === 'cargo').map((d) => ({ id: d.id, name: d.name, rating: d.rating, rating_count: d.rating_count, avatar_color: d.avatar_color, lat: lat + d.dlat, lng: lng + d.dlng, hourly_rate: d.hourly_rate, eta_min: 3 + d.id, distance_mi: 0.4 + d.id / 5, vehicle: { ...vehicle(d), plate: '' }, is_demo: true }));
  }
  if (p === '/drivers/online') { need(); user.is_online = !!body.is_online; return { is_online: user.is_online, lat: body.lat ?? null, lng: body.lng ?? null, heartbeat_seconds: 60 }; }
  if (p === '/drivers/vehicles') { need(); return []; }
  if (p === '/drivers/earnings') { need(); return { completed_trips: 0, paid_trips: 0, gross: 0, service_fee: 0, take_home: 0, tips: 0, unpaid_gross: 0, unsettled_tips: 0, fuel_spend: 0, net_after_fuel: 0, jobs_by_kind: { ride: 0, delivery: 0, freight: 0 } }; }
  if (p === '/rides/available' || p === '/rides/driving' || p === '/rides/handoffs') { need(); return []; }
  if (p === '/rides' && method === 'POST') {
    need();
    const b = body; const kind = b.kind || 'ride'; const mode = b.mode || 'dropoff';
    if (kind === 'ride' && b.consent !== true) throw bad('Consent is required to share trip status with your driver', 'consent');
    if (!b.pickup_address) throw bad('Pickup address is required', 'pickup_address');
    if (mode === 'dropoff' && !b.dropoff_address) throw bad('Drop-off address is required', 'dropoff_address');
    let when = null;
    if (b.scheduled_time) { when = Date.parse(b.scheduled_time); if (Number.isNaN(when) || when < Date.now() + 15 * 60000 || when > Date.now() + 30 * 86400000) throw bad('Pickup must be 15 minutes to 30 days from now', 'scheduled_time'); }
    const open = [...rides.values()].filter((r) => r.rider_id === user.id && ['requested', 'accepted', 'arriving', 'in_progress'].includes(r.status)).length;
    if (open >= (user.is_demo ? 3 : 5)) throw new HttpError(409, 'You have too many open requests');
    const q = quote({ kind, mode, tier: b.tier, stops: (b.stops || []).length, duration_hours: b.duration_hours, distance_miles: b.distance_miles, pickup_lat: b.pickup_lat, pickup_lng: b.pickup_lng, dropoff_lat: b.dropoff_lat, dropoff_lng: b.dropoff_lng, preferred_driver_id: b.preferred_driver_id });
    const id = rid++;
    const r = {
      id, kind, mode, tier: q.tier, status: 'requested', rider_id: user.id, created_ms: Date.now(), events: [], stops: (b.stops || []).map((s) => ({ address: s.address, lat: s.lat || 0, lng: s.lng || 0 })), stops_done: 0,
      preferences: b.preferences || [], pickup_address: b.pickup_address, pickup_lat: b.pickup_lat ?? 37.7749, pickup_lng: b.pickup_lng ?? -122.4194, dropoff_address: b.dropoff_address || '', dropoff_lat: b.dropoff_lat || 0, dropoff_lng: b.dropoff_lng || 0,
      scheduled_time: b.scheduled_time || '', scheduled_at_ms: when, duration_hours: mode === 'hourly' ? b.duration_hours : 0, distance_miles: q.distance_miles || 0, distance_source: q.distance_source || '', est_minutes: q.est_minutes || 0, rate: q.hourly_rate || 0, stopC: q.stop_charge,
      passengers: b.passengers || 1, notes: b.notes || '', consent: !!b.consent, share_phone: b.share_phone !== false, share_contact_name: b.share_contact_name || '', fare_estimate: q.total, payment_method: b.payment_method || user.default_payment_method || 'cash', payment_status: 'pending',
      dispatch_at: DEMO && DISPATCH > 0 && !when ? Date.now() + DISPATCH : null, preferred: b.preferred_driver_id || null, share_token: Math.random().toString(16).slice(2, 10) + Math.random().toString(16).slice(2, 10),
    };
    rides.set(id, r);
    return { ...view(r), status_code: 201 };
  }
  if (p === '/rides' && method === 'GET') {
    need();
    return [...rides.values()].filter((r) => r.rider_id === user.id).map(view).sort((a, b) => b.id - a.id);
  }
  let m = p.match(/^\/rides\/(\d+)(?:\/(.+))?$/);
  if (m) {
    need();
    const r = rides.get(Number(m[1]));
    if (!r || r.rider_id !== user.id) throw new HttpError(404, 'Ride not found');
    tick(r);
    const sub = m[2] || '';
    if (!sub) return view(r);
    if (sub === 'cancel' || (sub === 'status' && body.status === 'cancelled')) {
      if (['completed', 'cancelled'].includes(r.status)) throw new HttpError(409, 'Ride already finished');
      if (r.status === 'in_progress' && !r.flag) throw new HttpError(409, 'Trip in progress. Report a problem if your driver is not responding.');
      r.status = 'cancelled'; r.events.push({ type: 'cancelled', ts: Date.now(), note: body.reason || '' }); return view(r);
    }
    if (sub === 'report') { if (!['not_completed', 'ended', 'problem'].includes(body.reason)) throw new HttpError(400, 'Unknown reason', 'reason'); if (body.reason === 'ended') { if (r.mode !== 'hourly' || r.status !== 'in_progress') throw new HttpError(409, 'Only an hourly hire in progress can be ended'); r.end_requested_at = r.end_requested_at || Date.now(); } else r.flag = body.note || 'Rider reported a problem'; r.events.push({ type: 'reported', ts: Date.now(), note: body.reason }); return view(r); }
    if (sub === 'extend') { if (r.mode !== 'hourly') throw new HttpError(409, 'Not an hourly hire'); if (r.duration_hours + body.hours > 24) throw bad('At most 24 hours in total', 'hours'); r.duration_hours += body.hours; r.fare_estimate = r2(r.fare_estimate + r.rate * body.hours); r.events.push({ type: 'extended', ts: Date.now() }); return view(r); }
    if (sub === 'stops') { if (r.stops.length >= 8) throw new HttpError(409, 'Stop limit reached'); r.stops.push({ address: body.address, lat: body.lat || 0, lng: body.lng || 0 }); r.fare_estimate = r2(r.fare_estimate + 1.5); r.events.push({ type: 'stop_added', ts: Date.now() }); return view(r); }
    if (sub === 'demo/advance') { if (!DEMO) throw new HttpError(404, 'Not found'); if (r.status === 'requested') { r.dispatch_at = Date.now(); r.scheduled_at_ms = r.scheduled_at_ms && r.scheduled_at_ms > Date.now() ? null : r.scheduled_at_ms; return view(r); } if (['accepted', 'arriving'].includes(r.status)) { r.go = Date.now(); return view(r); } throw new HttpError(409, 'Nothing to fast-forward'); }
    if (sub === 'rate') { if (r.status !== 'completed') throw new HttpError(409, 'You can rate a completed trip'); if (r.my_rating) throw new HttpError(409, 'You already rated this ride'); const charged = r.payment_status === 'pending' && body.tip > 0; r.my_rating = { stars: body.stars, tip: body.tip || 0, comment: body.comment || '', at: iso() }; if (charged) r.tip = body.tip; return { ok: true, stars: body.stars, tip: body.tip || 0, tip_charged: charged, comment: body.comment || '', ratee: { id: 1, rating: 4.9, rating_count: 21 } }; }
    if (sub === 'receipt') { const lines = quote({ kind: r.kind, mode: r.mode, tier: r.tier, stops: r.stops.length, duration_hours: r.duration_hours, distance_miles: r.distance_miles }).lines; return { receipt_no: `RB-${String(r.id).padStart(6, '0')}`, ride_id: r.id, kind: r.kind, mode: r.mode, tier: r.tier, status: r.status, final: r.status === 'completed', issued_at: iso(), created_at: iso(r.created_ms), completed_at: r.completed_ms ? iso(r.completed_ms) : null, pickup_address: r.pickup_address, dropoff_address: r.dropoff_address, scheduled_time: r.scheduled_time, driver_name: r.driver ? r.driver.name : '', leg_count: 1, lines, fare_total: r.final_fare || r.fare_estimate, tip: r.tip || 0, total: (r.final_fare || r.fare_estimate) + (r.tip || 0), payment_method: r.payment_method, payment_label: r.payment_method, payment_status: r.payment_status, payment_reference: r.payment_reference || '', paid_amount: r.payment_status === 'paid' ? (r.final_fare || 0) + (r.tip || 0) : 0, demo: r.payment_reference === 'demo' }; }
    if (sub === 'custody') return { ride_id: r.id, kind: r.kind, status: r.status, custodian_id: r.driver_id, custodian_name: '', legs: [], events: view(r).custody_events };
    if (sub === 'pay') {
      if (r.status !== 'completed') throw new HttpError(409, 'Payment is available after the trip is completed');
      if (body.method) r.payment_method = body.method;
      const amount = r2((r.final_fare || r.fare_estimate) + (r.tip || 0));
      if (r.payment_status === 'paid') return { ride_id: r.id, amount, method: r.payment_method, label: r.payment_method, payment_status: 'paid', already_paid: true, demo: false, handle: '', deeplink: '', instructions: 'Pay your driver in cash.' };
      r.payment_status = 'paid'; r.payment_reference = 'demo';
      payments.push({ id: pid++, ride_id: r.id, user: user.id, amount, method: r.payment_method, status: 'paid', reference: 'demo', created_at: iso() });
      return { ride_id: r.id, amount, method: r.payment_method, label: r.payment_method, payment_status: 'paid', demo: true, handle: '', deeplink: '', instructions: 'Demo - no money moves' };
    }
    if (sub === 'pay/confirm') return { ride_id: r.id, amount: r.final_fare, method: r.payment_method, label: r.payment_method, payment_status: 'paid' };
  }
  m = p.match(/^\/track\/([0-9a-f]{16})$/);
  if (m) {
    const r = [...rides.values()].find((x) => x.share_token === m[1]);
    if (!r) throw new HttpError(404, 'Tracking link not found');
    const v = view(r);
    return { kind: r.kind, milestone: v.milestone, milestones: v.milestones, status: r.status, eta_text: { requested: 'Waiting for a driver', accepted: 'Driver assigned', arriving: 'Driver arriving at pickup', in_progress: 'In transit - about 9 min left', completed: 'Completed', cancelled: 'Cancelled' }[r.status], driver_first_name: r.driver ? r.driver.name.split(' ')[0] : null, vehicle_summary: r.driver ? `${r.driver.color} ${r.driver.make} ${r.driver.model}` : null, pickup_area: 'San Francisco, CA', dropoff_area: 'Oakland, CA', scheduled_for: null, flagged: !!r.flag, leg: r.driver ? 1 : null, legs_total: 1, updated_at: iso() };
  }
  throw new HttpError(404, 'Not found');
}

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.json': 'application/json' };

http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  if (url.pathname.startsWith('/api')) {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const send = (status, obj, extra = {}) => { res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...extra }); res.end(JSON.stringify(obj)); };
      try {
        const body = raw ? JSON.parse(raw) : {};
        const auth = String(req.headers['x-rb-authorization'] || req.headers.authorization || '').match(/^Bearer\s+(\S+)$/i);
        let user = null;
        if (auth) { try { const pl = JSON.parse(Buffer.from(auth[1].split('.')[0], 'base64url').toString()); user = users.get(pl.uid) || null; } catch { user = null; } }
        if (auth && !user && url.pathname !== '/api/health') throw new HttpError(401, 'Invalid or expired token');
        const out = route(req.method, url, body, user);
        const status = out && out.status_code ? out.status_code : (out && out.status === 201 ? 201 : 200);
        if (out && out.status_code) delete out.status_code;
        if (out && out.status === 201) delete out.status;
        send(status, out);
      } catch (e) {
        if (e instanceof HttpError) send(e.status, { detail: e.message, ...(e.field ? { field: e.field } : {}) });
        else { console.error(e); send(500, { detail: 'Internal server error' }); }
      }
    });
    return;
  }
  let file = path.join(DIST, decodeURIComponent(url.pathname));
  if (!file.startsWith(DIST)) { res.writeHead(403); res.end(); return; }
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.extname(url.pathname) ? '' : path.join(DIST, 'index.html');
  if (!file || !fs.existsSync(file)) { res.writeHead(404); res.end('Not found'); return; }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
}).listen(PORT, '127.0.0.1', () => console.log(`mock api + dist on http://127.0.0.1:${PORT}`));
