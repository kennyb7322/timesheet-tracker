import { useState } from 'react';
import * as api from '../../api/client';
import { useAuth } from '../../auth';
import { Sheet, Field, Spinner } from '../shared';

// Account deletion (anonymises the account). A 409 means open trips: offer a second, explicit "cancel them and delete".
export default function DeleteAccountSheet({ open, onClose, toast }) {
  const { logout } = useAuth();
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const [needsCancel, setNeedsCancel] = useState(false);
  const [busy, setBusy] = useState(false);

  const reset = () => { setPassword(''); setError(''); setNeedsCancel(false); };
  const close = () => { reset(); onClose(); };

  const run = async (cancelActive) => {
    setBusy(true);
    setError('');
    try {
      await api.deleteAccount(password, cancelActive);
      toast('Your account was deleted', 'info');
      reset();
      logout();
    } catch (e) {
      if (e.status === 409) { setNeedsCancel(true); setError(e.message); }
      else setError(e.message);
    } finally { setBusy(false); }
  };

  return (
    <Sheet open={open} onClose={close} title="Delete your account">
      <p className="mb12">This removes your name, email and phone and anonymises your trips. It cannot be undone.</p>
      <Field label="Confirm with your password" type="password" value={password} autoComplete="current-password" maxLength={72}
        onChange={(e) => setPassword(e.target.value)} error={error} />
      {needsCancel ? (
        <>
          <p className="muted small mb12">You can cancel your open trips and delete in one step. Cancelled trips are not charged.</p>
          <button type="button" className="btn btn-danger" disabled={busy || !password} onClick={() => run(true)}>
            {busy ? <Spinner label="Working" /> : 'Cancel active rides and delete'}
          </button>
        </>
      ) : (
        <button type="button" className="btn btn-danger" disabled={busy || !password} onClick={() => run(false)}>
          {busy ? <Spinner label="Working" /> : 'Delete my account'}
        </button>
      )}
      <button type="button" className="btn btn-ghost mt8" onClick={close} disabled={busy}>Keep my account</button>
    </Sheet>
  );
}
