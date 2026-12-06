import { formatDateTime } from '../../format';
import { CheckIcon } from '../../icons';

const TITLES = {
  created: 'Request created', accepted: 'Driver accepted', arriving: 'Driver arriving', started: 'Trip started',
  pickup_verified: 'Pickup confirmed with PIN', handoff_offered: 'Hand-off offered', handoff_cancelled: 'Hand-off withdrawn',
  handoff_accepted: 'Custody transferred', exception: 'Problem logged', delivered: 'Delivered', completed: 'Completed',
  cancelled: 'Cancelled', driver_cancelled: 'Driver released the job', extended: 'Hours added', stop_added: 'Stop added',
  stop_reached: 'Stop reached', reported: 'Rider report', pins_rotated: 'New PINs issued',
};
const custodyTitle = (type) => TITLES[type] || type;

// Chain-of-custody list: append-only events from the API with a "PIN verified" mark.
export default function CustodyTimeline({ events = [] }) {
  if (!events.length) return <p className="muted small">No events yet.</p>;
  return (
    <ol className="timeline" aria-label="Chain of custody">
      {events.map((e) => (
        <li key={e.id}>
          <div className="t-title">
            {custodyTitle(e.type)}
            {e.verified && <span className="badge relay" style={{ marginLeft: 8 }}><CheckIcon />PIN verified</span>}
          </div>
          <div className="t-meta">
            {formatDateTime(e.ts)}{e.actor_name ? ` - ${e.actor_name}` : ''}{e.note ? ` - ${e.note}` : ''}
          </div>
        </li>
      ))}
    </ol>
  );
}
