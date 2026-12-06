import { useEffect, useState } from 'react';
import * as api from '../../api/client';
import { Sheet, Spinner } from '../shared';
import { CameraIcon } from '../../icons';
import { formatDateTime } from '../../format';

// Proof-of-delivery photo. The image is fetched with the token (an <img src> cannot send headers) and shown from a blob: URL.
export default function ProofViewer({ ride }) {
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState('');
  const [state, setState] = useState('idle'); // idle | loading | ready | error

  useEffect(() => {
    if (!open) return undefined;
    let alive = true;
    let made = '';
    setState('loading');
    api.fetchProof(ride.id)
      .then((u) => { made = u; if (alive) { setUrl(u); setState('ready'); } else URL.revokeObjectURL(u); })
      .catch(() => { if (alive) setState('error'); });
    return () => { alive = false; if (made) URL.revokeObjectURL(made); setUrl(''); };
  }, [open, ride.id]);

  if (!ride.has_proof) return null;
  const delivered = [...(ride.custody_events || [])].reverse().find((e) => e.type === 'delivered');
  return (
    <div className="card">
      <div className="card-title">Proof of delivery</div>
      <p className="muted small mb8">The driver took a photo at drop-off{delivered ? ` (${formatDateTime(delivered.ts)})` : ''}. Photos are removed after 30 days.</p>
      <button type="button" className="btn btn-dark btn-sm" onClick={() => setOpen(true)}><CameraIcon style={{ width: 16, height: 16 }} /> View proof photo</button>
      <Sheet open={open} onClose={() => setOpen(false)} title="Proof of delivery">
        {state === 'loading' && <div className="center-load"><Spinner label="Loading photo" /></div>}
        {state === 'error' && <p className="banner error" role="alert">The photo is no longer available.</p>}
        {state === 'ready' && <img className="proof-img" src={url} alt="Proof-of-delivery photo taken by the driver at drop-off" />}
        {delivered?.note && <p className="muted mt8">Driver note: {delivered.note}</p>}
      </Sheet>
    </div>
  );
}
