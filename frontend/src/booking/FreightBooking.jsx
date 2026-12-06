import { useState, useMemo } from 'react';
import * as api from '../api/client';
import { useHealth } from '../health';
import { MapView, Segmented, Stepper, Toggle, Field, FareBreakdown, Spinner } from '../components/shared';
import {
  PlaceField, StopsEditor, SchedulePicker, DistanceField, PreferenceChips, PayMethodPicker, useQuote, validateSchedule, scheduleToIso,
} from '../components/booking';
import { SizePicker } from './parts';
import { LOADS, ACCEPTABLE_USE } from './constants';
import useBookingCommon from './useBookingCommon';
import { DEFAULT_CENTER } from '../places';
import { formatMoney, DEMO_COPY } from '../format';
import { TruckIcon, PackageIcon } from '../icons';

const EMPTY = { address: '', lat: null, lng: null };
const PHONE_OK = /^[0-9+()\-. ]{0,24}$/;

// Freight booking: a cargo van by the trip or by the hour. No passengers.
export default function FreightBooking({ onBooked, toast }) {
  const { demo } = useHealth();
  const { methodList, recent, payMethod, setPayChoice } = useBookingCommon();
  const [mode, setMode] = useState('dropoff');
  const [pickup, setPickup] = useState(EMPTY);
  const [dropoff, setDropoff] = useState(EMPTY);
  const [stops, setStops] = useState([]);
  const [miles, setMiles] = useState(4.5);
  const [hours, setHours] = useState(2);
  const [when, setWhen] = useState('');
  const [load, setLoad] = useState('');
  const [size, setSize] = useState('medium');
  const [prefs, setPrefs] = useState([]);
  const [notes, setNotes] = useState('');
  const [site, setSite] = useState({ name: '', phone: '' });
  const [sharePhone, setSharePhone] = useState(true);
  const [submitting, setSubmitting] = useState(false);

  const hourly = mode === 'hourly';
  const filledStops = stops.filter((s) => s.address.trim());
  const pickupKnown = pickup.lat != null;
  const byCoords = !hourly && pickupKnown && dropoff.lat != null;
  const distanceOk = hourly || byCoords || (Number(miles) >= 0.5 && Number(miles) <= 500);

  const payload = useMemo(() => {
    const base = { kind: 'freight', mode, tier: 'cargo', stops: filledStops.length };
    if (hourly) base.duration_hours = hours;
    else if (byCoords) Object.assign(base, { pickup_lat: pickup.lat, pickup_lng: pickup.lng, dropoff_lat: dropoff.lat, dropoff_lng: dropoff.lng });
    else base.distance_miles = Number(miles);
    return base;
  }, [mode, hourly, hours, byCoords, pickup.lat, pickup.lng, dropoff.lat, dropoff.lng, miles, filledStops.length]);
  const { quote, error: quoteError } = useQuote(payload, distanceOk);

  const scheduleError = when ? validateSchedule(when) : '';
  const problems = [];
  if (!pickup.address.trim()) problems.push('Add a pickup address.');
  if (!hourly && !dropoff.address.trim()) problems.push('Add a drop-off address.');
  if (!distanceOk) problems.push('Enter an estimated distance between 0.5 and 500 miles.');
  if (!PHONE_OK.test(site.phone)) problems.push('The contact phone can only use digits and + ( ) - . characters.');
  if (scheduleError) problems.push(scheduleError);
  if (quoteError) problems.push(quoteError);
  if (!quote && !quoteError && distanceOk) problems.push('Working out your price...');

  const submit = async () => {
    if (problems.length) { toast(problems[0], 'error'); return; }
    setSubmitting(true);
    try {
      const body = {
        kind: 'freight', mode, tier: 'cargo', pickup_address: pickup.address.trim(),
        stops: filledStops.map((s) => ({ address: s.address.trim(), ...(s.lat != null ? { lat: s.lat, lng: s.lng } : {}) })),
        item_size: size, preferences: prefs, notes: notes.trim(), payment_method: payMethod, share_phone: sharePhone,
        scheduled_time: when ? scheduleToIso(when) : '',
      };
      if (load.trim()) body.item_desc = load.trim();
      if (site.name.trim()) body.recipient_name = site.name.trim();
      if (site.phone.trim()) body.recipient_phone = site.phone.trim();
      if (pickupKnown) Object.assign(body, { pickup_lat: pickup.lat, pickup_lng: pickup.lng });
      if (hourly) body.duration_hours = hours;
      else {
        body.dropoff_address = dropoff.address.trim();
        if (dropoff.lat != null) Object.assign(body, { dropoff_lat: dropoff.lat, dropoff_lng: dropoff.lng });
        if (!byCoords) body.distance_miles = Number(miles);
      }
      const ride = await api.createRide(body);
      toast(when ? 'Freight job scheduled. We will look for a cargo van.' : 'Freight requested. Finding a cargo van...', 'success');
      onBooked(ride);
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div>
      <MapView center={DEFAULT_CENTER} pickup={pickupKnown ? pickup : undefined}
        dropoff={!hourly && dropoff.address.trim() ? { lat: dropoff.lat, lng: dropoff.lng } : null}
        stops={filledStops.map((s) => ({ lat: s.lat, lng: s.lng }))} badge="Cargo van" />

      <div className="mt16" />
      <Segmented label="Freight type" value={mode} onChange={setMode}
        options={[{ value: 'dropoff', label: 'Single trip' }, { value: 'hourly', label: 'Hire by the hour' }]} />

      <div className="card">
        <div className="card-title">Where</div>
        <PlaceField label="Pickup address" value={pickup} onChange={setPickup} placeholder="Where is the load?" recent={recent} locate
          hint="Type an address, pick a place, or use your location." />
        {!hourly && (
          <PlaceField label="Drop-off address" value={dropoff} onChange={setDropoff} placeholder="Where is it going?" recent={recent}
            hint="Pick two places from the list and the distance is worked out for you." />
        )}
        {!hourly && <DistanceField coordinates={byCoords} serverMiles={quote?.distance_source === 'coordinates' ? quote.distance_miles : null} miles={miles} onMiles={setMiles} />}
        <div className="label">{hourly ? 'Stops during your hire' : 'Stops on the way'} (+$1.50 each, up to 8)</div>
        <StopsEditor stops={stops} onChange={setStops} recent={recent} />
      </div>

      <div className="card">
        <div className="card-title">When</div>
        <SchedulePicker value={when} onChange={setWhen} />
        {hourly && (
          <div className="field" style={{ marginTop: 6 }}>
            <div className="label">How long do you need the van?</div>
            <Stepper label="hire hours" value={hours} onChange={setHours} min={1} max={24} step={0.5} unit={hours === 1 ? 'hour' : 'hours'} />
            <p className="muted small mt8">
              You pay for the time used, rounded up to the next half hour (minimum 1 hour), never more than the hours you book. Add hours or stops later.
            </p>
          </div>
        )}
      </div>

      <div className="card">
        <div className="card-title">The load</div>
        <Field label="What is being moved? (optional)" value={load} maxLength={120} onChange={(e) => setLoad(e.target.value)} placeholder="Sofa and two boxes, shop stock" autoComplete="off" />
        <div className="label">Load size</div>
        <SizePicker options={LOADS} value={size} onChange={setSize} label="Load size" fees={false} />
        <div className="mt12" />
        <div className="label">Handling (optional)</div>
        <PreferenceChips kind="freight" selected={prefs} onChange={setPrefs} />
        <p className="muted small mt8"><PackageIcon style={{ width: 14, height: 14, verticalAlign: 'text-bottom' }} /> {ACCEPTABLE_USE}</p>
      </div>

      <div className="card">
        <div className="card-title">On-site contact and notes</div>
        <Field label="Contact at drop-off (optional)" value={site.name} maxLength={60} onChange={(e) => setSite((s) => ({ ...s, name: e.target.value }))} autoComplete="off" />
        <Field label="Contact phone (optional)" type="tel" value={site.phone} maxLength={24} onChange={(e) => setSite((s) => ({ ...s, phone: e.target.value }))} autoComplete="off"
          hint="Only your driver sees it, while the job is live." />
        <Field as="textarea" label="Notes for your driver (optional)" value={notes} maxLength={300} onChange={(e) => setNotes(e.target.value)}
          placeholder="Loading dock at the back, call on arrival" hint={`${notes.length}/300`} />
        <Toggle checked={sharePhone} onChange={setSharePhone} label="Share my phone with the driver" hint="Only while the job is live." />
        <p className="banner info mt8" role="status"><TruckIcon />Cargo van only. Freight jobs carry no passengers.</p>
      </div>

      <div className="card">
        <div className="card-title">Payment method</div>
        <PayMethodPicker methods={methodList} value={payMethod} onChange={setPayChoice} />
        {demo && <p className="demo-note mt8"><b>Demo - no money moves.</b> Non-cash methods are simulated.</p>}
      </div>

      <div className="card">
        <div className="card-title">Review</div>
        {quote ? (
          <FareBreakdown lines={quote.lines} total={quote.total} label={hourly ? 'Maximum total' : 'Estimated total'}
            note={hourly ? 'The most this hire can cost. You are billed for time used.' : 'Estimated fare. The price shown is the price billed.'} />
        ) : (
          <p className="muted">{quoteError || 'Add your freight details to see the price.'}</p>
        )}
        {demo && <p className="demo-note mt8"><b>{DEMO_COPY}</b></p>}
      </div>

      <div className="sticky-bar">
        <div className="bar-row">
          <div className="bar-total">{hourly ? 'Maximum' : 'Estimate'}<b className="money">{quote ? formatMoney(quote.total) : '--'}</b></div>
          <button type="button" className="btn btn-primary" onClick={submit} disabled={submitting || problems.length > 0}>
            {submitting ? <Spinner label="Requesting" /> : (<><TruckIcon style={{ width: 18, height: 18 }} />{when ? 'Schedule' : 'Request'} {hourly ? 'hire' : 'freight'}</>)}
          </button>
        </div>
        {problems.length > 0 && <p className="bar-hint" role="status">{problems[0]}</p>}
      </div>
    </div>
  );
}
