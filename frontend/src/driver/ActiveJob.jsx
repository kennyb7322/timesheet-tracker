import { useState } from 'react';
import * as api from '../api/client';
import {
  MapView, KindBadge, StatusBadge, ScheduledBadge, RelayBadge, CustodyTimeline, ConfirmSheet, Spinner, useNow,
} from '../components/shared';
import HireClock from '../components/tracking/HireClock';
import PinEntry from './PinEntry';
import { HandoffOfferSheet, DeliverSheet, ExceptionSheet } from './JobSheets';
import { fareOf, nameOf, telHref } from './util';
import { prefLabel } from '../prefs';
import { tierLabel, formatDateTime, formatMoney, formatHours } from '../format';
import { CheckIcon, AlertIcon, UsersIcon, PhoneIcon, LockIcon, BackIcon } from '../icons';

const SIZE = { small: 'Small', medium: 'Medium', large: 'Large' };
const LOAD = { small: 'A few items', medium: 'Half a van', large: 'A full van' };

function Steps({ steps }) {
  return (
    <ol className="steps" aria-label="Job steps">
      {steps.map((s, i) => (
        <li key={s.label} className={`${s.done ? 'done' : ''} ${s.now ? 'now' : ''}`} aria-current={s.now ? 'step' : undefined}>
          <span className="num">{s.done ? <CheckIcon /> : i + 1}</span>{s.label}
          <span className="sr-only">{s.done ? ' (done)' : s.now ? ' (current)' : ''}</span>
        </li>
      ))}
    </ol>
  );
}

function Contact({ label, name, phone }) {
  if (!name && !phone) return null;
  return (
    <div className="contact-row">
      <span><span className="muted small">{label}</span><br /><b>{name || 'Contact'}</b></span>
      {phone ? <a href={telHref(phone)} aria-label={`Call ${name || label} ${phone}`}><PhoneIcon style={{ width: 18, height: 18, marginRight: 6 }} />{phone}</a> : null}
    </div>
  );
}

// The driver's current job: details, the one big action for the current step, relay hand-off, delivery, problems and cancel.
export default function ActiveJob({ ride, user, onChange, onFinished, onReleased, onBack, toast }) {
  const [busy, setBusy] = useState('');
  const [sheet, setSheet] = useState('');
  const [pin, setPin] = useState('');
  const [pinErr, setPinErr] = useState('');
  const now = useNow(ride.status === 'in_progress');
  const delivery = ride.kind === 'delivery';
  const hourly = ride.mode === 'hourly';
  const legs = ride.legs || [];
  const myLeg = legs.find((l) => l.driver_id === user.id && l.status === 'active');
  const secondLeg = myLeg?.seq === 2;
  const handoff = ride.handoff;
  const canOffer = delivery && ride.relay && ride.status === 'in_progress' && legs.length < 2 && !handoff;
  const close = () => setSheet('');
  const verb = { ride: 'trip', delivery: 'delivery', freight: 'job' }[ride.kind] || 'trip';

  const run = async (key, fn, ok) => {
    setBusy(key);
    try { const r = await fn(); if (ok) toast(ok, 'success'); return r; }
    catch (e) { toast(e.message, 'error'); return null; } finally { setBusy(''); }
  };
  const advance = async (status, ok) => {
    const r = await run(status, () => api.setRideStatus(ride.id, status), ok);
    if (r) { if (r.status === 'completed') onFinished(r); else onChange(r); }
  };
  const verifyPin = async () => {
    if (!/^\d{4}$/.test(pin)) { setPinErr('PIN must be 4 digits'); return; }
    setBusy('pickup'); setPinErr('');
    try { onChange(await api.verifyPickup(ride.id, pin)); setPin(''); toast('Pickup confirmed with PIN. Custody recorded.', 'success'); }
    catch (e) { setPinErr(e.message); } finally { setBusy(''); }
  };
  const nextStop = async () => { const r = await run('stop', () => api.nextStop(ride.id), 'Stop reached'); if (r) onChange(r); };
  const withdraw = async () => { const r = await run('withdraw', () => api.cancelHandoff(ride.id), 'Hand-off withdrawn'); if (r) onChange(r); };
  const release = async () => {
    setBusy('cancel');
    try {
      const r = await api.cancelRide(ride.id, 'Driver released the job');
      close();
      if (r && r.requeued) { toast('Released. The job is back on the list.', 'info'); onReleased(); } else onFinished(r);
    } catch (e) { toast(e.message, 'error'); close(); } finally { setBusy(''); }
  };

  // Illustrative position along the route (not GPS).
  let progress = 0.5;
  if (ride.status === 'in_progress' && ride.started_at) {
    const total = hourly ? ride.duration_hours * 3600 : Math.max(ride.est_minutes * 60, 60);
    progress = Math.min(0.95, Math.max(0.05, (now - new Date(ride.started_at).getTime()) / 1000 / total));
    if (secondLeg) progress = Math.max(progress, 0.55);
  }
  const knownCoords = ride.distance_source === 'coordinates';
  const mapPickup = knownCoords ? { lat: ride.pickup_lat, lng: ride.pickup_lng } : undefined;
  const mapDrop = !hourly && ride.dropoff_address ? { lat: knownCoords ? ride.dropoff_lat : 0, lng: knownCoords ? ride.dropoff_lng : 0 } : null;

  // Step list.
  let steps;
  if (delivery) {
    if (secondLeg) {
      steps = [
        { label: 'Custody received at the hand-off', done: true },
        { label: 'In transit to the recipient', done: false, now: true },
        { label: ride.leave_with === 'door' ? 'Leave at the door with a photo' : 'Deliver with the recipient PIN', done: false },
      ];
    } else {
      const at = { accepted: 0, arriving: 1, in_progress: handoff ? 3 : 2 }[ride.status] ?? 0;
      steps = [
        { label: 'Go to the pickup' },
        { label: 'Arrived: verify the pickup PIN' },
        { label: 'In transit' },
        ...(ride.relay ? [{ label: 'Relay hand-off (optional)' }] : []),
        { label: ride.leave_with === 'door' ? 'Leave at the door with a photo' : 'Deliver with the recipient PIN' },
      ].map((s, i) => {
        const idx = ride.relay ? i : (i > 2 ? i + 1 : i);
        return { ...s, done: idx < at, now: idx === at };
      });
    }
  } else {
    const at = { accepted: 0, arriving: 1, in_progress: 2 }[ride.status] ?? 0;
    steps = [{ label: 'Head to the pickup' }, { label: 'At pickup' }, { label: hourly ? 'Hire in progress' : 'Trip in progress' }]
      .map((s, i) => ({ ...s, done: i < at, now: i === at }));
  }

  const upcoming = ride.upcoming;
  const stopsLeft = ride.stops_count - ride.stops_done;
  const inProgress = ride.status === 'in_progress';
  const mainLabel = { accepted: "I've arrived", arriving: hourly ? 'Start hire' : 'Start trip', in_progress: hourly ? 'Complete hire' : 'Complete trip' }[ride.status];
  const mainNext = { accepted: 'arriving', arriving: 'in_progress', in_progress: 'completed' }[ride.status];

  return (
    <div className="page" data-testid="active-job">
      {onBack && <button type="button" className="btn-link mb8" style={{ paddingLeft: 0 }} onClick={onBack}><BackIcon style={{ width: 18, height: 18, verticalAlign: 'text-bottom' }} /> Back to requests</button>}
      <div className="row-between mb8">
        <span className="flex gap8 wrap"><KindBadge kind={ride.kind} /><StatusBadge status={ride.status} />
          {ride.scheduled_at && <ScheduledBadge at={ride.scheduled_at} />}{ride.relay && <RelayBadge />}</span>
        <span className="muted small mono">Job #{ride.id}</span>
      </div>
      <h1 className="section-title">
        {ride.status === 'accepted' && (upcoming ? 'Scheduled job accepted' : `Head to the pickup`)}
        {ride.status === 'arriving' && (delivery ? 'At the pickup' : 'Waiting for your rider')}
        {inProgress && (delivery ? 'Delivery in transit' : hourly ? 'Hire in progress' : 'Trip in progress')}
      </h1>
      {ride.scheduled_at && ride.status === 'accepted' && (
        <p className="muted mb8">Pickup at <b>{formatDateTime(ride.scheduled_at)}</b>.{upcoming ? ' You can mark arrival from 60 minutes before.' : ''}</p>
      )}

      {ride.flag && <div className="banner warn" role="status"><AlertIcon /><span><b>Problem logged</b><br />{ride.flag}</span></div>}
      {ride.end_requested_at && inProgress && (
        <div className="banner warn" role="status"><AlertIcon />The rider asked to end this hire. Please complete it. It completes automatically 30 minutes after the request.</div>
      )}

      <MapView pickup={mapPickup} dropoff={mapDrop} stops={(ride.stops || []).map((s) => ({ lat: s.lat, lng: s.lng }))}
        driver={{ avatar_color: user.avatar_color }} status={ride.status} progress={progress} relay={!!ride.relay} leg={legs.length || 1} tall
        pickupLabel="Pickup" dropoffLabel="Drop-off" />
      <div className="mt16" />

      <div className="card">
        <div className="row-between mb8">
          <div className="card-title" style={{ margin: 0 }}>Route</div>
          <b className="money">{fareOf(ride)}</b>
        </div>
        <div className="ride-route">
          <div className="route-pt"><small>Pickup</small>{ride.pickup_address}</div>
          {ride.stops?.map((s, i) => (
            <div key={i} className="route-pt"><small>Stop {i + 1}{i < ride.stops_done ? ' (reached)' : ''}</small>{s.address}</div>
          ))}
          {!hourly && <div className="route-pt dest"><small>Drop-off</small>{ride.dropoff_address || '-'}</div>}
        </div>
        <div className="meta-pills">
          <span className="pill">{tierLabel(ride.tier)}</span>
          {hourly ? <span className="pill">Hire {formatHours(ride.duration_hours)}</span> : <span className="pill">{ride.distance_miles} mi</span>}
          {ride.kind === 'ride' && ride.passengers > 0 && <span className="pill">{ride.passengers} passenger{ride.passengers > 1 ? 's' : ''}</span>}
          {ride.preferences?.map((p) => <span key={p} className="pill">{prefLabel(p)}</span>)}
        </div>
        {secondLeg && <p className="muted small mt8">You took over this delivery at the hand-off. Earlier addresses are shown as areas.</p>}
      </div>

      <div className="card">
        <div className="card-title">{delivery ? 'Item and contacts' : 'Contacts and notes'}</div>
        {delivery && ride.item_desc && <p className="mb8"><b>{ride.item_desc}</b><span className="muted"> - {SIZE[ride.item_size] || ride.item_size} - {ride.leave_with === 'door' ? 'leave at the door (photo)' : 'hand to the recipient (PIN)'}</span></p>}
        {ride.kind === 'freight' && ride.item_desc && <p className="mb8"><b>{ride.item_desc}</b><span className="muted"> - {LOAD[ride.item_size] || ride.item_size}</span></p>}
        <Contact label="Rider" name={nameOf(ride.rider)} phone={ride.rider?.phone} />
        <Contact label={delivery ? 'Recipient' : 'On-site contact'} name={ride.recipient_name} phone={ride.recipient_phone} />
        <Contact label="Trusted contact" name={ride.share_contact_name} phone={ride.share_contact_phone} />
        {ride.handoff_instructions && <p className="mt8"><span className="muted small">Instructions</span><br />{ride.handoff_instructions}</p>}
        {ride.notes && <p className="mt8"><span className="muted small">Rider note</span><br />{ride.notes}</p>}
        {!ride.rider?.phone && !ride.recipient_phone && <p className="muted small mt8"><LockIcon style={{ width: 13, height: 13, verticalAlign: 'text-bottom' }} /> Contact details are shown only to the current driver while the job is live.</p>}
      </div>

      {hourly && inProgress && (
        <div className="card">
          <div className="card-title">Hire clock</div>
          <HireClock ride={ride} />
        </div>
      )}

      <div className="card">
        <div className="card-title">Next step</div>
        <Steps steps={steps} />

        {handoff && handoff.pin && (
          <div className="banner info" role="status" style={{ display: 'block' }}>
            <b>Hand-off offered at {handoff.meet_address}</b>
            <div className="big-pin" role="img" aria-label={`Hand-off PIN ${handoff.pin.split('').join(' ')}`}>{handoff.pin.split('').map((d, i) => <span key={i} aria-hidden="true">{d}</span>)}</div>
            <p className="small center">Show this PIN to the other driver. They enter it to take custody.</p>
            <button type="button" className="btn btn-ghost mt8" onClick={withdraw} disabled={busy === 'withdraw'}>{busy === 'withdraw' ? <Spinner label="Working" /> : 'Withdraw hand-off offer'}</button>
          </div>
        )}

        {delivery && ride.status === 'arriving' && (
          <>
            <PinEntry label="Pickup PIN" value={pin} onChange={setPin} error={pinErr} hint="The sender shows or tells you this 4-digit PIN." />
            <button type="button" className="btn btn-primary" onClick={verifyPin} disabled={busy === 'pickup' || pin.length !== 4}>
              {busy === 'pickup' ? <Spinner label="Checking" /> : 'Confirm pickup'}
            </button>
          </>
        )}
        {delivery && ride.status === 'accepted' && (
          <button type="button" className="btn btn-primary" onClick={() => advance('arriving', 'Marked as arrived at pickup')} disabled={!!busy}>
            {busy === 'arriving' ? <Spinner label="Working" /> : "I've arrived at pickup"}
          </button>
        )}
        {delivery && inProgress && (
          <div className="col gap8">
            <button type="button" className="btn btn-primary" onClick={() => setSheet('deliver')}>Deliver</button>
            {canOffer && <button type="button" className="btn btn-dark" onClick={() => setSheet('handoff')}><UsersIcon style={{ width: 18, height: 18 }} />Offer relay hand-off</button>}
          </div>
        )}

        {!delivery && mainLabel && (
          <div className="col gap8">
            {inProgress && stopsLeft > 0 && (
              <button type="button" className="btn btn-dark" onClick={nextStop} disabled={!!busy}>
                {busy === 'stop' ? <Spinner label="Working" /> : `Arrived at stop ${ride.stops_done + 1} of ${ride.stops_count}`}
              </button>
            )}
            <button type="button" className="btn btn-primary" onClick={() => advance(mainNext, mainNext === 'completed' ? 'Completed. Earnings are added once the rider pays.' : undefined)} disabled={!!busy}>
              {busy === mainNext ? <Spinner label="Working" /> : mainLabel}
            </button>
          </div>
        )}
      </div>

      {delivery && (
        <div className="card">
          <div className="card-title">Chain of custody</div>
          <CustodyTimeline events={ride.custody_events} />
        </div>
      )}

      <div className="col gap8">
        <button type="button" className="btn btn-ghost" onClick={() => setSheet('problem')}>Report a problem</button>
        <button type="button" className="btn btn-danger" onClick={() => setSheet('cancel')}>
          {inProgress ? `Cancel ${verb}` : 'Release this job'}
        </button>
      </div>

      <HandoffOfferSheet ride={ride} open={sheet === 'handoff'} onClose={close} onDone={onChange} toast={toast} />
      <DeliverSheet ride={ride} open={sheet === 'deliver'} onClose={close} onDone={onFinished} toast={toast} />
      <ExceptionSheet ride={ride} open={sheet === 'problem'} onClose={close} onDone={onChange} toast={toast} />
      <ConfirmSheet open={sheet === 'cancel'} onClose={close} onConfirm={release} busy={busy === 'cancel'} danger
        title={inProgress ? `Cancel this ${verb}?` : 'Release this job?'} confirmLabel={inProgress ? `Cancel ${verb}` : 'Release job'} cancelLabel="Keep the job">
        <p>{inProgress
          ? `The ${verb} ends and the rider is not charged. Log a problem first if something went wrong.`
          : 'This releases the job back to the list. You will not be able to take this one again.'}</p>
        {inProgress && <p className="muted small mt8">Fare at stake: {formatMoney(ride.fare_estimate)}.</p>}
      </ConfirmSheet>
    </div>
  );
}
