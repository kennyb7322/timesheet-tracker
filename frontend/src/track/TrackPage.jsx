import { useEffect, useRef, useState, useCallback } from 'react';
import * as api from '../api/client';
import { Logo, MilestoneBar, MapView, PageLoader, ScheduledBadge, KindBadge } from '../components/shared';
import { formatTime } from '../format';
import { LockIcon, AlertIcon, ClockIcon, UsersIcon } from '../icons';

const FINISHED = ['completed', 'cancelled'];
const TITLES = { delivery: 'Tracking your delivery', freight: 'Tracking your freight job', ride: 'Tracking your ride' };

// How far along the route the car is drawn: only the milestone and leg are public, so this is illustrative.
function progressOf(d) {
  if (d.status !== 'in_progress') return undefined;
  if (d.legs_total > 1) return d.leg === 2 ? 0.75 : 0.28;
  return 0.5;
}

// Public tracking page for a recipient (/?track=TOKEN): no sign-in, no exact addresses, no PINs. Refreshes every 8 s while visible.
export default function TrackPage({ token }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [lost, setLost] = useState(false);
  const [busy, setBusy] = useState(false);
  const timer = useRef(null);
  const finished = useRef(false);

  const load = useCallback(async () => {
    setBusy(true);
    try {
      const d = await api.track(token);
      finished.current = FINISHED.includes(d.status);
      setData(d); setError(''); setLost(false);
    } catch (e) {
      if (e.status === 404) { setError('This tracking link was not found or has expired.'); finished.current = true; }
      else if (e.status === 429) setError(e.message);
      else setLost(true);
    } finally { setBusy(false); }
  }, [token]);

  useEffect(() => {
    load();
    const start = () => { clearInterval(timer.current); timer.current = setInterval(() => { if (!finished.current) load(); }, 8000); };
    const onVis = () => { if (document.hidden) clearInterval(timer.current); else { load(); start(); } };
    start();
    document.addEventListener('visibilitychange', onVis);
    return () => { clearInterval(timer.current); document.removeEventListener('visibilitychange', onVis); };
  }, [load]);

  return (
    <main className="track-wrap" id="main">
      <div className="track-brand">
        <Logo />
        <div className="header-title">RideshareB<small>by You See Solutions</small></div>
      </div>
      {error && <div className="banner error" role="alert"><AlertIcon />{error}</div>}
      {!data && !error && <PageLoader label="Loading tracking" />}
      {data && (
        <>
          <h1 className="section-title">{TITLES[data.kind] || TITLES.ride}</h1>
          <div className="flex gap8 wrap mb12">
            <KindBadge kind={data.kind} />
            {data.scheduled_for && <ScheduledBadge at={data.scheduled_for} />}
            {data.legs_total > 1 && data.leg && <span className="badge relay"><UsersIcon />Leg {data.leg} of {data.legs_total}</span>}
          </div>
          {lost && <div className="reconnect" role="status">Reconnecting...</div>}
          {data.flagged && !FINISHED.includes(data.status) && (
            <div className="banner warn" role="status"><AlertIcon /><span><b>Delivery issue reported</b><br />The driver has logged a problem. The sender has been told.</span></div>
          )}

          <div className="card">
            <MilestoneBar milestones={data.milestones} milestone={data.milestone} />
            <p className="eta" role="status" aria-live="polite">{data.eta_text}</p>
            {data.driver_first_name && <p className="muted">Driver {data.driver_first_name}{data.vehicle_summary ? ` - ${data.vehicle_summary}` : ''}</p>}
            {data.scheduled_for && !FINISHED.includes(data.status) && <p className="muted small mt8"><ClockIcon style={{ width: 14, height: 14, verticalAlign: 'text-bottom' }} /> Pickup scheduled for {new Date(data.scheduled_for).toLocaleString()}</p>}
          </div>

          <MapView pickup={undefined} dropoff={{ lat: 0, lng: 0 }} status={data.status} milestone={data.milestone}
            progress={progressOf(data)} relay={data.legs_total > 1} leg={data.leg || 1} pickupLabel="Pickup" dropoffLabel="Drop-off" tall />
          <div className="mt16" />

          <div className="card">
            <div className="ride-route">
              <div className="route-pt"><small>From</small>{data.pickup_area}</div>
              <div className="route-pt dest"><small>To</small>{data.dropoff_area}</div>
            </div>
          </div>

          <div className="row-between muted small mb12">
            <span>Updated {formatTime(data.updated_at)}. Refreshes by itself.</span>
            <button type="button" className="btn btn-ghost btn-sm" onClick={load} disabled={busy}>Refresh</button>
          </div>
          <p className="muted small"><LockIcon style={{ width: 14, height: 14, verticalAlign: 'text-bottom' }} /> Exact addresses and PINs are not shown on this page.</p>
        </>
      )}
      <p className="center muted small mt16"><a href="/">RideshareB</a> - Ride. Hire by the hour. Hand off deliveries.</p>
      <p className="center muted small"><a href="/privacy.html" target="_blank" rel="noopener">Privacy</a></p>
    </main>
  );
}
