import { useState, useEffect, useRef, useMemo } from 'react';
import * as api from '../api/client';
import { useAuth } from '../auth';
import { useHealth } from '../health';
import { MapView, KindBadge, ScheduledBadge, PageLoader, Spinner } from '../components/shared';
import ActiveJob from './ActiveJob';
import RequestCard from './RequestCard';
import HandoffInbox from './HandoffInbox';
import { VehiclePickSheet } from './JobSheets';
import useDriverPresence from './useDriverPresence';
import useDriverFeed from './useDriverFeed';
import { tierServes } from './util';
import { formatMoney } from '../format';
import { CarIcon, CheckIcon, LocateIcon, AlertIcon } from '../icons';

// Drive tab: online switch, the current job (or upcoming ones), relay hand-off offers and open requests.
export default function DriverDashboard({ toast, goTab }) {
  const { user, patchUser } = useAuth();
  const { demo } = useHealth();
  const { online, busy: toggling, toggle, pos, locate, geoMsg, wentOffline } = useDriverPresence({ user, patchUser, toast });
  const feed = useDriverFeed(online);
  const { reload } = feed;
  const [vehicles, setVehicles] = useState(null);
  const [override, setOverride] = useState(null); // { ride, at }: the newest answer from an action, until a later poll replaces it
  const [focusId, setFocusId] = useState(null);   // an upcoming job the driver opened
  const [done, setDone] = useState(null);         // the job that was just finished
  const [accepting, setAccepting] = useState(0);
  const [pick, setPick] = useState(null);
  const [finishedIds, setFinishedIds] = useState([]); // finished or released jobs never come back on screen
  const lastActive = useRef(null);

  useEffect(() => { api.myVehicles().then(setVehicles).catch(() => setVehicles([])); }, [online]);

  // The job on screen: an action result newer than the last poll wins, otherwise the poll is authoritative. Finished jobs never come back.
  const active = useMemo(() => {
    const ok = (r) => r && !finishedIds.includes(r.id);
    if (override && ok(override.ride) && ['accepted', 'arriving', 'in_progress'].includes(override.ride.status) && override.at >= feed.at) return override.ride;
    return feed.live.find(ok) || (focusId ? feed.upcoming.find((r) => r.id === focusId && ok(r)) : null) || null;
  }, [feed.live, feed.upcoming, feed.at, override, focusId, finishedIds]);

  // A job that vanished from the feed without us finishing it: say what happened.
  useEffect(() => {
    const prev = lastActive.current;
    lastActive.current = active;
    if (!prev || active || finishedIds.includes(prev.id) || !feed.loaded) return;
    api.getRide(prev.id).then((r) => {
      if (r.status === 'cancelled') toast('That job was cancelled.', 'info');
      else if (r.status === 'completed') toast('That job is complete.', 'success');
      else if (r.custodian_id !== user.id) toast('Hand-off complete. The other driver has the item now.', 'success');
    }).catch(() => {});
  }, [active, feed.loaded, user.id, toast, finishedIds]);

  const onChange = (ride) => { setOverride({ ride, at: Date.now() }); reload(); };
  const onFinished = (ride) => {
    setFinishedIds((a) => [...a, ride.id]);
    setOverride(null); setFocusId(null); setDone(ride); reload();
  };
  const onReleased = () => {
    if (active) setFinishedIds((a) => [...a, active.id]);
    setOverride(null); setFocusId(null); reload();
  };

  const doAccept = async (job, vehicleId) => {
    setAccepting(job.id); setPick(null);
    try {
      const r = await api.acceptRide(job.id, vehicleId);
      setDone(null);
      if (r.upcoming) { toast('Scheduled job accepted. Find it under Upcoming.', 'success'); setFocusId(null); }
      else { setOverride({ ride: r, at: Date.now() }); toast('Job accepted. Head to the pickup.', 'success'); }
    } catch (e) { toast(e.message, 'error'); } finally { setAccepting(0); reload(); }
  };
  const onAccept = (job) => {
    const fits = (vehicles || []).filter((v) => tierServes(v.tier, job.tier));
    if (fits.length > 1) setPick(job); else doAccept(job);
  };

  if (!feed.loaded || vehicles === null) return <PageLoader label="Loading your jobs" />;
  if (active) return <ActiveJob key={active.id} ride={active} user={user} onChange={onChange} onFinished={onFinished} onReleased={onReleased} onBack={focusId === active.id ? () => setFocusId(null) : undefined} toast={toast} />;

  const noVehicle = vehicles.length === 0;
  const total = feed.available.length;

  return (
    <div className="page">
      {done && (
        <div className="card center" role="status">
          <CheckIcon style={{ width: 40, height: 40, color: 'var(--accent)' }} />
          <h2 className="section-title mt8">{done.status === 'completed' ? 'Job complete' : 'Job closed'}</h2>
          {done.status === 'completed' && <p className="muted">Fare {formatMoney(done.final_fare || done.fare_estimate)}. Earnings count once the rider has paid.</p>}
          <button type="button" className="btn btn-ghost mt12" onClick={() => setDone(null)}>Back to requests</button>
        </div>
      )}

      <button type="button" role="switch" aria-checked={online} className={`online-bar ${online ? 'live' : ''}`} onClick={toggle} disabled={toggling || (noVehicle && !online)}>
        <span>
          <span className="pay-name" style={{ display: 'block', fontSize: '1.05rem' }}>{online ? "You're online" : "You're offline"}</span>
          <span className="pay-sub">{online ? 'Open requests appear below' : 'Go online to see requests'}</span>
        </span>
        {toggling ? <Spinner label="Working" /> : <span className="switch" aria-hidden="true" />}
      </button>

      {wentOffline && <div className="banner warn" role="status"><AlertIcon />You went offline. Tap the switch to go online again.</div>}
      {noVehicle && (
        <div className="banner info" role="status"><CarIcon /><span>Add a vehicle before you go online.<br />
          <button type="button" className="btn btn-dark btn-sm mt8" onClick={() => goTab('account')}>Add a vehicle</button></span></div>
      )}
      {feed.lost && <div className="reconnect" role="status">Reconnecting...</div>}

      <MapView pickup={{ lat: pos.lat, lng: pos.lng }} pickupLabel="You" badge={online ? 'Live - accepting jobs' : 'Offline'} />
      <p className="muted small mt8 mb12">
        {pos.source === 'device' ? 'Using your device location.' : 'Position: demo area (San Francisco).'}{' '}
        <button type="button" className="btn-link" onClick={locate}><LocateIcon style={{ width: 15, height: 15, verticalAlign: 'text-bottom', marginRight: 4 }} />Use my location</button>
        {geoMsg && <span className="error" role="alert"> {geoMsg}</span>}
      </p>

      {feed.upcoming.length > 0 && (
        <section aria-label="Upcoming jobs" className="mb12">
          <div className="card-title">Upcoming ({feed.upcoming.length})</div>
          {feed.upcoming.map((r) => (
            <article key={r.id} className="req-card">
              <div className="req-head">
                <span className="flex gap8 wrap"><KindBadge kind={r.kind} /><ScheduledBadge at={r.scheduled_at} /></span>
                <span className="req-fare">{formatMoney(r.fare_estimate)}</span>
              </div>
              <p className="small">{r.pickup_address}</p>
              <button type="button" className="btn btn-dark mt8" onClick={() => setFocusId(r.id)}>Open job</button>
            </article>
          ))}
        </section>
      )}

      <HandoffInbox offers={feed.offers} toast={toast} onAccepted={(r) => { setOverride({ ride: r, at: Date.now() }); reload(); }} />

      {!online ? (
        <div className="empty"><CarIcon /><p>Go online to see open ride, delivery and freight requests.</p></div>
      ) : total === 0 ? (
        <div className="empty"><CarIcon /><p>No open requests right now.{demo ? ' Simulated requests appear here in the demo.' : ' We will show new ones as they come in.'}</p></div>
      ) : (
        <section aria-label="Open requests">
          <div className="card-title">{total} open request{total > 1 ? 's' : ''}</div>
          {feed.available.map((r) => <RequestCard key={r.id} r={r} onAccept={onAccept} busy={accepting === r.id} />)}
        </section>
      )}

      <VehiclePickSheet job={pick} vehicles={vehicles} open={!!pick} onClose={() => setPick(null)} onPick={(id) => doAccept(pick, id)} />
    </div>
  );
}
