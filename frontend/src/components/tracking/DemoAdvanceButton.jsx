import { useState } from 'react';
import * as api from '../../api/client';
import { useHealth } from '../../health';
import { Spinner } from '../shared';

// Demo only: ask the server to send a simulated driver now, or start a scheduled trip now.
export default function DemoAdvanceButton({ ride, onDone, toast }) {
  const { demo } = useHealth();
  const [busy, setBusy] = useState(false);
  const scheduled = !!ride.scheduled_at;
  const show = demo && ((ride.status === 'requested') || (scheduled && (ride.status === 'accepted' || ride.status === 'arriving')));
  if (!show) return null;
  const go = async () => {
    setBusy(true);
    try { onDone(await api.demoAdvance(ride.id)); toast('Demo: moving the trip along', 'info'); }
    catch (e) { toast(e.message, 'error'); } finally { setBusy(false); }
  };
  return (
    <button type="button" className="btn btn-dark" onClick={go} disabled={busy}>
      {busy ? <Spinner label="Working" /> : (ride.status === 'requested' ? 'Demo: send a simulated driver now' : 'Demo: start this trip now')}
    </button>
  );
}
