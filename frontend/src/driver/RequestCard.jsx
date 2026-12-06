import { KindBadge, ScheduledBadge, RelayBadge, Badge, Spinner } from '../components/shared';
import { prefLabel } from '../prefs';
import { tierLabel, formatMoney, formatHours } from '../format';
import { StarIcon, CheckIcon, CrownIcon } from '../icons';

const VERB = { ride: 'ride', delivery: 'delivery', freight: 'freight job' };
const SIZE = { small: 'Small item', medium: 'Medium item', large: 'Large item' };
const LOAD = { small: 'A few items', medium: 'Half a van', large: 'A full van' };

// One open request in the driver's list. Addresses are areas only until the job is accepted (API 1.6).
export default function RequestCard({ r, onAccept, busy }) {
  const hourly = r.mode === 'hourly';
  const rider = r.rider;
  const scheduled = !!r.scheduled_at;
  return (
    <article className={`req-card ${r.reserved_for_me ? 'preferred' : ''}`} aria-label={`${VERB[r.kind] || 'ride'} request, ${formatMoney(r.fare_estimate)}`}>
      <div className="req-head">
        <span className="flex gap8 wrap">
          <KindBadge kind={r.kind} />
          {scheduled && <ScheduledBadge at={r.scheduled_at} />}
          {r.relay && <RelayBadge />}
          {r.reserved_for_me && <Badge tone="preferred"><CrownIcon />Preferred for you</Badge>}
        </span>
        <span className="req-fare">{formatMoney(r.fare_estimate)}</span>
      </div>
      <div className="ride-route">
        <div className="route-pt"><small>Pickup area</small>{r.pickup_address || 'Nearby'}</div>
        {!hourly && <div className="route-pt dest"><small>Drop-off area</small>{r.dropoff_address || 'Nearby'}</div>}
      </div>
      <div className="meta-pills">
        <span className="pill">{tierLabel(r.tier)}</span>
        {hourly ? <span className="pill">Hire {formatHours(r.duration_hours)}</span> : <span className="pill">{r.distance_miles} mi, {r.est_minutes} min</span>}
        {r.pickup_distance_mi != null && <span className="pill">Pickup {r.pickup_distance_mi} mi / {r.pickup_eta_min} min away</span>}
        {r.kind === 'ride' && r.passengers > 0 && <span className="pill">{r.passengers} passenger{r.passengers > 1 ? 's' : ''}</span>}
        {r.stops_count > 0 && <span className="pill">{r.stops_count} stop{r.stops_count > 1 ? 's' : ''}</span>}
        {r.kind === 'delivery' && r.item_size && <span className="pill">{SIZE[r.item_size] || r.item_size}</span>}
        {r.kind === 'freight' && r.item_size && <span className="pill">{LOAD[r.item_size] || r.item_size}</span>}
        {r.preferences?.map((p) => <span key={p} className="pill">{prefLabel(p)}</span>)}
      </div>
      {rider && (
        <p className="muted small mt8">
          <StarIcon style={{ width: 12, height: 12, color: 'var(--gold)', verticalAlign: 'text-top' }} /> {Number(rider.rating).toFixed(1)} - {rider.name}
          {rider.is_demo && <span className="badge demo" style={{ marginLeft: 8 }}>Demo</span>}
        </p>
      )}
      <button type="button" className="btn btn-primary mt12" onClick={() => onAccept(r)} disabled={busy}>
        {busy ? <Spinner label="Accepting" /> : (<><CheckIcon style={{ width: 18, height: 18 }} />Accept {VERB[r.kind] || 'ride'}</>)}
      </button>
    </article>
  );
}
