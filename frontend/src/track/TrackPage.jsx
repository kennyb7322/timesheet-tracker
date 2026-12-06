import { useEffect, useRef, useState, useCallback } from 'react';
import * as api from '../api/client';
import { Logo, MilestoneBar, PageLoader } from '../components/shared';
import { formatTime } from '../format';
import { LockIcon, AlertIcon } from '../icons';

// Public tracking page for a recipient: no sign-in, no exact addresses, no PINs. Polls every 8 s while the tab is visible.
// (Seam: the driver/public part can extend this file.)
export default function TrackPage({ token }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  const [lost, setLost] = useState(false);
  const timer = useRef(null);

  const load = useCallback(async () => {
    try {
      setData(await api.track(token));
      setError('');
      setLost(false);
    } catch (e) {
      if (e.status === 404 || e.status === 429) setError(e.message);
      else setLost(true);
    }
  }, [token]);

  useEffect(() => {
    load();
    const start = () => { clearInterval(timer.current); timer.current = setInterval(load, 8000); };
    const onVis = () => { if (document.hidden) clearInterval(timer.current); else { load(); start(); } };
    start();
    document.addEventListener('visibilitychange', onVis);
    return () => { clearInterval(timer.current); document.removeEventListener('visibilitychange', onVis); };
  }, [load]);

  return (
    <main className="track-wrap">
      <div className="track-brand">
        <Logo />
        <div><div className="header-title">RideshareB<small>by You See Solutions</small></div></div>
      </div>
      {error && <div className="banner error" role="alert"><AlertIcon />{error === 'Tracking link not found' ? 'This tracking link was not found or has expired.' : error}</div>}
      {!data && !error && <PageLoader label="Loading tracking" />}
      {data && (
        <>
          <h1 className="section-title">Tracking your {data.kind === 'delivery' ? 'delivery' : data.kind === 'freight' ? 'freight job' : 'ride'}</h1>
          {lost && <div className="reconnect" role="status">Reconnecting...</div>}
          {data.flagged && <div className="banner warn" role="status"><AlertIcon />Delivery issue reported</div>}
          <div className="card">
            <MilestoneBar milestones={data.milestones} milestone={data.milestone} />
            <p className="eta" role="status">{data.eta_text}</p>
            {data.driver_first_name && <p className="muted">Driver {data.driver_first_name}{data.vehicle_summary ? ` - ${data.vehicle_summary}` : ''}</p>}
          </div>
          <div className="card">
            <div className="ride-route">
              <div className="route-pt"><small>From</small>{data.pickup_area}</div>
              <div className="route-pt dest"><small>To</small>{data.dropoff_area}</div>
            </div>
            {data.legs_total > 1 && data.leg && <div className="meta-pills"><span className="pill">Leg {data.leg} of {data.legs_total}</span></div>}
            {data.scheduled_for && <p className="muted small mt8">Scheduled for {new Date(data.scheduled_for).toLocaleString()}</p>}
          </div>
          <p className="muted small"><LockIcon style={{ width: 14, height: 14, verticalAlign: 'text-bottom' }} /> Exact addresses and PINs are not shown. Updated {formatTime(data.updated_at)}.</p>
        </>
      )}
    </main>
  );
}
