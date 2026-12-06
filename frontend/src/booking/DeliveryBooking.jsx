import { useState, useMemo } from 'react';
import * as api from '../api/client';
import { useHealth } from '../health';
import { MapView, Toggle, Field, FareBreakdown, Spinner } from '../components/shared';
import {
  PlaceField, SchedulePicker, DistanceField, PreferenceChips, PayMethodPicker, useQuoteSet, validateSchedule, scheduleToIso,
} from '../components/booking';
import { SizePicker, LeaveWithPicker } from './parts';
import { SIZES, ACCEPTABLE_USE } from './constants';
import useBookingCommon from './useBookingCommon';
import { DEFAULT_CENTER } from '../places';
import { formatMoney, DEMO_COPY } from '../format';
import { CarIcon, TruckIcon, PackageIcon, LockIcon, UsersIcon } from '../icons';

const EMPTY = { address: '', lat: null, lng: null };
const PHONE_OK = /^[0-9+()\-. ]{0,24}$/;
const TIERS = [
  { key: 'standard', name: 'Car', desc: 'Bags, parcels and small boxes', Icon: CarIcon },
  { key: 'cargo', name: 'Cargo van', desc: 'Bulky or heavy items', Icon: TruckIcon },
];

// Delivery booking: send an object with a PIN handover, an optional relay hand-off, proof of delivery and a tracking link.
export default function DeliveryBooking({ onBooked, toast }) {
  const { demo } = useHealth();
  const { methodList, recent, payMethod, setPayChoice } = useBookingCommon();
  const [pickup, setPickup] = useState(EMPTY);
  const [dropoff, setDropoff] = useState(EMPTY);
  const [miles, setMiles] = useState(4.5);
  const [when, setWhen] = useState('');
  const [tier, setTier] = useState('standard');
  const [item, setItem] = useState('');
  const [size, setSize] = useState('small');
  const [prefs, setPrefs] = useState([]);
  const [recipient, setRecipient] = useState({ name: '', phone: '' });
  const [instructions, setInstructions] = useState('');
  const [leaveWith, setLeaveWith] = useState('recipient');
  const [relay, setRelay] = useState(false);
  const [sharePhone, setSharePhone] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  const pickupKnown = pickup.lat != null;
  const byCoords = pickupKnown && dropoff.lat != null;
  const distanceOk = byCoords || (Number(miles) >= 0.5 && Number(miles) <= 500);

  const payloads = useMemo(() => {
    const base = { kind: 'delivery', mode: 'dropoff', item_size: size, relay };
    if (byCoords) Object.assign(base, { pickup_lat: pickup.lat, pickup_lng: pickup.lng, dropoff_lat: dropoff.lat, dropoff_lng: dropoff.lng });
    else base.distance_miles = Number(miles);
    const out = {};
    TIERS.forEach((t) => { out[t.key] = { ...base, tier: t.key }; });
    return out;
  }, [size, relay, byCoords, pickup.lat, pickup.lng, dropoff.lat, dropoff.lng, miles]);
  const results = useQuoteSet(payloads, distanceOk);
  const current = results[tier];
  const quote = current?.quote || null;
  const quoteError = current?.error || '';

  const scheduleError = when ? validateSchedule(when) : '';
  const problems = [];
  if (!pickup.address.trim()) problems.push('Add a pickup address.');
  if (!dropoff.address.trim()) problems.push('Add a drop-off address.');
  if (!distanceOk) problems.push('Enter an estimated distance between 0.5 and 500 miles.');
  if (!item.trim()) problems.push('Describe the item you are sending.');
  if (!recipient.name.trim()) problems.push('Add the recipient name.');
  if (!PHONE_OK.test(recipient.phone)) problems.push('The recipient phone can only use digits and + ( ) - . characters.');
  if (scheduleError) problems.push(scheduleError);
  if (quoteError) problems.push(quoteError);
  if (!quote && !quoteError && distanceOk) problems.push('Working out your price...');

  const submit = async () => {
    if (problems.length) { toast(problems[0], 'error'); return; }
    setSubmitting(true);
    try {
      const body = {
        kind: 'delivery', mode: 'dropoff', tier,
        pickup_address: pickup.address.trim(), dropoff_address: dropoff.address.trim(),
        item_desc: item.trim(), item_size: size, recipient_name: recipient.name.trim(),
        leave_with: leaveWith, relay, preferences: prefs, payment_method: payMethod, share_phone: sharePhone,
        scheduled_time: when ? scheduleToIso(when) : '',
      };
      if (recipient.phone.trim()) body.recipient_phone = recipient.phone.trim();
      if (instructions.trim()) body.handoff_instructions = instructions.trim();
      if (pickupKnown) Object.assign(body, { pickup_lat: pickup.lat, pickup_lng: pickup.lng });
      if (dropoff.lat != null) Object.assign(body, { dropoff_lat: dropoff.lat, dropoff_lng: dropoff.lng });
      if (!byCoords) body.distance_miles = Number(miles);
      const ride = await api.createRide(body);
      toast(when ? 'Delivery scheduled. We will look for a driver.' : 'Delivery requested. Finding a driver...', 'success');
      onBooked(ride);
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      setSubmitting(false);
    }
  };

  const fee = SIZES.find((s) => s.key === size)?.fee || 0;

  return (
    <div>
      <MapView center={DEFAULT_CENTER} pickup={pickupKnown ? pickup : undefined} dropoff={dropoff.address.trim() ? { lat: dropoff.lat, lng: dropoff.lng } : null}
        relay={relay} badge="Delivery" />

      <div className="card mt16">
        <div className="card-title">Where</div>
        <PlaceField label="Pickup address" value={pickup} onChange={setPickup} placeholder="Where should the driver collect it?" recent={recent} locate
          hint="Type an address, pick a place, or use your location." />
        <PlaceField label="Drop-off address" value={dropoff} onChange={setDropoff} placeholder="Where is it going?" recent={recent}
          hint="Pick two places from the list and the distance is worked out for you." />
        <DistanceField coordinates={byCoords} serverMiles={quote?.distance_source === 'coordinates' ? quote.distance_miles : null} miles={miles} onMiles={setMiles} />
      </div>

      <div className="card">
        <div className="card-title">When</div>
        <SchedulePicker value={when} onChange={setWhen} />
      </div>

      <div className="card">
        <div className="card-title">What are you sending?</div>
        <Field label="Item" value={item} maxLength={120} onChange={(e) => setItem(e.target.value)} placeholder="Box of ceramics, laptop, documents" autoComplete="off" />
        <div className="label">Size</div>
        <SizePicker options={SIZES} value={size} onChange={setSize} label="Item size" />
        <div className="mt12" />
        <div className="label">Handling (optional)</div>
        <PreferenceChips kind="delivery" selected={prefs} onChange={setPrefs} />
        <p className="muted small mt8"><PackageIcon style={{ width: 14, height: 14, verticalAlign: 'text-bottom' }} /> {ACCEPTABLE_USE}</p>
      </div>

      <div className="card">
        <div className="card-title">Recipient and handover</div>
        <Field label="Recipient name" value={recipient.name} maxLength={60} onChange={(e) => setRecipient((r) => ({ ...r, name: e.target.value }))} autoComplete="off" />
        <Field label="Recipient phone (optional)" type="tel" value={recipient.phone} maxLength={24} onChange={(e) => setRecipient((r) => ({ ...r, phone: e.target.value }))} autoComplete="off"
          hint="Only your driver sees it, while the delivery is live." />
        <Field as="textarea" label="Handoff instructions (optional)" value={instructions} maxLength={200} onChange={(e) => setInstructions(e.target.value)}
          placeholder="Ring twice, ask for the front desk" hint={`${instructions.length}/200`} />
        <div className="label">At drop-off</div>
        <LeaveWithPicker value={leaveWith} onChange={setLeaveWith} />
        <p className="muted small mt8">
          <LockIcon style={{ width: 14, height: 14, verticalAlign: 'text-bottom' }} />{' '}
          {leaveWith === 'recipient'
            ? 'You get two PINs after booking: a pickup PIN for the driver and a delivery PIN for the recipient.'
            : 'You get one PIN after booking, for pickup. At the door the driver takes a proof photo instead of a delivery PIN.'}
        </p>
      </div>

      <div className="card">
        <div className="card-title">Vehicle and relay</div>
        <div className="tier-row">
          {TIERS.map(({ key, name, desc, Icon }) => {
            const r = results[key];
            return (
              <button key={key} type="button" className="tier-opt" aria-pressed={tier === key} onClick={() => setTier(key)}>
                <span className="tier-ico"><Icon /></span>
                <span><span className="tier-name">{name}</span><br /><span className="tier-desc">{desc}</span></span>
                <span className="tier-price">{r?.quote ? formatMoney(r.quote.total) : (r?.error ? 'n/a' : '...')}<small>estimate</small></span>
              </button>
            );
          })}
        </div>
        <div className="divider" />
        <Toggle checked={relay} onChange={setRelay} label="Allow one relay hand-off between drivers"
          hint={`A second driver may take over at a meet point and finish the trip. Each driver confirms custody with a PIN. +${formatMoney(2)}.`} />
        {relay && <p className="banner info mt8" role="status"><UsersIcon />One hand-off at most. Your tracking page shows the meet point and the chain of custody.</p>}
        <div className="divider" />
        <Toggle checked={sharePhone} onChange={setSharePhone} label="Share my phone with the driver" hint="Only while the delivery is live. Off by default." />
      </div>

      <div className="card">
        <div className="card-title">Payment method</div>
        <PayMethodPicker methods={methodList} value={payMethod} onChange={setPayChoice} />
        {demo && <p className="demo-note mt8"><b>Demo - no money moves.</b> Non-cash methods are simulated.</p>}
      </div>

      <div className="card">
        <div className="card-title">Review</div>
        {quote ? (
          <FareBreakdown lines={quote.lines} total={quote.total} label="Estimated total" note="Estimated fare. The price shown is the price billed." />
        ) : (
          <p className="muted">{quoteError || 'Add your delivery details to see the price.'}</p>
        )}
        {fee > 0 && <p className="muted small mt8">Includes a {formatMoney(fee)} fee for a {size} item.</p>}
        {demo && <p className="demo-note mt8"><b>{DEMO_COPY}</b></p>}
      </div>

      <div className="sticky-bar">
        <div className="bar-row">
          <div className="bar-total">Estimate<b className="money">{quote ? formatMoney(quote.total) : '--'}</b></div>
          <button type="button" className="btn btn-primary" onClick={submit} disabled={submitting || problems.length > 0}>
            {submitting ? <Spinner label="Requesting" /> : (<><PackageIcon style={{ width: 18, height: 18 }} />{when ? 'Schedule' : 'Request'} delivery</>)}
          </button>
        </div>
        {problems.length > 0 && <p className="bar-hint" role="status">{problems[0]}</p>}
      </div>
    </div>
  );
}
