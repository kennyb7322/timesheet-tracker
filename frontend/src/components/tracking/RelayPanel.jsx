import { UsersIcon } from '../../icons';

// Relay hand-off status for the sender: planned, offered at a meet point, or done (two legs).
export default function RelayPanel({ ride }) {
  if (!ride.relay) return null;
  const legs = ride.legs || [];
  const handed = legs.length > 1;
  const offer = ride.handoff;
  const finished = ride.status === 'completed' || ride.status === 'cancelled';
  let text;
  if (handed) text = `Handed over at ${legs[0].to}. ${legs[1].driver_name} is taking it from there.`;
  else if (offer) text = `Your driver is offering a hand-off at ${offer.meet_address}${offer.note ? ` (${offer.note})` : ''}. Another driver will confirm custody with a PIN.`;
  else if (finished) text = 'A relay hand-off was allowed but not needed. One driver handled the whole trip.';
  else text = 'A relay hand-off is allowed. If your driver offers one, the meet point appears here and each driver confirms custody with a PIN.';
  return (
    <div className="card">
      <div className="card-title">Relay hand-off</div>
      <p className="flex gap8"><UsersIcon style={{ width: 20, height: 20, flex: 'none', color: 'var(--accent)' }} /><span>{text}</span></p>
      {legs.length > 0 && (
        <ol className="leg-list mt8" aria-label="Legs">
          {legs.map((l) => (
            <li key={l.seq}>
              <b>Leg {l.seq}: {l.driver_name}</b>
              <span className="muted small"> {l.status === 'handed_off' ? 'handed off' : l.status}</span>
              <div className="muted small">{l.from} to {l.to}</div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
