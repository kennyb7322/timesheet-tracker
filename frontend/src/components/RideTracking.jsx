import { useState, useEffect, useRef } from 'react';
import * as api from '../api/client';
import { useHealth } from '../health';
import {
  MapView, Avatar, MilestoneBar, KindBadge, StatusBadge, ScheduledBadge, RelayBadge, ConfirmSheet, Spinner, useNow,
} from './shared';
import HireClock from './tracking/HireClock';
import { ExtendSheet, AddStopSheet, ReportSheet, EndHireSheet } from './tracking/Sheets';
import RatingSheet from './tracking/RatingSheet';
import PaySheet from './tracking/PaySheet';
import ReceiptSheet from './tracking/ReceiptSheet';
import DemoAdvanceButton from './tracking/DemoAdvanceButton';
import DeliveryExtras from './tracking/DeliveryExtras';
import TrackingLinkCard from './tracking/TrackingLinkCard';
import { rebookPayload } from './tracking/rebook';
import { prefLabel } from '../prefs';
import { payLabel, DEMO_PAY } from '../payments';
import { formatMoney, formatClock, formatDateTime, formatTime, vehicleLabel, tierLabel } from '../format';
import { StarIcon, CheckIcon, BackIcon, AlertIcon, ReceiptIcon, CalendarIcon } from '../icons';

const OPEN = ['requested', 'accepted', 'arriving', 'in_progress'];

function headline(ride) {
  const scheduled = !!ride.scheduled_at;
  switch (ride.status) {
    case 'requested': return scheduled ? 'Scheduled - waiting for a driver' : 'Looking for a driver';
    case 'accepted': return ride.upcoming ? 'Driver confirmed for your scheduled trip' : 'Your driver is on the way';
    case 'arriving': return 'Your driver is arriving';
    case 'in_progress': return ride.mode === 'hourly' ? 'Your hire is under way' : (ride.kind === 'ride' ? 'On your trip' : 'On the way');
    case 'completed': return ride.kind === 'delivery' ? 'Delivered' : 'Trip complete';
    default: return 'Cancelled';
  }
}

export default function RideTracking({ ride: initialRide, onBack, toast }) {
  const { demo } = useHealth();
  const [ride, setRide] = useState(initialRide);
  const [lost, setLost] = useState(false);
  const [sheet, setSheet] = useState('');
  const [busy, setBusy] = useState('');
  const [skipped, setSkipped] = useState(false);
  const idRef = useRef(initialRide.id);

  const open = OPEN.includes(ride.status);
  const now = useNow((ride.status === 'requested' && !!(ride.expires_at || ride.reserved_until)) || ride.status === 'in_progress');

  // Poll every 4 s while the trip is open and the tab is visible; refresh at once when it becomes visible again.
  useEffect(() => {
    if (!open) return undefined;
    let alive = true;
    const tick = async () => {
      if (document.hidden) return;
      try { const r = await api.getRide(idRef.current); if (alive) { setRide(r); setLost(false); } }
      catch (e) { if (alive && e.status !== 404) setLost(true); }
    };
    const t = setInterval(tick, 4000);
    const vis = () => { if (!document.hidden) tick(); };
    document.addEventListener('visibilitychange', vis);
    return () => { alive = false; clearInterval(t); document.removeEventListener('visibilitychange', vis); };
  }, [open]);

  const refresh = async () => { try { setRide(await api.getRide(ride.id)); } catch { /* next poll */ } };
  const close = () => setSheet('');

  const cancel = async () => {
    setBusy('cancel');
    try { await api.cancelRide(ride.id, 'Rider cancelled'); toast('Trip cancelled. Cancelled trips are not charged.', 'info'); close(); await refresh(); }
    catch (e) { toast(e.message, 'error'); } finally { setBusy(''); }
  };

  const tryAgain = async () => {
    setBusy('again');
    try { const r = await api.createRide(rebookPayload(ride)); setRide(r); idRef.current = r.id; setSkipped(false); toast('Requested again. Finding your driver...', 'success'); }
    catch (e) { toast(e.message, 'error'); } finally { setBusy(''); }
  };

  const driver = ride.driver;
  const hourly = ride.mode === 'hourly';
  const events = ride.custody_events || [];
  const lastCancel = [...events].reverse().find((e) => e.type === 'cancelled');
  const noDriver = ride.status === 'cancelled' && /no driver found/i.test(lastCancel?.note || '');
  const reservedLeft = ride.reserved_until ? Math.floor((new Date(ride.reserved_until).getTime() - now) / 1000) : 0;
  const expiresLeft = ride.expires_at ? Math.floor((new Date(ride.expires_at).getTime() - now) / 1000) : null;
  const fare = Number(ride.final_fare || ride.fare_estimate);
  const rated = !!ride.my_rating || skipped;
  const paid = ride.payment_status === 'paid';
  const reported = !paid && ride.payment_reference === 'reported';
  const canCancel = ['requested', 'accepted', 'arriving'].includes(ride.status) || (ride.status === 'in_progress' && !!ride.flag);
  const showStops = ride.stops_count > 0 && ride.status === 'in_progress';

  // Illustrative driver position along the route while in progress (not GPS).
  let progress = 0;
  if (ride.status === 'in_progress' && ride.started_at) {
    const total = hourly ? ride.duration_hours * 3600 : Math.max(ride.est_minutes * 60, 60);
    progress = Math.min(0.95, (now - new Date(ride.started_at).getTime()) / 1000 / total);
    if ((ride.legs?.length || 0) > 1) progress = Math.max(progress, 0.55); // second driver has the item
  }
  const knownCoords = ride.distance_source === 'coordinates';
  const mapPickup = knownCoords ? { lat: ride.pickup_lat, lng: ride.pickup_lng } : undefined;
  const mapDrop = !hourly && ride.dropoff_address ? { lat: knownCoords ? ride.dropoff_lat : 0, lng: knownCoords ? ride.dropoff_lng : 0 } : null;
  const mapStops = (ride.stops || []).map((s) => ({ lat: s.lat, lng: s.lng }));

  return (
    <div className="page">
      <div className="row-between mb12">
        <button type="button" className="btn-link" onClick={onBack} style={{ paddingLeft: 0 }}><BackIcon style={{ width: 18, height: 18, verticalAlign: 'text-bottom' }} /> Book another</button>
        <span className="muted small mono">Trip #{ride.id}</span>
      </div>

      <div className="flex gap8 wrap mb8">
        <KindBadge kind={ride.kind} />
        <StatusBadge status={ride.status} />
        {ride.scheduled_at && <ScheduledBadge at={ride.scheduled_at} />}
        {ride.relay && <RelayBadge />}
      </div>
      <h1 className="section-title" role="status" aria-live="polite">{headline(ride)}</h1>
      {lost && <div className="reconnect" role="status">Reconnecting...</div>}

      {ride.status === 'completed' && (
        <div className="card" data-testid="completion-card">
          <div className="center">
            <CheckIcon style={{ width: 44, height: 44, color: 'var(--accent)' }} />
            <h2 className="section-title mt8">{ride.kind === 'delivery' ? 'Delivered' : 'Trip complete'}</h2>
            <p className="muted">Final fare {formatMoney(ride.final_fare)}</p>
          </div>
          <div className="divider" />
          <div className="row-between">
            <div><div className="pay-name">Rate your driver</div>
              <div className="pay-sub">{ride.my_rating ? `You gave ${ride.my_rating.stars} star${ride.my_rating.stars > 1 ? 's' : ''}${ride.my_rating.tip ? ` and a ${formatMoney(ride.my_rating.tip)} tip` : ''}` : (skipped ? 'Skipped' : 'Stars and an optional tip')}</div></div>
            {!rated && (
              <div className="flex gap8">
                <button type="button" className="btn btn-primary btn-sm" onClick={() => setSheet('rate')}>Rate</button>
                <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSkipped(true)}>Skip</button>
              </div>
            )}
            {rated && <CheckIcon style={{ width: 22, height: 22, color: 'var(--accent)' }} />}
          </div>
          <div className="divider" />
          <div className="row-between">
            <div><div className="pay-name">Payment</div>
              <div className="pay-sub">{paid
                ? `Paid with ${payLabel(ride.payment_method)}${ride.payment_reference === 'demo' ? ` - ${DEMO_PAY}` : ''}${ride.payment_reference === 'driver-confirmed' ? ' (confirmed by your driver)' : ''}`
                : reported
                  ? `${payLabel(ride.payment_method)} - waiting for your driver to confirm`
                  : `${payLabel(ride.payment_method)}${demo && ride.payment_method !== 'cash' ? ` - ${DEMO_PAY}` : ''}${rated ? '' : ' - rate first to include a tip'}`}</div></div>
            {paid ? <CheckIcon style={{ width: 22, height: 22, color: 'var(--accent)' }} />
              : <button type="button" className="btn btn-primary btn-sm" onClick={() => setSheet('pay')}>{reported ? 'Details' : `Pay ${formatMoney(fare + Number(ride.tip || 0))}`}</button>}
          </div>
          <button type="button" className="btn btn-ghost mt16" onClick={() => setSheet('receipt')}><ReceiptIcon style={{ width: 18, height: 18 }} /> View receipt</button>
        </div>
      )}

      <div className="card">
        <MilestoneBar milestones={ride.milestones} milestone={ride.milestone} />
      </div>

      <MapView pickup={mapPickup} dropoff={mapDrop} stops={mapStops} driver={driver && ['accepted', 'arriving', 'in_progress', 'completed'].includes(ride.status) ? driver : null}
        status={ride.status} progress={progress} relay={!!ride.relay} leg={ride.legs?.length || 1} tall pickupLabel="Pickup" dropoffLabel={ride.kind === 'ride' ? 'Drop-off' : 'Destination'} />
      <div className="mt16" />

      {ride.status === 'requested' && (
        <div className="card">
          {ride.scheduled_at && <p className="row-between mb8"><span className="muted"><CalendarIcon style={{ width: 16, height: 16, verticalAlign: 'text-bottom' }} /> Pickup time</span><b>{formatDateTime(ride.scheduled_at)}</b></p>}
          {reservedLeft > 0 && <p className="banner info" role="status">Your chosen driver has first look for another {formatClock(reservedLeft)}, then other drivers can accept.</p>}
          {expiresLeft !== null && <p className="muted" role="timer">We keep looking until {formatTime(ride.expires_at)}{expiresLeft > 0 ? ` (${formatClock(expiresLeft)} left)` : ''}. Unaccepted requests are cancelled after that.</p>}
          <div className="mt12"><DemoAdvanceButton ride={ride} onDone={setRide} toast={toast} /></div>
        </div>
      )}

      {ride.status === 'cancelled' && (
        <div className="card">
          <h2 className="pay-name" style={{ fontSize: '1.1rem' }}>{noDriver ? 'No driver found' : 'This trip was cancelled'}</h2>
          <p className="muted mt8">{noDriver ? 'No driver accepted in time. Nothing was charged.' : 'Cancelled trips are not charged in this version.'}</p>
          {lastCancel?.note && !noDriver && <p className="muted small mt8">{lastCancel.note}</p>}
          <button type="button" className="btn btn-primary mt12" onClick={tryAgain} disabled={busy === 'again'}>{busy === 'again' ? <Spinner label="Working" /> : 'Try again'}</button>
        </div>
      )}

      {(ride.status === 'accepted' || ride.status === 'arriving') && ride.scheduled_at && (
        <div className="card">
          <p className="row-between"><span className="muted"><CalendarIcon style={{ width: 16, height: 16, verticalAlign: 'text-bottom' }} /> Pickup time</span><b>{formatDateTime(ride.scheduled_at)}</b></p>
          <div className="mt12"><DemoAdvanceButton ride={ride} onDone={setRide} toast={toast} /></div>
        </div>
      )}

      {driver && ride.status !== 'cancelled' && (
        <div className="card">
          <div className="ride-head" style={{ marginBottom: 0 }}>
            <Avatar name={driver.name} color={driver.avatar_color} />
            <div className="grow">
              <div className="pay-name">{driver.name}</div>
              <div className="pay-sub"><StarIcon style={{ width: 13, height: 13, color: 'var(--gold)', verticalAlign: 'text-top' }} /> {Number(driver.rating).toFixed(2)} ({driver.rating_count})</div>
              {driver.vehicle && <div className="pay-sub">{vehicleLabel(driver.vehicle)} - {tierLabel(driver.vehicle.tier)}</div>}
            </div>
            {driver.vehicle?.plate && <span className="pill mono" aria-label={`Licence plate ${driver.vehicle.plate}`}>{driver.vehicle.plate}</span>}
          </div>
          {demo && driver.is_demo && <p className="demo-note mt8">Demo drivers are simulated near your pickup.</p>}
        </div>
      )}

      {hourly && open && ride.status !== 'requested' && (
        <div className="card">
          <div className="card-title">Your hire</div>
          <HireClock ride={ride} />
          {showStops && <p className="mt12" role="status">Stop {Math.min(ride.stops_done + 1, ride.stops_count)} of {ride.stops_count}{ride.stops_done >= ride.stops_count ? ' (all reached)' : ''}</p>}
          {ride.end_requested_at && <p className="banner warn mt12" role="status"><AlertIcon />You asked to end this hire. Your driver completes it, or it completes automatically 30 minutes after your request.</p>}
          <div className="flex gap8 wrap mt12">
            <button type="button" className="btn btn-dark btn-sm" onClick={() => setSheet('extend')}>Add hours</button>
            <button type="button" className="btn btn-dark btn-sm" onClick={() => setSheet('stop')} disabled={ride.stops_count >= 8}>Add a stop</button>
            {ride.status === 'in_progress' && !ride.end_requested_at && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setSheet('end')}>End hire</button>}
          </div>
        </div>
      )}
      {!hourly && open && ride.kind !== 'delivery' && ride.status !== 'requested' && showStops && (
        <p className="muted mb12" role="status">Stop {Math.min(ride.stops_done + 1, ride.stops_count)} of {ride.stops_count}</p>
      )}
      {!hourly && open && ride.kind === 'ride' && ride.status !== 'in_progress' && (
        <div className="mb12"><button type="button" className="btn btn-ghost btn-sm" onClick={() => setSheet('stop')} disabled={ride.stops_count >= 8}>Add a stop (+$1.50)</button></div>
      )}

      <div className="card">
        <div className="card-title">Trip details</div>
        <div className="ride-route">
          <div className="route-pt"><small>Pickup</small>{ride.pickup_address}</div>
          {ride.stops?.map((s, i) => <div key={i} className="route-pt"><small>Stop {i + 1}</small>{s.address}</div>)}
          {!hourly && <div className="route-pt dest"><small>Destination</small>{ride.dropoff_address || '-'}</div>}
        </div>
        <div className="meta-pills">
          <span className="pill">{tierLabel(ride.tier)}</span>
          <span className="pill">{hourly ? `Hire ${ride.duration_hours} h` : `${ride.distance_miles} mi`}</span>
          {ride.passengers > 0 && <span className="pill">{ride.passengers} passenger{ride.passengers > 1 ? 's' : ''}</span>}
          <span className="pill">{payLabel(ride.payment_method)}</span>
          {ride.preferences?.map((p) => <span key={p} className="pill">{prefLabel(p)}</span>)}
        </div>
        {ride.notes && <p className="muted small mt8">Note: {ride.notes}</p>}
        <div className="fare-line total"><span>{ride.final_fare ? 'Fare' : hourly ? 'Maximum fare' : 'Estimated fare'}</span><span>{formatMoney(fare)}</span></div>
        {hourly && !ride.final_fare && <p className="muted small">Hires are billed for time used, never more than this.</p>}
      </div>

      {ride.kind === 'ride' && open && ride.status !== 'requested' && <TrackingLinkCard ride={ride} toast={toast} what="trip" title="Share your trip" />}
      {ride.kind !== 'ride' && <DeliveryExtras ride={ride} onChange={setRide} onCancel={canCancel ? () => setSheet('cancel') : undefined} toast={toast} />}

      {open && (
        <div className="col gap8">
          {canCancel && <button type="button" className="btn btn-danger" onClick={() => setSheet('cancel')}>{ride.status === 'in_progress' ? 'Cancel trip' : 'Cancel request'}</button>}
          {ride.status !== 'requested' && <button type="button" className="btn btn-ghost" onClick={() => setSheet('report')}>Report a problem</button>}
        </div>
      )}
      {ride.status === 'cancelled' && <button type="button" className="btn btn-ghost mt8" onClick={() => setSheet('receipt')}><ReceiptIcon style={{ width: 18, height: 18 }} /> View receipt</button>}
      {ride.status === 'completed' && <button type="button" className="btn btn-ghost mt8" onClick={() => setSheet('report')}>Report a problem</button>}

      <ConfirmSheet open={sheet === 'cancel'} onClose={close} onConfirm={cancel} busy={busy === 'cancel'} danger title="Cancel this trip?" confirmLabel="Cancel trip" cancelLabel="Keep my trip">
        <p>Cancelled trips are not charged in this version.{ride.status === 'accepted' || ride.status === 'arriving' ? ' Your driver will be told.' : ''}</p>
      </ConfirmSheet>
      <ExtendSheet ride={ride} open={sheet === 'extend'} onClose={close} onDone={setRide} toast={toast} />
      <AddStopSheet ride={ride} open={sheet === 'stop'} onClose={close} onDone={setRide} toast={toast} />
      <EndHireSheet ride={ride} open={sheet === 'end'} onClose={close} onDone={setRide} toast={toast} />
      <ReportSheet ride={ride} open={sheet === 'report'} onClose={close} onDone={setRide} onCancelled={refresh} toast={toast} />
      <RatingSheet ride={ride} open={sheet === 'rate'} onClose={close} onRated={refresh} toast={toast} />
      <PaySheet ride={ride} open={sheet === 'pay'} onClose={close} onPaid={refresh} toast={toast} />
      <ReceiptSheet rideId={ride.id} open={sheet === 'receipt'} onClose={close} />
    </div>
  );
}
