import { useState } from 'react';
import * as api from '../api/client';
import { Sheet, Field, Spinner, Chip } from '../components/shared';
import PinEntry from './PinEntry';
import PhotoCapture from './PhotoCapture';
import { tierServes } from './util';
import { vehicleLabel, tierLabel } from '../format';
import { CarIcon } from '../icons';

// Offer a relay hand-off: a meet address (and a short note). The sheet returns the ride, which now carries the hand-off PIN.
export function HandoffOfferSheet({ ride, open, onClose, onDone, toast }) {
  const [meet, setMeet] = useState('');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const go = async () => {
    setBusy(true); setErr('');
    try {
      onDone(await api.offerHandoff(ride.id, meet.trim(), note.trim()));
      toast('Hand-off offered. Show the PIN to the other driver.', 'success');
      setMeet(''); setNote(''); onClose();
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <Sheet open={open} onClose={onClose} title="Offer relay hand-off">
      <p className="muted mb12">Pick a public meet point. Another driver takes custody there by entering the hand-off PIN you will see next.</p>
      <Field label="Meet address" value={meet} maxLength={200} onChange={(e) => setMeet(e.target.value)} placeholder="Ferry Building, San Francisco" autoComplete="off" />
      <Field label="Note for the other driver (optional)" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} placeholder="Silver Camry by the main entrance" autoComplete="off" />
      {err && <div className="banner error" role="alert">{err}</div>}
      <button type="button" className="btn btn-primary" onClick={go} disabled={busy || !meet.trim()}>{busy ? <Spinner label="Working" /> : 'Offer hand-off'}</button>
    </Sheet>
  );
}

// Deliver: the recipient's delivery PIN, or a required photo when the item is left at the door. Optional note.
export function DeliverSheet({ ride, open, onClose, onDone, toast }) {
  const door = ride.leave_with === 'door';
  const [pin, setPin] = useState('');
  const [note, setNote] = useState('');
  const [photo, setPhoto] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const ready = door ? !!photo : /^\d{4}$/.test(pin);
  const go = async () => {
    setBusy(true); setErr('');
    try {
      const body = {};
      if (!door) body.pin = pin;
      if (note.trim()) body.note = note.trim();
      if (photo) body.photo = photo.dataUrl;
      const done = await api.deliverRide(ride.id, body);
      toast('Delivered. Nice work!', 'success');
      setPin(''); setNote(''); setPhoto(null); onClose();
      onDone(done);
    } catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <Sheet open={open} onClose={onClose} title="Deliver">
      {door
        ? <p className="muted mb12">This item is left at the door. Take a clear photo of it where you left it. No PIN is needed.</p>
        : <p className="muted mb12">Ask the recipient for the 4-digit delivery PIN. You can also add a proof photo.</p>}
      {!door && <PinEntry label="Delivery PIN" value={pin} onChange={setPin} hint="The PIN the sender gave the recipient." autoFocus />}
      <PhotoCapture label="Proof photo" photo={photo} onPhoto={setPhoto} required={door} />
      <Field label="Note (optional)" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} placeholder="Left with the front desk" autoComplete="off" />
      {err && <div className="banner error" role="alert">{err}</div>}
      <button type="button" className="btn btn-primary" onClick={go} disabled={busy || !ready}>{busy ? <Spinner label="Delivering" /> : 'Confirm delivery'}</button>
    </Sheet>
  );
}

const REASONS = ['Recipient not available', 'Wrong or unsafe address', 'Item damaged', 'Cannot find the pickup', 'Vehicle problem'];

// Report a problem on the job (logged in the chain of custody; the rider and the tracking link show "issue reported").
export function ExceptionSheet({ ride, open, onClose, onDone, toast }) {
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const go = async () => {
    setBusy(true); setErr('');
    try { onDone(await api.reportException(ride.id, reason.trim())); toast('Problem logged in the job history', 'info'); setReason(''); onClose(); }
    catch (e) { setErr(e.message); } finally { setBusy(false); }
  };
  return (
    <Sheet open={open} onClose={onClose} title="Report a problem">
      <div className="chip-grid mb12" role="group" aria-label="Common problems">
        {REASONS.map((r) => <Chip key={r} active={reason === r} onClick={() => setReason(r)}>{r}</Chip>)}
      </div>
      <Field as="textarea" label="What happened? (3 to 200 characters)" value={reason} maxLength={200} onChange={(e) => setReason(e.target.value)} hint={`${reason.length}/200`} />
      {err && <div className="banner error" role="alert">{err}</div>}
      <button type="button" className="btn btn-primary" onClick={go} disabled={busy || reason.trim().length < 3}>{busy ? <Spinner label="Sending" /> : 'Log problem'}</button>
    </Sheet>
  );
}

// Choose which of your vehicles takes the job (only when more than one fits).
export function VehiclePickSheet({ job, vehicles, open, onClose, onPick }) {
  const fits = vehicles.filter((v) => job && tierServes(v.tier, job.tier));
  const [sel, setSel] = useState(null);
  const chosen = sel ?? fits.find((v) => v.is_default)?.id ?? fits[0]?.id;
  return (
    <Sheet open={open} onClose={onClose} title="Which vehicle?">
      <div className="car-list mb12" role="radiogroup" aria-label="Vehicle">
        {fits.map((v) => (
          <button key={v.id} type="button" role="radio" aria-checked={chosen === v.id} className="car-opt" onClick={() => setSel(v.id)}>
            <span className="tier-ico"><CarIcon /></span>
            <span><b>{vehicleLabel(v)}</b><br /><span className="muted small">{tierLabel(v.tier)}{v.plate ? ` - ${v.plate}` : ''}, {v.seats} seats</span></span>
          </button>
        ))}
      </div>
      <button type="button" className="btn btn-primary" onClick={() => onPick(chosen)} disabled={!chosen}>Accept with this vehicle</button>
    </Sheet>
  );
}
