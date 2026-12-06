// Contract mock of the RideshareB API (docs/API.md) used to develop and test the delivery, freight, driver and tracking screens
// when the PHP backend is not at hand. Serves frontend/dist and /api on one port. It is NOT the real server: it implements the
// documented shapes and the rules the UI depends on, with a fast simulated driver.
// Usage: node tests/e2e/mock_full.cjs [port]      env: MOCK_DEMO=0 turns demo mode off
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const PORT = Number(process.argv[2] || process.env.PORT || 8112);
const DIST = path.join(__dirname, '..', '..', 'frontend', 'dist');
const DEMO = process.env.MOCK_DEMO !== '0';
const PNG64 = 'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAT0lEQVR4nO3PQQ0AIBDAMMC/50MGL1JIOw0buuz5vexkYACBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgcFgF6DPAMmUd1WqAAAAAElFTkSuQmCC';

const users = new Map();
const rides = new Map();
const payments = [];
let uid = 100; let rid = 40; let pid = 1; let eid = 1; let vid = 1; let fid = 1;
const iso = (t = Date.now()) => new Date(t).toISOString().replace(/\.\d{3}Z$/, 'Z');
const r2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const COLORS = ['#5B8DEF', '#22C55E', '#F59E0B', '#EC4899', '#8B5CF6'];
const pin4 = () => String(Math.floor(Math.random() * 10000)).padStart(4, '0');
const hex16 = () => Array.from({ length: 16 }, () => Math.floor(Math.random() * 16).toString(16)).join('');

class HttpError extends Error { constructor(status, detail, field) { super(detail); this.status = status; this.field = field; } }
const bad = (detail, field) => new HttpError(422, detail, field);

const TIERS = {
  standard: { base: 2.5, mile: 1.4, min: 0.3, mult: 1 }, xl: { base: 4, mile: 2.1, min: 0.45, mult: 1.35 },
  lux: { base: 7, mile: 3.4, min: 0.7, mult: 1.8 }, cargo: { base: 5, mile: 2, min: 0.4, mult: 1.5 },
};
const SIZE_FEE = { small: 0, medium: 3, large: 8 };
// Simulated drivers (never log in). slot 1 serves standard, slot 4 cargo, slot 5 a second standard car for relay legs.
const SIM = [
  { id: 1, name: 'Marcus Lee', tier: 'standard', make: 'Toyota', model: 'Camry', color: 'Silver', plate: 'DEMO-101', seats: 4, rate: 42, ac: COLORS[0], dlat: 0.004, dlng: -0.002 },
  { id: 4, name: 'Tom Becker', tier: 'cargo', make: 'Ford', model: 'Transit cargo van', color: 'White', plate: 'DEMO-104', seats: 2, rate: 50, ac: COLORS[3], dlat: 0.001, dlng: -0.008 },
  { id: 5, name: 'Aisha Khan', tier: 'standard', make: 'Hyundai', model: 'Sonata', color: 'Blue', plate: 'DEMO-105', seats: 4, rate: 44, ac: COLORS[4], dlat: -0.003, dlng: 0.002 },
];
const simVehicle = (d) => ({ id: d.id, driver_id: d.id, make: d.make, model: d.model, year: 2022, color: d.color, plate: d.plate, seats: d.seats, tier: d.tier, is_default: true });
const simDriverMini = (d) => ({ id: d.id, name: d.name, rating: 4.9, rating_count: 20, avatar_color: d.ac, current_lat: 0, current_lng: 0, hourly_rate: d.rate, vehicle: simVehicle(d), is_demo: true });

function haversine(a, b, c, d) {
  const R = 3958.8; const rad = (x) => (x * Math.PI) / 180;
  const dLat = rad(c - a); const dLng = rad(d - b);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a)) * Math.cos(rad(c)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}
function area(addr) {
  const s = String(addr || '').trim().replace(/\s+/g, ' ');
  if (s.includes(',')) { const parts = s.split(',').slice(1).map((x) => x.trim()).filter((x) => x); return parts.join(', ').slice(0, 60) || 'Nearby'; }
  return s.split(' ').filter((w) => !/\d/.test(w)).slice(0, 3).join(' ') || 'Nearby';
}

function quote(b) {
  const kind = b.kind || 'ride'; const mode = b.mode || 'dropoff'; const tier = b.tier || (kind === 'freight' ? 'cargo' : 'standard');
  if (!['ride', 'delivery', 'freight'].includes(kind)) throw new HttpError(400, 'Unknown kind', 'kind');
  if (!['dropoff', 'hourly'].includes(mode)) throw new HttpError(400, 'Unknown mode', 'mode');
  if (!TIERS[tier]) throw new HttpError(400, 'Unknown tier', 'tier');
  if (kind === 'ride' && tier === 'cargo') throw bad('Rides cannot use the cargo tier', 'tier');
  if (kind === 'freight' && tier !== 'cargo') throw bad('Freight needs the cargo tier', 'tier');
  if (kind === 'delivery' && mode === 'hourly') throw bad('Deliveries cannot be hourly', 'mode');
  const stops = b.stops ?? 0;
  if (!Number.isInteger(stops) || stops < 0 || stops > 8 || (kind === 'delivery' && stops)) throw bad('Stops must be 0 to 8', 'stops');
  const size = b.item_size || 'small';
  if (!(size in SIZE_FEE)) throw new HttpError(400, 'Unknown item size', 'item_size');
  const t = TIERS[tier]; const lines = [];
  if (mode === 'hourly') {
    const h = Number(b.duration_hours);
    if (!(h >= 1 && h <= 24) || (h * 2) % 1 !== 0) throw bad('Hours must be 1 to 24 in steps of 0.5', 'duration_hours');
    const rate = r2(45 * t.mult); const time = r2(rate * h); const stopC = r2(stops * 1.5); const total = r2(time + stopC + 2.5);
    lines.push({ key: 'hourly', label: `Hire ${h} h at $${rate.toFixed(2)}/h`, amount: time });
    if (stopC) lines.push({ key: 'stops', label: `Stops (${stops})`, amount: stopC });
    lines.push({ key: 'booking_fee', label: 'Booking fee', amount: 2.5 });
    return { kind, mode, tier, hourly_rate: rate, hours: h, time_charge: time, stop_charge: stopC, size_charge: 0, relay_charge: 0, booking_fee: 2.5, min_fare_adjustment: 0, total, lines };
  }
  let dist; let source = 'estimate';
  if (b.pickup_lat != null && b.dropoff_lat) { dist = Math.round(haversine(b.pickup_lat, b.pickup_lng, b.dropoff_lat, b.dropoff_lng) * 1.25 * 10) / 10; source = 'coordinates'; if (dist > 500) throw bad('Trip is too long', 'dropoff_address'); }
  else { dist = Number(b.distance_miles); if (!(dist >= 0.5 && dist <= 500)) throw bad('Distance must be 0.5 to 500 miles', 'distance_miles'); dist = Math.round(dist * 10) / 10; }
  const minutes = Math.max((dist / 22) * 60, 3); const dc = r2(dist * t.mile); const tc = r2(minutes * t.min);
  const sub = t.base + dc + tc; const floor = Math.max(sub + 2.5, 7); const adj = r2(floor - (sub + 2.5)); const stopC = r2(stops * 1.5);
  const sizeC = kind === 'delivery' ? SIZE_FEE[size] : 0; const relayC = kind === 'delivery' && b.relay ? 2 : 0;
  const total = r2(floor + stopC + sizeC + relayC);
  lines.push({ key: 'base', label: 'Base fare', amount: t.base }, { key: 'distance', label: `Distance (${dist} mi)`, amount: dc }, { key: 'time', label: `Time (${Math.round(minutes)} min)`, amount: tc });
  if (adj) lines.push({ key: 'min_fare_adjustment', label: 'Minimum fare adjustment', amount: adj });
  if (stopC) lines.push({ key: 'stops', label: `Stops (${stops})`, amount: stopC });
  if (sizeC) lines.push({ key: 'size', label: `Item size (${size})`, amount: sizeC });
  if (relayC) lines.push({ key: 'relay', label: 'Relay hand-off', amount: relayC });
  lines.push({ key: 'booking_fee', label: 'Booking fee', amount: 2.5 });
  return { kind, mode, tier, base: t.base, distance_miles: dist, distance_source: source, distance_charge: dc, est_minutes: Math.round(minutes), time_charge: tc, stop_charge: stopC, size_charge: sizeC, relay_charge: relayC, booking_fee: 2.5, min_fare_adjustment: adj, total, lines };
}

// ---------- ride model ----------
const OPEN = ['requested', 'accepted', 'arriving', 'in_progress'];
const LIVE = ['accepted', 'arriving', 'in_progress'];
const MILESTONES = [['planned', 'Planned'], ['authorized', 'Authorized'], ['in_transit', 'In transit'], ['delivered', 'Delivered']];
const actorOf = (id) => (users.get(id) ? { id, name: users.get(id).name, role: 'driver' } : (SIM.find((d) => d.id === id) ? { id, name: SIM.find((d) => d.id === id).name, role: 'driver' } : { id: null, name: 'System', role: 'system' }));
function ev(r, type, actor, note = '', verified = false, ts = Date.now()) {
  r.events.push({ id: eid++, ts, type, actor_id: actor?.id ?? null, actor_name: actor?.name || 'System', actor_role: actor?.role || 'system', note, verified });
  r.activity = Date.now();
}
const userActor = (u, role) => ({ id: u.id, name: u.name, role });
const isDriver = (u) => u && (u.role === 'driver' || u.role === 'both');
const isLive = (u) => u && u.is_online && Date.now() - (u.beat || 0) < 300000;
const custodian = (r) => r.driver_id;
const hasLiveJob = (u) => [...rides.values()].some((r) => r.driver_id === u.id && LIVE.includes(r.status) && !upcomingOf(r));
function upcomingOf(r) { return r.status === 'accepted' && !!r.scheduled_at_ms && r.scheduled_at_ms - Date.now() > 3600000; }
const vehiclesOf = (u) => u.vehicles || [];
function tierServes(vt, jt) { return jt === 'standard' ? vt !== 'cargo' : jt === 'xl' ? ['xl', 'lux'].includes(vt) : jt === 'lux' ? vt === 'lux' : vt === 'cargo'; }

function complete(r, actor) {
  r.status = 'completed'; r.completed_ms = Date.now();
  const hrs = r.mode === 'hourly' ? Math.min(r.duration_hours, Math.max(1, Math.ceil((r.completed_ms - r.started_ms) / 1800000) / 2)) : 0;
  r.final_fare = r.mode === 'hourly' ? r2(r2(r.rate * hrs) + r.stopC + 2.5) : r.fare_estimate;
  const last = r.legs[r.legs.length - 1]; if (last) last.status = 'completed';
  r.handoff = null; r.pins = null;
  if (r.payment_method === 'cash') { r.payment_status = 'paid'; r.payment_reference = 'cash'; payments.push({ id: pid++, ride_id: r.id, user: r.rider_id, amount: r.final_fare, method: 'cash', status: 'paid', reference: 'cash', created_at: iso() }); }
  ev(r, r.kind === 'delivery' ? 'delivered' : 'completed', actor, '');
}

function simAssign(r, d) {
  r.driver_id = d.id; r.sim = d.id; r.accepted_ms = Date.now(); r.status = 'accepted'; r.go = Date.now();
  r.legs = [{ seq: 1, driver_id: d.id, driver_name: d.name, status: 'active', from: r.pickup_address, to: r.dropoff_address, vehicle: simVehicle(d) }];
  ev(r, 'accepted', actorOf(d.id), '(demo driver)');
}
function simTick(r) {
  if (!r.sim || !r.go || !LIVE.includes(r.status)) return;
  const e = (Date.now() - r.go) / 1000; const d = SIM.find((x) => x.id === r.driver_id) || SIM[0];
  if (r.status === 'accepted' && e >= 3) { r.status = 'arriving'; ev(r, 'arriving', actorOf(d.id), '', false, r.go + 3000); }
  if (r.status === 'arriving' && e >= 6) { r.status = 'in_progress'; r.started_ms = r.go + 6000; ev(r, r.kind === 'delivery' ? 'pickup_verified' : 'started', actorOf(d.id), '(demo driver)', r.kind === 'delivery', r.started_ms); }
  if (r.status === 'in_progress' && r.relay && r.kind === 'delivery' && r.legs.length === 1 && e >= 8 && !r.handoff) {
    r.handoff = { open: true, meet_address: 'Midpoint hand-off point', note: '', offered_at: iso(), offered_by_id: d.id, pin: pin4() }; ev(r, 'handoff_offered', actorOf(d.id), 'Midpoint hand-off point');
  }
  if (r.status === 'in_progress' && r.handoff && r.sim && e >= 10) {
    const d2 = SIM[2]; r.legs[0].status = 'handed_off'; r.legs[0].to = r.handoff.meet_address;
    r.legs.push({ seq: 2, driver_id: d2.id, driver_name: d2.name, status: 'active', from: r.handoff.meet_address, to: r.dropoff_address, vehicle: simVehicle(d2) });
    r.driver_id = d2.id; r.handoff = null; ev(r, 'handoff_accepted', actorOf(d2.id), '(demo driver)', true);
  }
  const end = r.mode === 'hourly' ? 60 : (r.relay ? 15 : 12);
  if (r.status === 'in_progress' && e >= end) {
    if (r.kind === 'delivery' && r.leave_with === 'door') r.proof = Buffer.from(PNG64, 'base64');
    complete(r, actorOf(r.driver_id));
    if (r.proof) r.events[r.events.length - 1].note = '(demo driver)';
  }
}
function tick(r) {
  const now = Date.now();
  if (r.status === 'requested' && r.expires_ms && now > r.expires_ms) { r.status = 'cancelled'; ev(r, 'cancelled', null, 'No driver found'); }
  if (r.status === 'requested' && r.dispatch_at && now >= r.dispatch_at && !r.sim_blocked) simAssign(r, r.tier === 'cargo' ? SIM[1] : SIM[0]);
  simTick(r);
}

function milestones(r) {
  const idx = { requested: 0, accepted: 1, arriving: 1, in_progress: 2, completed: 3, cancelled: -1 }[r.status];
  const reached = { planned: r.created_ms, authorized: r.accepted_ms, in_transit: r.started_ms, delivered: r.completed_ms };
  return MILESTONES.map(([key, label], i) => ({ key, label: key === 'delivered' && r.kind === 'ride' ? 'Arrived' : label, done: r.status === 'cancelled' ? !!reached[key] : i <= idx, at: reached[key] ? iso(reached[key]) : null }));
}
const milestoneKey = (r) => (r.status === 'cancelled' ? 'cancelled' : ['planned', 'authorized', 'authorized', 'in_transit', 'delivered'][['requested', 'accepted', 'arriving', 'in_progress', 'completed'].indexOf(r.status)]);

// viewer: 'owner' | 'involved' | 'browse'
function view(r, viewer, me) {
  tick(r);
  const owner = viewer === 'owner'; const browse = viewer === 'browse';
  const cust = r.driver_id === (me && me.id) && LIVE.includes(r.status);
  const myLegSeq = me ? (r.legs.find((l) => l.driver_id === me.id) || {}).seq : 0;
  const exactPickup = owner || (viewer === 'involved' && myLegSeq === 1);
  const exactDrop = owner || (viewer === 'involved' && myLegSeq === r.legs.length);
  const contact = owner || (viewer === 'involved' && cust);
  const driverObj = r.driver_id ? (SIM.find((d) => d.id === r.driver_id) ? simDriverMini(SIM.find((d) => d.id === r.driver_id)) : (() => { const u = users.get(r.driver_id); const v = vehiclesOf(u)[0]; return { id: u.id, name: u.name, rating: 5, rating_count: 0, avatar_color: u.avatar_color, current_lat: 0, current_lng: 0, hourly_rate: u.hourly_rate, vehicle: r.legs.find((l) => l.driver_id === u.id)?.vehicle || v || null, is_demo: !!u.is_demo }; })()) : null;
  const rider = users.get(r.rider_id);
  const out = {
    id: r.id, kind: r.kind, mode: r.mode, tier: r.tier, status: r.status, milestone: milestoneKey(r), milestones: milestones(r),
    rider_id: r.rider_id, driver_id: r.driver_id || null, custodian_id: r.driver_id || null, preferred_driver_id: owner ? r.preferred || null : null, reserved_until: owner && r.preferred && r.status === 'requested' && Date.now() - r.created_ms < 120000 ? iso(r.created_ms + 120000) : null, reserved_for_me: browse && !!me && r.preferred === me.id,
    pickup_address: exactPickup ? r.pickup_address : area(r.pickup_address), pickup_lat: exactPickup ? r.pickup_lat : r2(r.pickup_lat), pickup_lng: exactPickup ? r.pickup_lng : r2(r.pickup_lng),
    dropoff_address: exactDrop ? r.dropoff_address : area(r.dropoff_address), dropoff_lat: exactDrop ? r.dropoff_lat : r2(r.dropoff_lat), dropoff_lng: exactDrop ? r.dropoff_lng : r2(r.dropoff_lng),
    pickup_distance_mi: browse ? 1.2 : null, pickup_eta_min: browse ? 3 : null,
    stops: browse ? [] : r.stops, stops_count: r.stops.length, stops_done: r.stops_done, preferences: r.preferences,
    scheduled_time: r.scheduled_time, scheduled_at: r.scheduled_at_ms ? iso(r.scheduled_at_ms) : null, expires_at: r.status === 'requested' ? iso(r.expires_ms) : null, upcoming: upcomingOf(r),
    duration_hours: r.duration_hours, distance_miles: r.distance_miles, distance_source: r.distance_source, est_minutes: r.est_minutes, passengers: r.passengers, notes: contact ? r.notes : '',
    item_desc: browse ? '' : r.item_desc, item_size: r.item_size, recipient_name: contact ? r.recipient_name : '', recipient_phone: contact ? r.recipient_phone : '', handoff_instructions: contact ? r.handoff_instructions : '', leave_with: r.leave_with, relay: r.relay, consent: owner ? r.consent : false, share_phone: r.share_phone,
    share_contact_name: contact ? r.share_contact_name : '', share_contact_phone: contact ? r.share_contact_phone : '',
    fare_estimate: r.fare_estimate, final_fare: r.final_fare || 0, tip: r.tip || 0, payment_method: r.payment_method, payment_status: r.payment_status, payment_reference: r.payment_reference || '', end_requested_at: r.end_requested_at ? iso(r.end_requested_at) : null,
    created_at: iso(r.created_ms), accepted_at: r.accepted_ms ? iso(r.accepted_ms) : null, started_at: r.started_ms ? iso(r.started_ms) : null, completed_at: r.completed_ms ? iso(r.completed_ms) : null,
    legs: browse ? [] : r.legs.map((l) => ({ ...l, from: owner || l.seq === myLegSeq ? l.from : area(l.from), to: owner || l.seq === myLegSeq ? l.to : area(l.to) })),
    custody_events: browse ? [] : r.events.map((e) => ({ ...e, ts: iso(e.ts) })),
    flag: r.flag || null, handoff_open: !!r.handoff,
    handoff: r.handoff ? { open: true, meet_address: r.handoff.meet_address, note: r.handoff.note, offered_at: r.handoff.offered_at, offered_by_id: r.handoff.offered_by_id, ...(me && r.handoff.offered_by_id === me.id && !owner ? { pin: r.handoff.pin } : {}) } : null,
    has_proof: !!r.proof, driver: browse ? null : driverObj, my_rating: owner ? r.my_rating || null : null,
  };
  if (owner) { out.pins = r.pins ? { pickup: r.pins.pickup, delivery: r.leave_with === 'door' ? null : r.pins.delivery } : null; out.share_token = r.share_token; }
  if (!owner && rider) out.rider = { id: rider.id, name: browse ? rider.name.split(' ')[0] : rider.name, rating: 5, rating_count: 0, avatar_color: rider.avatar_color, is_demo: !!rider.is_demo, ...(contact && r.share_phone && rider.phone ? { phone: rider.phone } : {}) };
  if (browse && r.synthetic) out.rider = { id: 0, name: 'Demo', rating: 5, rating_count: 0, avatar_color: COLORS[2], is_demo: true };
  return out;
}

function viewFor(r, me) {
  if (r.rider_id === me.id) return view(r, 'owner', me);
  if (r.legs.some((l) => l.driver_id === me.id)) return view(r, 'involved', me);
  if (isDriver(me) && (r.status === 'requested' || r.handoff) && (r.pair || '') === (me.demo_pair || '')) return view(r, 'browse', me);
  throw new HttpError(404, 'Ride not found');
}

function newUser(extra) {
  const id = uid++;
  const u = { id, name: 'Demo Rider', email: `u${id}@example.test`, phone: '', role: 'rider', default_payment_method: 'cash', rating: 5, rating_count: 0, avatar_color: COLORS[id % 5], is_online: false, hourly_rate: 45, is_demo: false, password: 'password123', vehicles: [], fuel: [], demo_pair: '', ...extra };
  users.set(id, u);
  return u;
}
const userView = (u) => { const { password, vehicles, fuel, beat, demo_pair, lat, lng, ...rest } = u; return rest; }; // eslint-disable-line no-unused-vars
const token = (u) => Buffer.from(JSON.stringify({ uid: u.id, exp: Math.floor(Date.now() / 1000) + 86400 })).toString('base64url') + '.mock';
function methods() {
  const base = [['stripe', 'Credit / Debit Card'], ['cashapp', 'Cash App'], ['venmo', 'Venmo'], ['paypal', 'PayPal'], ['zelle', 'Zelle'], ['cash', 'Cash']];
  return base.map(([method, label]) => ({ method, label, enabled: method === 'cash', live: method === 'cash', selectable: method === 'cash' || DEMO, note: method !== 'cash' && DEMO ? 'Demo - simulated' : '', handle_hidden: true }));
}

function market(me) {
  const pair = me.demo_pair || '';
  const open = [...rides.values()].filter((r) => r.synthetic && r.pair === pair && r.status === 'requested');
  if (open.length >= 3) return;
  const mk = (kind, extra) => {
    const sender = { id: 0 };
    const dist = 3.2; const q = quote({ kind, mode: 'dropoff', tier: extra.tier, item_size: extra.item_size, relay: extra.relay, distance_miles: dist });
    const id = rid++; const p1 = pin4(); const p2 = pin4();
    rides.set(id, {
      id, kind, mode: 'dropoff', tier: q.tier, status: 'requested', rider_id: 0, synthetic: true, pair, created_ms: Date.now(), events: [], legs: [], stops: [], stops_done: 0, preferences: [],
      pickup_address: '500 Mission St, San Francisco, CA', pickup_lat: 37.7749, pickup_lng: -122.4194, dropoff_address: '2100 Webster St, Oakland, CA', dropoff_lat: 0, dropoff_lng: 0,
      scheduled_time: '', scheduled_at_ms: extra.scheduled || null, duration_hours: 0, distance_miles: q.distance_miles, distance_source: 'estimate', est_minutes: q.est_minutes, rate: 0, stopC: 0, passengers: kind === 'ride' ? 1 : 0, notes: '',
      item_desc: extra.item || '', item_size: extra.item_size || '', recipient_name: kind === 'delivery' ? 'Demo Recipient' : '', recipient_phone: '', handoff_instructions: kind === 'delivery' ? `Demo - pickup PIN ${p1}, delivery PIN ${p2}` : '', leave_with: kind === 'delivery' ? 'recipient' : '', relay: !!extra.relay,
      consent: true, share_phone: false, share_contact_name: '', share_contact_phone: '', fare_estimate: q.total, payment_method: 'cash', payment_status: 'pending', created_ms2: 0,
      expires_ms: (extra.scheduled || Date.now()) + 1800000, pins: { pickup: p1, delivery: p2 }, share_token: hex16(), sender,
    });
  };
  if (!open.some((r) => r.kind === 'delivery' && !r.relay)) mk('delivery', { tier: 'standard', item_size: 'small', item: 'Demo parcel' });
  if (!open.some((r) => r.relay)) mk('delivery', { tier: 'standard', item_size: 'medium', item: 'Demo relay box', relay: true });
  if (!open.some((r) => r.kind === 'freight')) mk('freight', { tier: 'cargo', item_size: 'medium', item: 'Demo shop stock' });
}

function route(method, url, body, me, raw) {
  const p = url.pathname.replace(/^\/api/, '').replace(/\/$/, '') || '/';
  const need = () => { if (!me) throw new HttpError(401, 'Not authenticated'); return me; };
  const needDriver = () => { need(); if (!isDriver(me)) throw new HttpError(403, 'Switch your account to driver mode first'); return me; };
  if (p === '/health') return { ok: true, status: 'ok', service: 'rideshareb', version: '1.1.0', db: true, demo: DEMO };
  if (p === '/demo/login' && method === 'POST') {
    if (!DEMO) throw new HttpError(404, 'Not found');
    if (!['rider', 'driver'].includes(body.as)) throw new HttpError(400, 'Unknown role', 'as');
    const pair = body.pair || hex16();
    const u = newUser({ name: body.as === 'driver' ? 'Demo Driver' : 'Demo Rider', role: 'both', is_demo: true, email: `demo-${uid}@demo.invalid`, demo_pair: pair });
    u.vehicles = [{ id: vid++, driver_id: u.id, make: 'Kia', model: 'Telluride', year: 2023, color: 'Green', plate: 'DEMO-200', seats: 6, tier: 'xl', is_default: true }];
    return { token: token(u), user: userView(u), expires_in: 86400, pair };
  }
  if (p === '/auth/signup' && method === 'POST') {
    if ([...users.values()].some((u) => u.email === String(body.email).toLowerCase())) throw new HttpError(409, 'An account with that email already exists');
    if (!body.name || String(body.password || '').length < 8) throw bad('Name and a password of at least 8 characters are required');
    const u = newUser({ name: body.name, email: String(body.email).toLowerCase(), phone: body.phone || '', role: body.role || 'rider', password: body.password });
    return { token: token(u), user: userView(u), expires_in: 604800, status_code: 201 };
  }
  if (p === '/auth/login' && method === 'POST') {
    const u = [...users.values()].find((x) => x.email === String(body.email).toLowerCase() && x.password === body.password && !x.is_demo);
    if (!u) throw new HttpError(401, 'Incorrect email or password');
    return { token: token(u), user: userView(u), expires_in: 604800 };
  }
  if (p === '/auth/me') {
    need();
    if (method === 'GET') return userView(me);
    if (method === 'PUT') {
      if (me.is_demo && ['name', 'phone', 'role'].some((k) => k in body)) throw new HttpError(403, 'Demo accounts cannot change that');
      if ('hourly_rate' in body && !(body.hourly_rate >= 30 && body.hourly_rate <= 100)) throw bad('Hourly rate must be 30 to 100', 'hourly_rate');
      Object.assign(me, body); return userView(me);
    }
    if (method === 'DELETE') {
      if (me.is_demo) throw new HttpError(403, 'Demo accounts cannot be deleted');
      if (body.password !== me.password) throw new HttpError(403, 'Incorrect password');
      users.delete(me.id); return { ok: true };
    }
  }
  if (p === '/auth/logout-all') { need(); return { ok: true }; }
  if (p === '/payments/methods') return methods();
  if (p === '/payments/history') { need(); return payments.filter((x) => x.user === me.id).map(({ user: _u, ...x }) => x).reverse(); }
  if (p === '/rides/quote' && method === 'POST') return quote(body);
  if (p === '/rides/nearby') {
    need();
    const lat = Number(url.searchParams.get('lat')); const lng = Number(url.searchParams.get('lng'));
    return SIM.filter((d) => d.tier !== 'cargo').map((d) => ({ id: d.id, name: d.name.replace(/ (\w)\w*$/, ' $1.'), rating: 4.9, rating_count: 20, avatar_color: d.ac, lat: lat + d.dlat, lng: lng + d.dlng, hourly_rate: d.rate, eta_min: 3 + d.id, distance_mi: 0.4 + d.id / 5, vehicle: { ...simVehicle(d), plate: '' }, is_demo: true }));
  }
  // ---- driver ----
  if (p === '/drivers/online') {
    needDriver();
    if (body.is_online && !vehiclesOf(me).length) throw new HttpError(409, 'Add a vehicle first');
    me.is_online = !!body.is_online; me.beat = Date.now();
    if (!me.is_online) { me.lat = null; me.lng = null; } else if (body.lat != null) { me.lat = body.lat; me.lng = body.lng; }
    return { is_online: me.is_online, lat: me.lat ?? null, lng: me.lng ?? null, heartbeat_seconds: 60 };
  }
  if (p === '/drivers/vehicles') {
    needDriver();
    if (method === 'GET') return vehiclesOf(me);
    if (method === 'POST') {
      if (!body.make || !body.model) throw bad('Make and model are required');
      if (!['standard', 'xl', 'lux', 'cargo'].includes(body.tier || 'standard')) throw new HttpError(400, 'Unknown tier', 'tier');
      if (vehiclesOf(me).length >= (me.is_demo ? 3 : 5)) throw new HttpError(409, 'Vehicle limit reached');
      const v = { id: vid++, driver_id: me.id, make: body.make, model: body.model, year: body.year || 2020, color: body.color || '', plate: body.plate || '', seats: body.seats || ((body.tier === 'cargo') ? 2 : 4), tier: body.tier || 'standard', is_default: !vehiclesOf(me).length };
      me.vehicles.push(v); return { ...v, status_code: 201 };
    }
  }
  let m = p.match(/^\/drivers\/vehicles\/(\d+)$/);
  if (m && method === 'DELETE') {
    needDriver();
    const v = me.vehicles.find((x) => x.id === Number(m[1])); if (!v) throw new HttpError(404, 'Vehicle not found');
    if ([...rides.values()].some((r) => LIVE.includes(r.status) && r.legs.some((l) => l.status === 'active' && l.vehicle && l.vehicle.id === v.id))) throw new HttpError(409, 'Vehicle is in use by an active job');
    me.vehicles = me.vehicles.filter((x) => x !== v); if (v.is_default && me.vehicles[0]) me.vehicles[0].is_default = true; if (!me.vehicles.length) me.is_online = false;
    return { ok: true };
  }
  if (p === '/drivers/earnings') {
    needDriver();
    const mine = [...rides.values()].filter((r) => r.status === 'completed' && r.legs.some((l) => l.driver_id === me.id));
    const paid = mine.filter((r) => r.payment_status === 'paid');
    const share = (r) => r.final_fare / r.legs.length;
    const gross = r2(paid.reduce((a, r) => a + share(r), 0)); const unpaid = r2(mine.filter((r) => r.payment_status !== 'paid').reduce((a, r) => a + share(r), 0));
    const fuel = r2(me.fuel.reduce((a, f) => a + f.total, 0)); const fee = r2(gross * 0.15); const take = r2(gross * 0.85);
    const kinds = { ride: 0, delivery: 0, freight: 0 }; mine.forEach((r) => { kinds[r.kind] += 1; });
    return { completed_trips: mine.length, paid_trips: paid.length, gross, service_fee: fee, take_home: take, tips: 0, unpaid_gross: unpaid, unsettled_tips: 0, fuel_spend: fuel, net_after_fuel: r2(take - fuel), jobs_by_kind: kinds };
  }
  if (p === '/drivers/fuel') {
    needDriver();
    if (method === 'GET') return [...me.fuel].sort((a, b) => (a.date < b.date ? 1 : -1) || b.id - a.id);
    const g = Number(body.gallons); const pp = Number(body.price_per_gallon);
    if (!(g > 0 && g <= 200)) throw bad('Gallons must be more than 0 and at most 200', 'gallons');
    if (!(pp > 0 && pp <= 20)) throw bad('Price per gallon must be more than 0 and at most 20', 'price_per_gallon');
    const total = body.total != null && body.total !== '' ? Number(body.total) : r2(g * pp);
    if (Math.abs(total - r2(g * pp)) > 1) throw bad('Total must be within $1.00 of gallons x price', 'total');
    const f = { id: fid++, driver_id: me.id, date: body.date || iso().slice(0, 10), gallons: g, price_per_gallon: pp, total, odometer: body.odometer ?? null, station: body.station || '', created_at: iso() };
    me.fuel.push(f); return { ...f, status_code: 201 };
  }
  if (p === '/drivers/fuel/summary') {
    needDriver();
    const spend = r2(me.fuel.reduce((a, f) => a + f.total, 0)); const gal = r2(me.fuel.reduce((a, f) => a + f.gallons, 0));
    return { spend, gallons: gal, avg_price: gal ? Math.round((spend / gal) * 1000) / 1000 : 0, logs_count: me.fuel.length };
  }
  m = p.match(/^\/drivers\/fuel\/(\d+)$/);
  if (m && method === 'DELETE') { needDriver(); const f = me.fuel.find((x) => x.id === Number(m[1])); if (!f) throw new HttpError(404, 'Fuel log not found'); me.fuel = me.fuel.filter((x) => x !== f); return { ok: true }; }
  // ---- rides lists ----
  if (p === '/rides/available') {
    needDriver();
    if (!isLive(me) || !vehiclesOf(me).length) return [];
    if (DEMO) market(me);
    return [...rides.values()].filter((r) => { tick(r); return r.status === 'requested' && r.rider_id !== me.id && (r.pair || '') === (me.demo_pair || '') && vehiclesOf(me).some((v) => tierServes(v.tier, r.tier)) && !(r.preferred && r.preferred !== me.id && Date.now() - r.created_ms < 120000); })
      .sort((a, b) => b.id - a.id).map((r) => view(r, 'browse', me));
  }
  if (p === '/rides/handoffs') {
    needDriver();
    if (!isLive(me)) return [];
    return [...rides.values()].filter((r) => { tick(r); return r.handoff && r.status === 'in_progress' && r.driver_id !== me.id && r.rider_id !== me.id && (r.pair || '') === (me.demo_pair || '') && vehiclesOf(me).some((v) => tierServes(v.tier, r.tier)); }).map((r) => view(r, 'browse', me));
  }
  if (p === '/rides/driving') {
    need();
    const scope = url.searchParams.get('scope') || '';
    if (scope && !['live', 'upcoming', 'past'].includes(scope)) throw new HttpError(400, 'Unknown scope', 'scope');
    return [...rides.values()].filter((r) => { tick(r); return r.legs.some((l) => l.driver_id === me.id); }).filter((r) => {
      const cust = r.driver_id === me.id;
      if (scope === 'live') return cust && LIVE.includes(r.status) && !upcomingOf(r);
      if (scope === 'upcoming') return cust && upcomingOf(r);
      if (scope === 'past') return ['completed', 'cancelled'].includes(r.status) || !cust;
      return true;
    }).sort((a, b) => b.id - a.id).map((r) => view(r, 'involved', me));
  }
  if (p === '/rides' && method === 'POST') {
    need();
    const b = body; const kind = b.kind || 'ride'; const mode = b.mode || 'dropoff';
    if (kind === 'ride' && b.consent !== true) throw bad('Consent is required to share trip status with your driver', 'consent');
    if (!b.pickup_address) throw bad('Pickup address is required', 'pickup_address');
    if (mode === 'dropoff' && !b.dropoff_address) throw bad('Drop-off address is required', 'dropoff_address');
    if (kind === 'delivery' && !String(b.item_desc || '').trim()) throw bad('Describe the item', 'item_desc');
    if (kind === 'delivery' && !String(b.recipient_name || '').trim()) throw bad('Recipient name is required', 'recipient_name');
    let when = null;
    if (b.scheduled_time) { when = Date.parse(b.scheduled_time); if (Number.isNaN(when) || when < Date.now() + 15 * 60000 || when > Date.now() + 30 * 86400000) throw bad('Pickup must be 15 minutes to 30 days from now', 'scheduled_time'); }
    const open = [...rides.values()].filter((r) => r.rider_id === me.id && OPEN.includes(r.status)).length;
    if (open >= (me.is_demo ? 3 : 5)) throw new HttpError(409, 'You have too many open requests');
    const q = quote({ kind, mode, tier: b.tier, stops: (b.stops || []).length, duration_hours: b.duration_hours, distance_miles: b.distance_miles, pickup_lat: b.pickup_lat, pickup_lng: b.pickup_lng, dropoff_lat: b.dropoff_lat, dropoff_lng: b.dropoff_lng, item_size: b.item_size, relay: b.relay });
    const id = rid++;
    const r = {
      id, kind, mode, tier: q.tier, status: 'requested', rider_id: me.id, pair: me.demo_pair || '', created_ms: Date.now(), events: [], legs: [], stops: (b.stops || []).map((s) => ({ address: s.address, lat: s.lat || 0, lng: s.lng || 0 })), stops_done: 0,
      preferences: b.preferences || [], pickup_address: b.pickup_address, pickup_lat: b.pickup_lat ?? 37.7749, pickup_lng: b.pickup_lng ?? -122.4194, dropoff_address: b.dropoff_address || '', dropoff_lat: b.dropoff_lat || 0, dropoff_lng: b.dropoff_lng || 0,
      scheduled_time: b.scheduled_time || '', scheduled_at_ms: when, duration_hours: mode === 'hourly' ? b.duration_hours : 0, distance_miles: q.distance_miles || 0, distance_source: q.distance_source || '', est_minutes: q.est_minutes || 0, rate: q.hourly_rate || 0, stopC: q.stop_charge,
      passengers: kind === 'ride' ? (b.passengers || 1) : 0, notes: b.notes || '', consent: !!b.consent, share_phone: b.share_phone ?? kind !== 'delivery', share_contact_name: b.share_contact_name || '', share_contact_phone: b.share_contact_phone || '', fare_estimate: q.total,
      payment_method: b.payment_method || me.default_payment_method || 'cash', payment_status: 'pending', expires_ms: (when || Date.now()) + 1800000,
      item_desc: b.item_desc || '', item_size: kind === 'ride' ? '' : (b.item_size || 'small'), recipient_name: b.recipient_name || '', recipient_phone: b.recipient_phone || '', handoff_instructions: b.handoff_instructions || '',
      leave_with: kind === 'delivery' ? (b.leave_with || 'recipient') : '', relay: kind === 'delivery' && !!b.relay, share_token: hex16(), preferred: b.preferred_driver_id || null,
      pins: kind === 'delivery' ? { pickup: pin4(), delivery: pin4() } : null, dispatch_at: null,
    };
    ev(r, 'created', userActor(me, 'rider'));
    rides.set(id, r);
    return { ...view(r, 'owner', me), status_code: 201 };
  }
  if (p === '/rides' && method === 'GET') {
    need();
    return [...rides.values()].filter((r) => r.rider_id === me.id).map((r) => view(r, 'owner', me)).sort((a, b) => b.id - a.id);
  }
  m = p.match(/^\/rides\/(\d+)(?:\/(.+))?$/);
  if (m) {
    need();
    const r = rides.get(Number(m[1]));
    if (!r) throw new HttpError(404, 'Ride not found');
    tick(r);
    const sub = m[2] || '';
    const isOwner = r.rider_id === me.id;
    const asDriver = r.legs.some((l) => l.driver_id === me.id);
    if (!sub) return viewFor(r, me);
    if (sub === 'accept') {
      needDriver(); viewFor(r, me);
      if (isOwner) throw new HttpError(403, 'You cannot accept your own ride');
      if (r.status !== 'requested') throw new HttpError(409, 'Ride is no longer available');
      if (!isLive(me)) throw new HttpError(409, 'Go online to accept jobs');
      if (!vehiclesOf(me).length) throw new HttpError(409, 'Add a vehicle before accepting jobs');
      const veh = me.vehicles.find((v) => v.id === body.vehicle_id && tierServes(v.tier, r.tier)) || me.vehicles.find((v) => v.is_default && tierServes(v.tier, r.tier)) || me.vehicles.find((v) => tierServes(v.tier, r.tier));
      if (!veh) throw new HttpError(409, 'Your vehicle does not match this job');
      const up = !!r.scheduled_at_ms && r.scheduled_at_ms - Date.now() > 3600000;
      if (!up && hasLiveJob(me)) throw new HttpError(409, 'Finish your current job first');
      r.status = 'accepted'; r.driver_id = me.id; r.accepted_ms = Date.now();
      r.legs = [{ seq: 1, driver_id: me.id, driver_name: me.name, status: 'active', from: r.pickup_address, to: r.dropoff_address, vehicle: { ...veh } }];
      ev(r, 'accepted', userActor(me, 'driver'));
      return view(r, 'involved', me);
    }
    if (sub === 'cancel' || (sub === 'status' && body.status === 'cancelled')) {
      if (['completed', 'cancelled'].includes(r.status)) throw new HttpError(409, 'Ride already finished');
      if (isOwner) {
        if (r.status === 'in_progress' && !r.flag) throw new HttpError(409, 'Trip in progress. Report a problem if your driver is not responding.');
        r.status = 'cancelled'; r.handoff = null; r.pins = null; ev(r, 'cancelled', userActor(me, 'rider'), body.reason || ''); return view(r, 'owner', me);
      }
      if (r.driver_id !== me.id) throw new HttpError(404, 'Ride not found');
      if (['accepted', 'arriving'].includes(r.status)) {
        r.status = 'requested'; r.driver_id = null; r.legs = []; r.accepted_ms = null; r.sim_blocked = true; r.cancelled_by = [...(r.cancelled_by || []), me.id];
        ev(r, 'driver_cancelled', userActor(me, 'driver'), body.reason || ''); r.expires_ms = Date.now() + 1800000;
        return { ok: true, requeued: true, ride_id: r.id };
      }
      r.status = 'cancelled'; r.handoff = null; r.pins = null; ev(r, 'cancelled', userActor(me, 'driver'), body.reason || ''); return view(r, 'involved', me);
    }
    if (sub === 'status') {
      if (isOwner) throw new HttpError(403, 'Riders can only cancel');
      if (r.driver_id !== me.id) throw new HttpError(404, 'Ride not found');
      if (!['arriving', 'in_progress', 'completed'].includes(body.status)) throw new HttpError(400, 'Unknown status', 'status');
      if (r.kind === 'delivery' && ['in_progress', 'completed'].includes(body.status)) throw new HttpError(409, 'Deliveries must be advanced with the pickup and delivery PIN');
      const order = ['accepted', 'arriving', 'in_progress', 'completed'];
      if (order.indexOf(body.status) !== order.indexOf(r.status) + 1) throw new HttpError(409, `Invalid status transition: ${r.status} -> ${body.status}`);
      if (body.status === 'arriving' && r.scheduled_at_ms && Date.now() < r.scheduled_at_ms - 3600000 && !r.go) throw new HttpError(409, 'Too early for this scheduled trip');
      if (body.status === 'completed' && Date.now() - r.started_ms < 2000) throw new HttpError(409, 'The trip has only just started');
      if (body.status === 'in_progress') { r.started_ms = Date.now(); }
      if (body.status === 'completed') { complete(r, userActor(me, 'driver')); return view(r, 'involved', me); }
      r.status = body.status; ev(r, body.status === 'arriving' ? 'arriving' : 'started', userActor(me, 'driver'));
      return view(r, 'involved', me);
    }
    if (sub === 'stops/next') {
      if (r.driver_id !== me.id || r.status !== 'in_progress') throw new HttpError(409, 'No more stops');
      if (r.stops_done >= r.stops.length) throw new HttpError(409, 'No more stops');
      r.stops_done += 1; ev(r, 'stop_reached', userActor(me, 'driver'), area(r.stops[r.stops_done - 1].address)); return view(r, 'involved', me);
    }
    if (sub === 'pickup') {
      if (r.driver_id !== me.id) throw new HttpError(404, 'Ride not found');
      if (r.kind !== 'delivery') throw new HttpError(409, 'Only deliveries use a pickup PIN');
      if (r.status !== 'arriving') throw new HttpError(409, 'Mark yourself as arrived first');
      if (!/^\d{4}$/.test(String(body.pin || ''))) throw bad('PIN must be 4 digits');
      r.tries = r.tries || 0;
      if (body.pin !== r.pins.pickup) { r.tries += 1; if (r.tries >= 5) throw new HttpError(429, 'Too many wrong PIN attempts. Try again in 10 minutes.'); throw bad(`Incorrect PIN. ${5 - r.tries} attempts left.`); }
      r.status = 'in_progress'; r.started_ms = Date.now(); ev(r, 'pickup_verified', userActor(me, 'driver'), '', true); return view(r, 'involved', me);
    }
    if (sub === 'handoff/offer') {
      if (r.driver_id !== me.id) throw new HttpError(404, 'Ride not found');
      if (!r.relay) throw new HttpError(409, 'Relay hand-off was not enabled for this delivery');
      if (r.status !== 'in_progress') throw new HttpError(409, 'The delivery must be in progress');
      if (r.handoff) throw new HttpError(409, 'A hand-off is already offered');
      if (r.legs.length > 1) throw new HttpError(409, 'This delivery was already handed off once');
      if (!String(body.meet_address || '').trim()) throw bad('Meet address is required', 'meet_address');
      r.handoff = { open: true, meet_address: body.meet_address.trim(), note: body.note || '', offered_at: iso(), offered_by_id: me.id, pin: (() => { let x; do { x = pin4(); } while (x === r.pins.pickup || x === r.pins.delivery); return x; })() };
      ev(r, 'handoff_offered', userActor(me, 'driver'), r.handoff.meet_address); return view(r, 'involved', me);
    }
    if (sub === 'handoff/cancel') {
      if (r.driver_id !== me.id) throw new HttpError(404, 'Ride not found');
      if (!r.handoff) throw new HttpError(409, 'No open hand-off');
      r.handoff = null; ev(r, 'handoff_cancelled', userActor(me, 'driver')); return view(r, 'involved', me);
    }
    if (sub === 'handoff/accept') {
      needDriver();
      if (!r.handoff || r.driver_id === me.id || isOwner || (r.pair || '') !== (me.demo_pair || '')) throw new HttpError(404, 'Ride not found');
      if (!isLive(me)) throw new HttpError(409, 'Go online to accept jobs');
      if (hasLiveJob(me)) throw new HttpError(409, 'Finish your current job first');
      if (!/^\d{4}$/.test(String(body.pin || ''))) throw bad('PIN must be 4 digits');
      r.htries = (r.htries || 0) + 1;
      if (body.pin !== r.handoff.pin) throw bad(`Incorrect PIN. ${Math.max(0, 5 - r.htries)} attempts left.`);
      const veh = me.vehicles.find((v) => tierServes(v.tier, r.tier));
      r.legs[0].status = 'handed_off'; r.legs[0].to = r.handoff.meet_address;
      r.legs.push({ seq: 2, driver_id: me.id, driver_name: me.name, status: 'active', from: r.handoff.meet_address, to: r.dropoff_address, vehicle: { ...veh } });
      r.driver_id = me.id; r.handoff = null; r.sim = null; ev(r, 'handoff_accepted', userActor(me, 'driver'), '', true); return view(r, 'involved', me);
    }
    if (sub === 'deliver') {
      if (r.driver_id !== me.id || r.kind !== 'delivery') throw new HttpError(404, 'Ride not found');
      if (r.status !== 'in_progress') throw new HttpError(409, 'The delivery is not in progress');
      if (r.leave_with === 'recipient') {
        if (!/^\d{4}$/.test(String(body.pin || ''))) throw bad('PIN must be 4 digits');
        r.dtries = (r.dtries || 0) + 1;
        if (body.pin !== r.pins.delivery) throw bad(`Incorrect PIN. ${Math.max(0, 5 - r.dtries)} attempts left.`);
      } else if (!body.photo) throw bad('A proof photo is required when leaving at the door');
      if (body.photo) {
        const mm = /^data:image\/(jpeg|png);base64,(.+)$/.exec(body.photo); if (!mm) throw bad('Photo must be a JPEG or PNG');
        const buf = Buffer.from(mm[2], 'base64'); if (buf.length > 400 * 1024) throw bad('Photo is larger than 400 KB');
        r.proof = buf; r.proofType = `image/${mm[1]}`;
      }
      complete(r, userActor(me, 'driver')); r.events[r.events.length - 1].note = body.note || ''; r.events[r.events.length - 1].verified = r.leave_with === 'recipient';
      return view(r, 'involved', me);
    }
    if (sub === 'exception') {
      if (r.driver_id !== me.id || !LIVE.includes(r.status)) throw new HttpError(409, 'No live job');
      if (String(body.reason || '').length < 3) throw bad('Describe the problem (3 to 200 characters)', 'reason');
      r.flag = body.reason; ev(r, 'exception', userActor(me, 'driver'), body.reason); return view(r, 'involved', me);
    }
    if (sub === 'pins/rotate') {
      if (!isOwner || r.kind !== 'delivery') throw new HttpError(404, 'Ride not found');
      const which = body.which || 'both';
      if (!['pickup', 'delivery', 'both'].includes(which)) throw new HttpError(400, 'Unknown scope', 'which');
      if (!OPEN.includes(r.status)) throw new HttpError(409, 'Ride already finished');
      if (which !== 'pickup' && r.leave_with === 'door' && which === 'delivery') throw new HttpError(409, 'This delivery has no delivery PIN');
      if ((which === 'pickup' || which === 'both') && r.events.some((e) => e.type === 'pickup_verified')) throw new HttpError(409, 'Pickup was already verified');
      if (which !== 'delivery') r.pins.pickup = pin4();
      if (which !== 'pickup') r.pins.delivery = pin4();
      r.tries = 0; ev(r, 'pins_rotated', userActor(me, 'rider')); return view(r, 'owner', me);
    }
    if (sub === 'custody') {
      if (!isOwner && !asDriver) throw new HttpError(404, 'Ride not found');
      return { ride_id: r.id, kind: r.kind, status: r.status, custodian_id: r.driver_id, custodian_name: r.legs.length ? r.legs[r.legs.length - 1].driver_name : '', legs: r.legs, events: r.events.map((e) => ({ ...e, ts: iso(e.ts) })) };
    }
    if (sub === 'proof') {
      if ((!isOwner && !asDriver) || !r.proof) throw new HttpError(404, 'Ride not found');
      return { __bytes: r.proof, type: r.proofType || 'image/png' };
    }
    if (sub === 'demo/advance') {
      if (!DEMO) throw new HttpError(404, 'Not found');
      if (!isOwner) throw new HttpError(404, 'Ride not found');
      if (r.status === 'requested') { simAssign(r, r.tier === 'cargo' ? SIM[1] : SIM[0]); return view(r, 'owner', me); }
      if (['accepted', 'arriving'].includes(r.status)) { r.go = r.go || Date.now(); return view(r, 'owner', me); }
      throw new HttpError(409, 'Nothing to fast-forward');
    }
    if (!isOwner && !asDriver) throw new HttpError(404, 'Ride not found');
    if (sub === 'report' && isOwner) {
      if (!['not_completed', 'ended', 'problem'].includes(body.reason)) throw new HttpError(400, 'Unknown reason', 'reason');
      if (body.reason === 'ended') { if (r.mode !== 'hourly' || r.status !== 'in_progress') throw new HttpError(409, 'Only an hourly hire in progress can be ended'); r.end_requested_at = r.end_requested_at || Date.now(); } else r.flag = body.note || 'Rider reported a problem';
      ev(r, 'reported', userActor(me, 'rider'), body.reason); return view(r, 'owner', me);
    }
    if (sub === 'extend' && isOwner) { if (r.mode !== 'hourly') throw new HttpError(409, 'Not an hourly hire'); r.duration_hours += body.hours; r.fare_estimate = r2(r.fare_estimate + r.rate * body.hours); ev(r, 'extended', userActor(me, 'rider')); return view(r, 'owner', me); }
    if (sub === 'stops' && isOwner) { if (r.stops.length >= 8) throw new HttpError(409, 'Stop limit reached'); r.stops.push({ address: body.address, lat: body.lat || 0, lng: body.lng || 0 }); r.fare_estimate = r2(r.fare_estimate + 1.5); ev(r, 'stop_added', userActor(me, 'rider')); return view(r, 'owner', me); }
    if (sub === 'rate') {
      if (r.status !== 'completed') throw new HttpError(409, 'You can rate a completed trip');
      if (r.my_rating) throw new HttpError(409, 'You already rated this ride');
      const charged = r.payment_status === 'pending' && body.tip > 0;
      r.my_rating = { stars: body.stars, tip: body.tip || 0, comment: body.comment || '', at: iso() }; if (charged) r.tip = body.tip;
      return { ok: true, stars: body.stars, tip: body.tip || 0, tip_charged: charged, comment: body.comment || '', ratee: { id: 1, rating: 4.9, rating_count: 21 } };
    }
    if (sub === 'receipt') {
      const lines = quote({ kind: r.kind, mode: r.mode, tier: r.tier, stops: r.stops.length, duration_hours: r.duration_hours, distance_miles: r.distance_miles, item_size: r.item_size || 'small', relay: r.relay }).lines;
      return { receipt_no: `RB-${String(r.id).padStart(6, '0')}`, ride_id: r.id, kind: r.kind, mode: r.mode, tier: r.tier, status: r.status, final: r.status === 'completed', issued_at: iso(), created_at: iso(r.created_ms), completed_at: r.completed_ms ? iso(r.completed_ms) : null, pickup_address: r.pickup_address, dropoff_address: r.dropoff_address, scheduled_time: r.scheduled_time, driver_name: r.legs.length ? r.legs[r.legs.length - 1].driver_name : '', leg_count: r.legs.length || 1, lines, fare_total: r.final_fare || r.fare_estimate, tip: r.tip || 0, total: (r.final_fare || r.fare_estimate) + (r.tip || 0), payment_method: r.payment_method, payment_label: r.payment_method, payment_status: r.payment_status, payment_reference: r.payment_reference || '', paid_amount: r.payment_status === 'paid' ? (r.final_fare || 0) + (r.tip || 0) : 0, demo: r.payment_reference === 'demo' };
    }
    if (sub === 'pay' && isOwner) {
      if (r.status !== 'completed') throw new HttpError(409, 'Payment is available after the trip is completed');
      if (body.method) r.payment_method = body.method;
      const amount = r2((r.final_fare || r.fare_estimate) + (r.tip || 0));
      if (r.payment_status === 'paid') return { ride_id: r.id, amount, method: r.payment_method, label: r.payment_method, payment_status: 'paid', already_paid: true, demo: false, handle: '', deeplink: '', instructions: 'Pay your driver in cash.' };
      r.payment_status = 'paid'; r.payment_reference = 'demo';
      payments.push({ id: pid++, ride_id: r.id, user: me.id, amount, method: r.payment_method, status: 'paid', reference: 'demo', created_at: iso() });
      return { ride_id: r.id, amount, method: r.payment_method, label: r.payment_method, payment_status: 'paid', demo: true, handle: '', deeplink: '', instructions: 'Demo - no money moves' };
    }
    if (sub === 'pay/confirm') return { ride_id: r.id, amount: r.final_fare, method: r.payment_method, label: r.payment_method, payment_status: 'paid' };
  }
  m = p.match(/^\/track\/([0-9a-f]{16})$/);
  if (m) {
    const r = [...rides.values()].find((x) => x.share_token === m[1]);
    if (!r) throw new HttpError(404, 'Tracking link not found');
    tick(r);
    const d = r.legs.length ? r.legs[r.legs.length - 1] : null;
    const eta = r.flag && OPEN.includes(r.status) ? 'Delivery issue reported' : { requested: 'Waiting for a driver', accepted: 'Driver assigned', arriving: 'Driver arriving at pickup', in_progress: 'In transit - about 9 min left', completed: r.kind === 'delivery' ? 'Delivered' : 'Completed', cancelled: 'Cancelled' }[r.status];
    return { kind: r.kind, milestone: milestoneKey(r), milestones: milestones(r), status: r.status, eta_text: eta, driver_first_name: d ? d.driver_name.split(' ')[0] : null, vehicle_summary: d && d.vehicle ? `${d.vehicle.color} ${d.vehicle.make} ${d.vehicle.model}` : null, pickup_area: area(r.pickup_address), dropoff_area: area(r.dropoff_address), scheduled_for: r.scheduled_at_ms ? iso(r.scheduled_at_ms) : null, flagged: !!r.flag, leg: d ? d.seq : null, legs_total: r.relay ? 2 : 1, updated_at: iso() };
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
        const out = route(req.method, url, body, user, raw);
        if (out && out.__bytes) { res.writeHead(200, { 'Content-Type': out.type, 'Cache-Control': 'private, no-store' }); res.end(out.__bytes); return; }
        const status = out && out.status_code ? out.status_code : 200;
        if (out && out.status_code) delete out.status_code;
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
}).listen(PORT, '127.0.0.1', () => console.log(`mock (full contract) + dist on http://127.0.0.1:${PORT}`));
