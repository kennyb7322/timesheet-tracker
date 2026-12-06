import { useState } from 'react';
import * as api from '../api/client';
import { KindBadge, RelayBadge, Sheet, Spinner } from '../components/shared';
import PinEntry from './PinEntry';
import { formatMoney } from '../format';
import { UsersIcon, PinIcon } from '../icons';

const SIZE = { small: 'Small item', medium: 'Medium item', large: 'Large item' };

// Open relay hand-off offers from other drivers. Accepting needs the PIN shown on the offering driver's screen.
export default function HandoffInbox({ offers, onAccepted, toast }) {
  const [target, setTarget] = useState(null);
  const [pin, setPin] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const close = () => { setTarget(null); setPin(''); setErr(''); };
  const accept = async () => {
    if (!/^\d{4}$/.test(pin)) { setErr('PIN must be 4 digits'); return; }
    setBusy(true); setErr('');
    try {
      const ride = await api.acceptHandoff(target.id, pin);
      toast('Hand-off accepted. You now have custody.', 'success');
      close();
      onAccepted(ride);
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };

  if (!offers.length) return null;
  return (
    <section aria-label="Relay hand-off offers" className="mb12">
      <div className="card-title">Relay hand-off offers ({offers.length})</div>
      {offers.map((r) => (
        <article key={r.id} className="req-card">
          <div className="req-head">
            <span className="flex gap8 wrap"><KindBadge kind={r.kind} /><RelayBadge /></span>
            <span className="req-fare">{formatMoney(r.fare_estimate)}</span>
          </div>
          <p className="flex gap8"><PinIcon style={{ width: 20, height: 20, flex: 'none', color: 'var(--accent)' }} /><span><b>Meet at</b><br />{r.handoff?.meet_address}</span></p>
          {r.handoff?.note && <p className="muted small mt8">{r.handoff.note}</p>}
          <div className="ride-route mt8">
            <div className="route-pt"><small>From area</small>{r.pickup_address || 'Nearby'}</div>
            <div className="route-pt dest"><small>Delivering to area</small>{r.dropoff_address || 'Nearby'}</div>
          </div>
          <div className="meta-pills">
            {r.item_size && <span className="pill">{SIZE[r.item_size] || r.item_size}</span>}
            <span className="pill">{r.distance_miles} mi trip</span>
          </div>
          <button type="button" className="btn btn-primary mt12" onClick={() => setTarget(r)}><UsersIcon style={{ width: 18, height: 18 }} />Accept hand-off with PIN</button>
        </article>
      ))}
      <Sheet open={!!target} onClose={close} title="Accept hand-off">
        <p className="muted mb12">Meet the other driver at <b>{target?.handoff?.meet_address}</b>. Ask them for the hand-off PIN shown on their screen.</p>
        <PinEntry label="Hand-off PIN" value={pin} onChange={setPin} error={err} hint="4 digits from the other driver." autoFocus />
        <button type="button" className="btn btn-primary" onClick={accept} disabled={busy || pin.length !== 4}>{busy ? <Spinner label="Checking" /> : 'Confirm custody transfer'}</button>
      </Sheet>
    </section>
  );
}
