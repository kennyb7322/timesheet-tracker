import { useState } from 'react';
import * as api from '../../api/client';
import { Sheet, Stepper, Field, Spinner, ConfirmSheet } from '../shared';
import { PlaceField } from '../booking';

const empty = { address: '', lat: null, lng: null };

// Add hours to an hourly hire (0.5 to 12, never more than 24 in total).
export function ExtendSheet({ ride, open, onClose, onDone, toast }) {
  const room = Math.max(0.5, Math.min(12, 24 - ride.duration_hours));
  const [hours, setHours] = useState(1);
  const [busy, setBusy] = useState(false);
  const h = Math.min(hours, room);
  const go = async () => {
    setBusy(true);
    try { onDone(await api.extendRide(ride.id, h)); toast(`Added ${h} hour${h === 1 ? '' : 's'}`, 'success'); onClose(); }
    catch (e) { toast(e.message, 'error'); } finally { setBusy(false); }
  };
  return (
    <Sheet open={open} onClose={onClose} title="Add hours">
      <p className="muted mb12">Currently booked: {ride.duration_hours} h. The most you can book in total is 24 h.</p>
      <Stepper label="extra hours" value={h} onChange={setHours} min={0.5} max={room} step={0.5} unit="hours" />
      <p className="muted small center mt8">Extra hours use your hire's hourly rate. You still pay only for the time used.</p>
      <button type="button" className="btn btn-primary mt12" onClick={go} disabled={busy}>{busy ? <Spinner label="Working" /> : 'Add hours'}</button>
    </Sheet>
  );
}

// Add a stop to a ride or hire (+$1.50).
export function AddStopSheet({ ride, open, onClose, onDone, toast }) {
  const [stop, setStop] = useState(empty);
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try {
      const body = { address: stop.address.trim(), ...(stop.lat != null ? { lat: stop.lat, lng: stop.lng } : {}) };
      onDone(await api.addStop(ride.id, body));
      toast('Stop added (+$1.50)', 'success');
      setStop(empty);
      onClose();
    } catch (e) { toast(e.message, 'error'); } finally { setBusy(false); }
  };
  return (
    <Sheet open={open} onClose={onClose} title="Add a stop">
      <PlaceField label="Stop address" value={stop} onChange={setStop} placeholder="Address or place" />
      <p className="muted small mb12">Each stop adds $1.50. {ride.stops_count}/8 stops used.</p>
      <button type="button" className="btn btn-primary" onClick={go} disabled={busy || !stop.address.trim()}>{busy ? <Spinner label="Working" /> : 'Add stop'}</button>
    </Sheet>
  );
}

// Record a problem, or report that the trip was not completed. For a trip in progress it can also try to cancel.
export function ReportSheet({ ride, open, onClose, onDone, onCancelled, toast }) {
  const [reason, setReason] = useState('problem');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState('');
  const send = async () => {
    setBusy('report');
    try { onDone(await api.reportRide(ride.id, reason, note.trim())); toast('Thanks. Your report is recorded in the trip history.', 'success'); setNote(''); onClose(); }
    catch (e) { toast(e.message, 'error'); } finally { setBusy(''); }
  };
  const tryCancel = async () => {
    setBusy('cancel');
    try { await api.cancelRide(ride.id, 'Rider cancelled'); onCancelled(); onClose(); }
    catch (e) { toast(e.message, 'error'); } finally { setBusy(''); }
  };
  return (
    <Sheet open={open} onClose={onClose} title="Report a problem">
      <Field as="select" label="What happened?" value={reason} onChange={(e) => setReason(e.target.value)}>
        <option value="problem">Something else went wrong</option>
        {(ride.status === 'in_progress' || ride.status === 'completed') && <option value="not_completed">The trip was not completed</option>}
      </Field>
      <Field as="textarea" label="Details (optional)" value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} hint={`${note.length}/200`} />
      <button type="button" className="btn btn-primary" onClick={send} disabled={!!busy}>{busy === 'report' ? <Spinner label="Working" /> : 'Send report'}</button>
      {ride.status === 'in_progress' && (
        <div className="mt16">
          <p className="muted small">A trip in progress can be cancelled when the driver has reported a problem or has been inactive for a while.</p>
          <button type="button" className="btn btn-danger mt8" onClick={tryCancel} disabled={!!busy}>{busy === 'cancel' ? <Spinner label="Working" /> : 'Try to cancel this trip'}</button>
        </div>
      )}
    </Sheet>
  );
}

// End an hourly hire early.
export function EndHireSheet({ ride, open, onClose, onDone, toast }) {
  const [busy, setBusy] = useState(false);
  const go = async () => {
    setBusy(true);
    try { onDone(await api.reportRide(ride.id, 'ended')); toast('Your driver has been asked to end the hire', 'info'); onClose(); }
    catch (e) { toast(e.message, 'error'); } finally { setBusy(false); }
  };
  return (
    <ConfirmSheet open={open} onClose={onClose} onConfirm={go} busy={busy} title="End this hire?" confirmLabel="End hire" cancelLabel="Keep going">
      <p>Your driver will be asked to complete the trip; it completes automatically after 30 minutes. You pay for the time used, rounded up to the next half hour.</p>
    </ConfirmSheet>
  );
}
