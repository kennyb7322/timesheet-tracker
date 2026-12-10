import { useState, useEffect, useCallback } from 'react';
import * as api from '../api/client';
import { Segmented, PageLoader, KindBadge, StatusBadge, ScheduledBadge, RelayBadge } from './shared';
import ReceiptSheet from './tracking/ReceiptSheet';
import { ListIcon } from '../icons';
import { formatMoney, formatDateTime, tierLabel } from '../format';
import { payLabel } from '../payments';

const OPEN = ['requested', 'accepted', 'arriving', 'in_progress'];

// Trips tab: active and past trips of every kind. Tap one to reopen its tracking view; completed ones have a receipt.
export default function ActivityPage({ openRide, toast }) {
  const [rides, setRides] = useState(null);
  const [view, setView] = useState('');
  const [receipt, setReceipt] = useState(null);

  const load = useCallback(() => {
    api.myRides({ limit: 100 }).then(setRides).catch((e) => { toast?.(e.message, 'error'); setRides([]); });
  }, [toast]);
  useEffect(() => { load(); }, [load]);

  if (!rides) return <PageLoader label="Loading trips" />;
  const active = rides.filter((r) => OPEN.includes(r.status));
  const past = rides.filter((r) => !OPEN.includes(r.status));
  const tab = view || (active.length ? 'active' : 'history');
  const list = tab === 'active' ? active : past;

  return (
    <div className="page">
      <h1 className="section-title">Your trips</h1>
      <p className="section-sub">Rides, deliveries and freight you have booked.</p>
      <Segmented label="Trips" value={tab} onChange={setView}
        options={[{ value: 'active', label: `Active (${active.length})` }, { value: 'history', label: `History (${past.length})` }]} />

      {list.length === 0 ? (
        <div className="empty"><ListIcon /><p>{tab === 'active' ? 'No active trips. Book one from the Ride tab.' : 'No past trips yet.'}</p></div>
      ) : list.map((r) => (
        <div key={r.id} className="ride-card">
          <button type="button" style={{ width: '100%', textAlign: 'left' }} onClick={() => openRide(r.id)} aria-label={`Open trip ${r.id}, ${r.status}`}>
            <div className="row-between mb8">
              <span className="flex gap8 wrap"><KindBadge kind={r.kind} /><StatusBadge status={r.status} />{r.scheduled_at && r.status !== 'completed' && <ScheduledBadge />}{r.relay && <RelayBadge />}</span>
              <span className="muted small" style={{ whiteSpace: 'nowrap', flex: 'none' }}>{formatDateTime(r.scheduled_at || r.created_at)}</span>
            </div>
            <div className="ride-route">
              <div className="route-pt"><small>Pickup</small>{r.pickup_address}</div>
              {r.stops?.length > 0 && <div className="route-pt"><small>Stops</small>{r.stops.length}</div>}
              {r.mode === 'dropoff' && <div className="route-pt dest"><small>Destination</small>{r.dropoff_address || '-'}</div>}
            </div>
            <div className="row-between mt8">
              <div className="meta-pills" style={{ marginTop: 0 }}>
                <span className="pill">{r.mode === 'hourly' ? `Hire ${r.duration_hours} h` : `${r.distance_miles} mi`}</span>
                <span className="pill">{tierLabel(r.tier)}</span>
                <span className="pill">{payLabel(r.payment_method)}{r.payment_status === 'paid' ? ' - paid' : ''}</span>
              </div>
              <b className="money">{formatMoney(r.final_fare || r.fare_estimate)}</b>
            </div>
          </button>
          {r.status === 'completed' && <button type="button" className="btn btn-ghost btn-sm mt8" onClick={() => setReceipt(r.id)}>Receipt</button>}
        </div>
      ))}
      <button type="button" className="btn btn-ghost mt8" onClick={load}>Refresh</button>
      <ReceiptSheet rideId={receipt} open={receipt !== null} onClose={() => setReceipt(null)} />
    </div>
  );
}
