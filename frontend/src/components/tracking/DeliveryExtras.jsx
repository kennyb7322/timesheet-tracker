import { useState } from 'react';
import * as api from '../../api/client';
import { CustodyTimeline, PinCard, ConfirmSheet } from '../shared';
import RelayPanel from './RelayPanel';
import ProofViewer from './ProofViewer';
import { copyText, shareOrCopy } from '../../clipboard';
import { AlertIcon, ShareIcon, CopyIcon, LockIcon } from '../../icons';
import { formatDateTime } from '../../format';

const SIZE_NAMES = { delivery: { small: 'Small', medium: 'Medium', large: 'Large' }, freight: { small: 'A few items', medium: 'Half a van', large: 'A full van' } };

// Delivery and freight details on the rider's tracking screen: issue banner, PIN cards, item details, relay panel,
// tracking link, chain of custody and the proof-of-delivery photo.
export default function DeliveryExtras({ ride, onChange, onCancel, toast }) {
  const [rotating, setRotating] = useState(false);
  const [busy, setBusy] = useState(false);
  const delivery = ride.kind === 'delivery';
  const link = ride.share_token ? `${window.location.origin}/?track=${ride.share_token}` : '';
  const open = ['requested', 'accepted', 'arriving', 'in_progress'].includes(ride.status);
  const events = ride.custody_events || [];
  const pickupDone = events.some((e) => e.type === 'pickup_verified');
  const door = ride.leave_with === 'door';
  const canRotate = !(door && pickupDone); // nothing left to rotate once a door delivery has been picked up

  const copy = async (text) => { const ok = await copyText(text); toast(ok ? 'Copied' : 'Could not copy', ok ? 'info' : 'error'); };
  const copyLink = async () => { const ok = await copyText(link); toast(ok ? 'Tracking link copied' : 'Could not copy the link', ok ? 'info' : 'error'); };
  const share = async () => {
    const r = await shareOrCopy({ title: 'Track my delivery', text: 'Follow this delivery on RideshareB', url: link });
    if (r === 'copied') toast('Tracking link copied', 'info');
    else if (r === 'failed') toast('Could not share the link', 'error');
  };
  const which = door ? 'pickup' : (pickupDone ? 'delivery' : 'both');
  const rotate = async () => {
    setBusy(true);
    try { onChange(await api.rotatePins(ride.id, which)); toast('New PINs issued', 'success'); setRotating(false); }
    catch (e) { toast(e.message, 'error'); } finally { setBusy(false); }
  };

  return (
    <div>
      {ride.flag && open && (
        <div className="banner warn" role="status">
          <AlertIcon />
          <span>
            <b>Delivery issue reported</b><br />{ride.flag}
            {onCancel && <><br /><button type="button" className="btn btn-danger btn-sm mt8" onClick={onCancel}>Cancel delivery</button></>}
          </span>
        </div>
      )}

      {delivery && ride.pins && (
        <div className="mb12">
          <PinCard title="Pickup PIN" pin={ride.pins.pickup} hint={pickupDone ? 'Pickup was confirmed with this PIN.' : 'Give this to the driver when they collect the item.'} onCopy={copy} />
          {ride.pins.delivery
            ? <PinCard title="Delivery PIN" pin={ride.pins.delivery} hint="Give this to the recipient. They tell the driver at drop-off." onCopy={copy} />
            : <p className="banner info" role="status"><LockIcon />Leave-at-the-door delivery: there is no delivery PIN. The driver takes a proof photo instead.</p>}
          {canRotate && <button type="button" className="btn btn-ghost btn-sm" onClick={() => setRotating(true)}>New PINs</button>}
        </div>
      )}

      {(delivery || ride.item_desc) && (ride.item_desc || ride.recipient_name) && (
        <div className="card">
          <div className="card-title">{delivery ? 'Item and recipient' : 'The load'}</div>
          {ride.item_desc && <p><b>{ride.item_desc}</b>{ride.item_size ? <span className="muted"> - {SIZE_NAMES[ride.kind]?.[ride.item_size] || ride.item_size}</span> : null}</p>}
          {ride.recipient_name && <p className="mt8"><span className="muted small">{delivery ? 'Recipient' : 'Contact at drop-off'}</span><br />{ride.recipient_name}{ride.recipient_phone ? ` - ${ride.recipient_phone}` : ''}</p>}
          {ride.handoff_instructions && <p className="mt8"><span className="muted small">Handoff instructions</span><br />{ride.handoff_instructions}</p>}
          {delivery && <p className="mt8 muted small">{door ? 'Leave at the door, proof photo.' : 'Hand to the recipient, delivery PIN.'}</p>}
        </div>
      )}

      {delivery && <RelayPanel ride={ride} />}

      {link && (
        <div className="card">
          <div className="card-title">Tracking link</div>
          <p className="muted small mb8">Anyone with this link sees progress only: no PINs, no exact addresses.</p>
          <p className="mono small link-box" data-testid="track-link">{link}</p>
          <div className="flex gap8 mt8">
            <button type="button" className="btn btn-dark btn-sm" onClick={copyLink}><CopyIcon style={{ width: 16, height: 16 }} /> Copy link</button>
            <button type="button" className="btn btn-dark btn-sm" onClick={share}><ShareIcon style={{ width: 16, height: 16 }} /> Share</button>
          </div>
        </div>
      )}

      <ProofViewer ride={ride} />

      <div className="card">
        <div className="card-title">Chain of custody</div>
        <CustodyTimeline events={events} />
        {ride.completed_at && <p className="muted small">Finished {formatDateTime(ride.completed_at)}</p>}
      </div>

      <ConfirmSheet open={rotating} onClose={() => setRotating(false)} onConfirm={rotate} busy={busy} title="Issue new PINs?" confirmLabel="Issue new PINs" cancelLabel="Keep current PINs">
        <p>The current {which === 'both' ? 'pickup and delivery PINs stop' : `${which} PIN stops`} working. Share the new {which === 'both' ? 'ones' : 'one'} instead.</p>
      </ConfirmSheet>
    </div>
  );
}
