import { useState, useEffect, useMemo } from 'react';
import * as api from '../api/client';
import { useAuth } from '../auth';
import { useHealth } from '../health';
import { MapView, Segmented, Stepper, Toggle, Field, FareBreakdown, Spinner, Collapsible } from './shared';
import {
  PlaceField, StopsEditor, SchedulePicker, DistanceField, PreferenceChips, PayMethodPicker, FindCar,
  useQuoteSet, validateSchedule, scheduleToIso,
} from './booking';
import { DEFAULT_CENTER } from '../places';
import { loadPrefs, savePrefs, prefLabel } from '../prefs';
import { payLabel } from '../payments';
import { formatMoney, DEMO_COPY } from '../format';
import { CarIcon, UsersIcon, CrownIcon, PinIcon } from '../icons';

const TIERS = [
  { key: 'standard', name: 'Standard', desc: 'Everyday rides, up to 3 passengers', cap: 3, Icon: CarIcon },
  { key: 'xl', name: 'XL', desc: 'Extra room, up to 5 passengers', cap: 5, Icon: UsersIcon },
  { key: 'lux', name: 'Lux', desc: 'Premium cars, up to 3 passengers', cap: 3, Icon: CrownIcon },
];
const EMPTY = { address: '', lat: null, lng: null };

export default function BookingFlow({ onBooked, toast }) {
  const { user } = useAuth();
  const { demo } = useHealth();
  const [mode, setMode] = useState('dropoff');
  const [pickup, setPickup] = useState(EMPTY);
  const [dropoff, setDropoff] = useState(EMPTY);
  const [stops, setStops] = useState([]);
  const [miles, setMiles] = useState(4.5);
  const [hours, setHours] = useState(2);
  const [when, setWhen] = useState('');
  const [tier, setTier] = useState('standard');
  const [preferred, setPreferred] = useState(null);
  const [passengers, setPassengers] = useState(1);
  const [prefs, setPrefsState] = useState(() => loadPrefs('ride'));
  const [notes, setNotes] = useState('');
  const [consent, setConsent] = useState(false);
  const [sharePhone, setSharePhone] = useState(true);
  const [contact, setContact] = useState({ name: '', phone: '' });
  const [payChoice, setPayChoice] = useState(null);
  const [methods, setMethods] = useState(null);
  const [drivers, setDrivers] = useState([]);
  const [driversLoaded, setDriversLoaded] = useState(false);
  const [recent, setRecent] = useState([]);
  const [submitting, setSubmitting] = useState(false);

  const setPrefs = (list) => { setPrefsState(list); savePrefs(list); };
  const hourly = mode === 'hourly';
  const filledStops = stops.filter((s) => s.address.trim());
  const pickupKnown = pickup.lat != null;
  const byCoords = !hourly && pickupKnown && dropoff.lat != null;
  const cap = TIERS.find((t) => t.key === tier).cap;
  const pax = Math.min(passengers, cap);

  // Payment methods and recent addresses, once.
  useEffect(() => {
    api.paymentMethods().then(setMethods).catch(() => setMethods([]));
    api.myRides({ limit: 40 }).then((rides) => {
      const seen = [];
      rides.forEach((r) => [r.pickup_address, r.dropoff_address].forEach((a) => {
        if (a && !seen.includes(a) && seen.length < 5) seen.push(a);
      }));
      setRecent(seen);
    }).catch(() => {});
  }, []);

  const methodList = useMemo(() => methods || [], [methods]);
  const defaultPay = useMemo(() => {
    const d = user?.default_payment_method;
    const info = methodList.find((m) => m.method === d);
    return info && info.selectable ? d : 'cash';
  }, [user, methodList]);
  const payMethod = payChoice || defaultPay;

  // Nearby cars around the pickup (or the default centre), refreshed while the tab is visible.
  const qLat = pickupKnown ? pickup.lat : DEFAULT_CENTER.lat;
  const qLng = pickupKnown ? pickup.lng : DEFAULT_CENTER.lng;
  useEffect(() => {
    let alive = true;
    const load = () => {
      if (document.hidden) return;
      api.nearbyDrivers(qLat, qLng)
        .then((list) => { if (alive) { setDrivers(list.filter((d) => d.vehicle?.tier !== 'cargo')); setDriversLoaded(true); } })
        .catch(() => { if (alive) setDriversLoaded(true); });
    };
    load();
    const t = setInterval(load, 30000);
    return () => { alive = false; clearInterval(t); };
  }, [qLat, qLng]);

  const pickDriver = (d) => {
    setPreferred(d);
    if (d?.vehicle?.tier) setTier(d.vehicle.tier);
  };

  // Live prices for every tier (the chosen driver's tier carries preferred_driver_id).
  const distanceOk = hourly || byCoords || (Number(miles) >= 0.5 && Number(miles) <= 500);
  const payloads = useMemo(() => {
    const base = { kind: 'ride', mode, stops: filledStops.length };
    if (hourly) base.duration_hours = hours;
    else if (byCoords) Object.assign(base, { pickup_lat: pickup.lat, pickup_lng: pickup.lng, dropoff_lat: dropoff.lat, dropoff_lng: dropoff.lng });
    else base.distance_miles = Number(miles);
    const out = {};
    TIERS.forEach((t) => {
      if (preferred && t.key !== preferred.vehicle?.tier) return;
      out[t.key] = { ...base, tier: t.key, ...(preferred ? { preferred_driver_id: preferred.id } : {}) };
    });
    return out;
  }, [mode, hourly, hours, byCoords, pickup.lat, pickup.lng, dropoff.lat, dropoff.lng, miles, filledStops.length, preferred]);
  const results = useQuoteSet(payloads, distanceOk);
  const current = results[tier];
  const quote = current?.quote || null;
  const quoteError = current?.error || '';

  const scheduleError = when ? validateSchedule(when) : '';
  // Each problem knows which part of the form fixes it, so the hint under the Request button can take you there.
  const problems = [];
  if (!pickup.address.trim()) problems.push({ text: 'Add a pickup address.', at: 'bk-where' });
  if (!hourly && !dropoff.address.trim()) problems.push({ text: 'Add a destination.', at: 'bk-where' });
  if (!distanceOk) problems.push({ text: 'Enter an estimated distance between 0.5 and 500 miles.', at: 'bk-where' });
  if (scheduleError) problems.push({ text: scheduleError, at: 'bk-when' });
  if (!consent) problems.push({ text: 'Please confirm the consent line to continue.', at: 'bk-consent' });
  if (quoteError) problems.push({ text: quoteError, at: 'bk-review' });
  if (!quote && !quoteError && distanceOk) problems.push({ text: 'Working out your price...', at: 'bk-review' });

  const goTo = (id) => {
    const el = document.getElementById(id);
    if (!el) return;
    const calm = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    el.scrollIntoView({ behavior: calm ? 'auto' : 'smooth', block: 'center' });
    el.querySelector('input:not([type="hidden"]), textarea, select, button')?.focus({ preventScroll: true });
  };

  const submit = async () => {
    if (problems.length) { toast(problems[0].text, 'error'); goTo(problems[0].at); return; }
    setSubmitting(true);
    try {
      const body = {
        kind: 'ride', mode, tier,
        pickup_address: pickup.address.trim(),
        stops: filledStops.map((s) => ({ address: s.address.trim(), ...(s.lat != null ? { lat: s.lat, lng: s.lng } : {}) })),
        preferences: prefs, passengers: pax, notes: notes.trim(),
        payment_method: payMethod, consent: true, share_phone: sharePhone,
        scheduled_time: when ? scheduleToIso(when) : '',
      };
      if (pickupKnown) Object.assign(body, { pickup_lat: pickup.lat, pickup_lng: pickup.lng });
      if (hourly) body.duration_hours = hours;
      else {
        body.dropoff_address = dropoff.address.trim();
        if (dropoff.lat != null) Object.assign(body, { dropoff_lat: dropoff.lat, dropoff_lng: dropoff.lng });
        if (!byCoords) body.distance_miles = Number(miles);
      }
      if (contact.name.trim()) body.share_contact_name = contact.name.trim();
      if (contact.phone.trim()) body.share_contact_phone = contact.phone.trim();
      if (preferred) body.preferred_driver_id = preferred.id;
      const ride = await api.createRide(body);
      toast(when ? 'Trip scheduled. We will look for a driver.' : 'Ride requested. Finding your driver...', 'success');
      onBooked(ride);
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const mapDropoff = !hourly && dropoff.address.trim() ? { lat: dropoff.lat, lng: dropoff.lng } : null;
  const mapStops = filledStops.map((s) => ({ lat: s.lat, lng: s.lng }));

  const prefSummary = prefs.length ? `${prefs.length} chosen` : 'None';
  const shareSummary = `${sharePhone ? 'Phone shared' : 'Phone private'}${contact.name.trim() ? `, contact ${contact.name.trim().split(' ')[0]}` : ''}`;
  const carSummary = preferred ? `${preferred.name}'s car` : `${drivers.length} nearby`;

  return (
    <div>
      <Segmented label="Trip type" value={mode} onChange={setMode}
        options={[{ value: 'dropoff', label: 'Single trip' }, { value: 'hourly', label: 'Hire by the hour' }]} />

      <div className="card" id="bk-where">
        <div className="card-title">Where</div>
        <PlaceField label="Pickup" value={pickup} onChange={setPickup} placeholder="Street address or pick a place" recent={recent} locate
          hint="Type an address, pick a place, or use your location." />
        {!hourly && (
          <PlaceField label="Destination" value={dropoff} onChange={setDropoff} placeholder="Where are you going?" recent={recent}
            hint="Pick two places from the list and the distance is worked out for you." />
        )}
        {!hourly && <DistanceField coordinates={byCoords} serverMiles={quote?.distance_source === 'coordinates' ? quote.distance_miles : null} miles={miles} onMiles={setMiles} />}
        <div className="label">{hourly ? 'Stops during your hire' : 'Stops on the way'} (+$1.50 each, up to 8)</div>
        <StopsEditor stops={stops} onChange={setStops} recent={recent} />
      </div>

      <div className="card" id="bk-when">
        <div className="card-title">When</div>
        <SchedulePicker value={when} onChange={setWhen} />
        {hourly && (
          <div className="field" style={{ marginTop: 6 }}>
            <div className="label">How long do you need the driver?</div>
            <Stepper label="hire hours" value={hours} onChange={setHours} min={1} max={24} step={0.5} unit={hours === 1 ? 'hour' : 'hours'} />
            <p className="muted small mt8">
              You pay for the time used, rounded up to the next half hour (minimum 1 hour), never more than the hours you book. Add hours or stops later.
            </p>
          </div>
        )}
      </div>

      <MapView center={DEFAULT_CENTER} pickup={pickupKnown ? pickup : undefined} dropoff={mapDropoff} stops={mapStops} compact
        drivers={drivers} selectedDriverId={preferred?.id} badge={`${drivers.length} car${drivers.length === 1 ? '' : 's'} nearby`} />
      <div className="mt16" />

      <Collapsible title="Find a car (optional)" summary={carSummary} open={!!preferred}>
        <FindCar drivers={drivers} loading={!driversLoaded} selectedId={preferred?.id} onSelect={pickDriver} hourly={hourly} demo={demo} />
      </Collapsible>

      <div className="card">
        <div className="card-title">Choose your ride</div>
        <div className="tier-row">
          {TIERS.map(({ key, name, desc, Icon }) => {
            const r = results[key];
            const locked = !!preferred && preferred.vehicle?.tier !== key;
            return (
              <button key={key} type="button" className="tier-opt" aria-pressed={tier === key} disabled={locked} onClick={() => setTier(key)}>
                <span className="tier-ico"><Icon /></span>
                <span><span className="tier-name">{name}</span><br /><span className="tier-desc">{locked ? 'Set by your chosen car' : desc}</span></span>
                <span className="tier-price">
                  {r?.quote ? formatMoney(r.quote.total) : (r?.error ? 'n/a' : '...')}
                  <small>{hourly ? `max, ${hours} h` : 'estimate'}</small>
                </span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="card">
        <div className="row-between">
          <div><div className="pay-name">Passengers</div><div className="pay-sub">Up to {cap} for {TIERS.find((t) => t.key === tier).name}</div></div>
          <Stepper label="passengers" value={pax} onChange={setPassengers} min={1} max={cap} />
        </div>
      </div>

      <Collapsible title="Ride preferences and notes" summary={prefs.length ? prefs.slice(0, 2).map(prefLabel).join(', ') + (prefs.length > 2 ? ` +${prefs.length - 2}` : '') : prefSummary}>
        <PreferenceChips kind="ride" selected={prefs} onChange={setPrefs} />
        <div className="mt12" />
        <Field as="textarea" label="Notes for your driver (optional)" value={notes} maxLength={300} onChange={(e) => setNotes(e.target.value)}
          placeholder="Gate code, where to meet, anything helpful" hint={`${notes.length}/300`} />
      </Collapsible>

      <Collapsible title="Phone and trusted contact" summary={shareSummary}>
        <Toggle checked={sharePhone} onChange={setSharePhone} label="Share my phone with my driver" hint="Only once your driver has arrived, and only while the trip is live." />
        <div className="divider" />
        <div className="label">Trusted contact (optional)</div>
        <Field label="Contact name" value={contact.name} maxLength={60} onChange={(e) => setContact((c) => ({ ...c, name: e.target.value }))} autoComplete="off" />
        <Field label="Contact phone" type="tel" value={contact.phone} maxLength={24} onChange={(e) => setContact((c) => ({ ...c, phone: e.target.value }))} autoComplete="off"
          hint="Your driver can see this once they have arrived. We never contact them. Once your trip is under way, use Share your trip to send them your tracking link." />
      </Collapsible>

      <Collapsible title="Payment method" summary={payLabel(payMethod)}>
        <PayMethodPicker methods={methodList} value={payMethod} onChange={setPayChoice} />
        {demo && <p className="demo-note mt8"><b>Demo - no money moves.</b> Non-cash methods are simulated.</p>}
      </Collapsible>

      <div className="card" id="bk-review">
        <div className="card-title">Review</div>
        {quote ? (
          <FareBreakdown lines={quote.lines} total={quote.total} label={hourly ? 'Maximum total' : 'Estimated total'}
            note={hourly ? 'The most this hire can cost. You are billed for time used.' : 'Estimated fare. The price shown is the price billed.'} />
        ) : (
          <p className="muted">{quoteError || 'Add your trip details to see the price.'}</p>
        )}
        {demo && <p className="demo-note mt8"><b>{DEMO_COPY}</b></p>}
        <div className="divider" />
        <div id="bk-consent">
          <label className="check-row">
            <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />
            <span>
              <b>I agree to share my trip status with my driver.</b><br />
              <span className="muted small">Your driver sees your trip status and, once they have arrived and if you allow it, your phone number while the trip is live.</span>
            </span>
          </label>
        </div>
      </div>

      <div className="sticky-bar">
        <div className="bar-row">
          <div className="bar-total">{hourly ? 'Maximum' : 'Estimate'}<b className="money">{quote ? formatMoney(quote.total) : '--'}</b></div>
          <button type="button" className="btn btn-primary" onClick={submit} disabled={submitting || problems.length > 0}>
            {submitting ? <Spinner label="Requesting" /> : (<><PinIcon style={{ width: 18, height: 18 }} />{when ? 'Schedule ' : 'Request '}{hourly ? 'hire' : 'ride'}</>)}
          </button>
        </div>
        {problems.length > 0 && (
          <button type="button" className="bar-hint" role="status" onClick={() => goTo(problems[0].at)}>{problems[0].text}<span className="bar-hint-go"> Fix it</span></button>
        )}
      </div>
    </div>
  );
}
