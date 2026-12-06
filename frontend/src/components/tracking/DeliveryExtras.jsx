import { useState } from 'react';
import * as api from '../../api/client';
import { CustodyTimeline, PinCard, ConfirmSheet } from '../shared';
import { AlertIcon, ShareIcon } from '../../icons';

// Seam: delivery details on the rider's tracking screen (PINs, tracking link, custody timeline, issue banner).
// The delivery and freight part extends this with relay and proof-of-delivery views.
export default function DeliveryExtras({ ride, onChange, toast }) {
  const [rotating, setRotating] = useState(false);
  const [busy, setBusy] = useState(false);
  const link = ride.share_token ? `${window.location.origin}/?track=${ride.share_token}` : '';
  const copy = async (text) => { try { await navigator.clipboard.writeText(text); toast('Copied', 'info'); } catch { toast('Could not copy', 'error'); } };
  const share = async () => {
    try {
      if (navigator.share) await navigator.share({ title: 'Track my delivery', url: link });
      else await copy(link);
    } catch { /* cancelled */ }
  };
  const rotate = async () => {
    setBusy(true);
    try { onChange(await api.rotatePins(ride.id, 'both')); toast('New PINs issued', 'success'); setRotating(false); }
    catch (e) { toast(e.message, 'error'); } finally { setBusy(false); }
  };

  return (
    <div>
      {ride.flag && <div className="banner warn" role="status"><AlertIcon />Delivery issue reported: {ride.flag}</div>}
      {ride.pins && (
        <div className="mb12">
          <PinCard title="Pickup PIN" pin={ride.pins.pickup} hint="Give this to the driver at pickup." onCopy={copy} />
          <PinCard title="Delivery PIN" pin={ride.pins.delivery} hint="Give this to the recipient. They tell the driver at drop-off." onCopy={copy} />
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => setRotating(true)}>New PINs</button>
        </div>
      )}
      {link && (
        <div className="card">
          <div className="card-title">Tracking link</div>
          <p className="muted small mono" style={{ overflowWrap: 'anywhere' }}>{link}</p>
          <button type="button" className="btn btn-dark btn-sm mt8" onClick={share}><ShareIcon style={{ width: 16, height: 16 }} /> Share link</button>
        </div>
      )}
      <div className="card">
        <div className="card-title">Chain of custody</div>
        <CustodyTimeline events={ride.custody_events} />
      </div>
      <ConfirmSheet open={rotating} onClose={() => setRotating(false)} onConfirm={rotate} busy={busy} title="Issue new PINs?" confirmLabel="Issue new PINs" cancelLabel="Keep current PINs">
        <p>The current pickup and delivery PINs stop working. Share the new ones instead.</p>
      </ConfirmSheet>
    </div>
  );
}
