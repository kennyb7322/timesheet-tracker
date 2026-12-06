import { useState } from 'react';
import * as api from '../../api/client';
import { useAuth } from '../../auth';
import { Sheet, Field, Spinner, ConfirmSheet } from '../shared';

// Change password (returns a fresh token) and sign out of every device.
export default function SecuritySection({ toast }) {
  const { startSession, logout } = useAuth();
  const [sheet, setSheet] = useState('');
  const [cur, setCur] = useState('');
  const [next, setNext] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const close = () => { setSheet(''); setCur(''); setNext(''); setError(''); };

  const change = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      const r = await api.changePassword(cur, next);
      startSession(r.token, r.user);
      toast('Password changed. Other devices were signed out.', 'success');
      close();
    } catch (e2) { setError(e2.message); } finally { setBusy(false); }
  };

  const everywhere = async () => {
    setBusy(true);
    try { await api.logoutAll(); toast('Signed out everywhere', 'info'); logout(); }
    catch (e2) { toast(e2.message, 'error'); setBusy(false); }
  };

  return (
    <div className="card">
      <div className="card-title">Security</div>
      <div className="col gap8">
        <button type="button" className="btn btn-dark" onClick={() => setSheet('password')}>Change password</button>
        <button type="button" className="btn btn-ghost" onClick={() => setSheet('everywhere')}>Sign out everywhere</button>
      </div>
      <Sheet open={sheet === 'password'} onClose={close} title="Change password">
        <form onSubmit={change}>
          <Field label="Current password" type="password" value={cur} onChange={(e) => setCur(e.target.value)} autoComplete="current-password" required maxLength={72} />
          <Field label="New password" type="password" value={next} onChange={(e) => setNext(e.target.value)} autoComplete="new-password" required minLength={8} maxLength={72}
            hint="8 to 72 characters, different from the current one." error={error} />
          <button className="btn btn-primary" disabled={busy || !cur || next.length < 8}>{busy ? <Spinner label="Working" /> : 'Change password'}</button>
        </form>
      </Sheet>
      <ConfirmSheet open={sheet === 'everywhere'} onClose={close} onConfirm={everywhere} busy={busy} title="Sign out everywhere?" confirmLabel="Sign out everywhere" cancelLabel="Stay signed in" danger>
        <p>Every device signed in to your account, including this one, will need to log in again.</p>
      </ConfirmSheet>
    </div>
  );
}
