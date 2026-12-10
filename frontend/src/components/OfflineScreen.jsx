import { useEffect, useState } from 'react';
import { useAuth } from '../auth';
import { Logo, Spinner } from './shared';

// Cold start with a saved session but no network: say so plainly. No credential form (the person is still signed in), only Try again.
export default function OfflineScreen() {
  const { retryBoot } = useAuth();
  const [busy, setBusy] = useState(false);
  const retry = async () => { setBusy(true); try { await retryBoot(); } finally { setBusy(false); } };

  // Reconnect by itself when the connection comes back.
  useEffect(() => {
    const on = () => { retryBoot(); };
    window.addEventListener('online', on);
    return () => window.removeEventListener('online', on);
  }, [retryBoot]);

  return (
    <main className="app-main" id="main">
      <div className="auth-wrap">
        <div className="auth-brand">
          <Logo size={56} />
          <div>
            <h1 className="auth-title">You&apos;re offline</h1>
            <div className="auth-maker">RideshareB, by You See Solutions</div>
          </div>
        </div>
        <p className="auth-tag">Your session is saved. Reconnect to carry on where you left off.</p>
        <div className="banner warn" role="status">We cannot reach the server right now. You are still signed in.</div>
        <button type="button" className="btn btn-primary" onClick={retry} disabled={busy}>{busy ? <Spinner label="Trying again" /> : 'Try again'}</button>
      </div>
    </main>
  );
}
