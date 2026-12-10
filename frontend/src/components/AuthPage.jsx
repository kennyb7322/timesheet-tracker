import { useState } from 'react';
import { useAuth } from '../auth';
import { useHealth } from '../health';
import { Logo, Segmented, Field, Spinner } from './shared';
import { UserIcon, SteeringIcon, UsersIcon, AlertIcon } from '../icons';
import { DEMO_COPY } from '../format';

const TAGLINE = 'Ride. Hire by the hour. Hand off deliveries.';
const ROLES = [
  ['rider', 'Rider', 'Book trips', UserIcon],
  ['driver', 'Driver', 'Take jobs', SteeringIcon],
  ['both', 'Both', 'Ride and drive', UsersIcon],
];

export default function AuthPage() {
  const { login, signup, demoSignIn, notice, bootError, retryBoot } = useAuth();
  const { demo } = useHealth();
  const [mode, setMode] = useState('login');
  const [role, setRole] = useState('rider');
  const [form, setForm] = useState({ name: '', email: '', phone: '', password: '' });
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState('');

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));

  const submit = async (e) => {
    e.preventDefault();
    setErr('');
    setBusy('form');
    try {
      if (mode === 'login') await login(form.email.trim(), form.password);
      else await signup({ name: form.name.trim(), email: form.email.trim(), phone: form.phone.trim(), password: form.password, role });
    } catch (e2) {
      setErr(e2.message);
    } finally {
      setBusy('');
    }
  };

  const tryDemo = async (as) => {
    setErr('');
    setBusy(as);
    try { await demoSignIn(as); } catch (e2) { setErr(e2.message); } finally { setBusy(''); }
  };

  return (
    <main className="app-main">
      <div className="auth-wrap">
        <div className="auth-brand">
          <Logo size={56} />
          <div>
            <h1 className="auth-title">RideshareB</h1>
            <div className="auth-maker">by You See Solutions</div>
          </div>
        </div>
        <p className="auth-tag">{TAGLINE}</p>

        {notice && <div className="banner warn" role="status"><AlertIcon />{notice}</div>}
        {bootError && (
          <div className="banner error" role="alert">
            <AlertIcon /><div className="grow">{bootError}<br /><button type="button" className="btn-link" onClick={retryBoot}>Try again</button></div>
          </div>
        )}
        {err && <div className="banner error" role="alert"><AlertIcon />{err}</div>}

        <Segmented label="Account" value={mode} onChange={(m) => { setMode(m); setErr(''); }}
          options={[{ value: 'login', label: 'Log in' }, { value: 'signup', label: 'Sign up' }]} />

        <form onSubmit={submit}>
          {mode === 'signup' && (
            <>
              <div className="label" id="role-label">I want to</div>
              <div className="role-pick" role="group" aria-labelledby="role-label">
                {ROLES.map(([key, name, sub, Icon]) => (
                  <button key={key} type="button" aria-pressed={role === key} onClick={() => setRole(key)}>
                    <Icon /><span>{name}</span><small>{sub}</small>
                  </button>
                ))}
              </div>
              <Field label="Full name" value={form.name} onChange={set('name')} autoComplete="name" required maxLength={60} />
              <Field label="Phone (optional)" type="tel" value={form.phone} onChange={set('phone')} autoComplete="tel" maxLength={24} />
            </>
          )}
          <Field label="Email" type="email" value={form.email} onChange={set('email')} autoComplete="email" required maxLength={120} />
          <Field label="Password" type="password" value={form.password} onChange={set('password')} required minLength={8} maxLength={72}
            autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
            hint={mode === 'signup' ? '8 to 72 characters.' : undefined} />
          <button className="btn btn-primary" disabled={!!busy}>
            {busy === 'form' ? <Spinner label="Working" /> : (mode === 'login' ? 'Log in' : 'Create account')}
          </button>
        </form>

        {demo && (
          <div className="demo-box">
            <div className="pay-name">Try the demo</div>
            <p className="demo-note mt8"><b>{DEMO_COPY}</b></p>
            <div className="row-actions">
              <button type="button" className="btn btn-dark" disabled={!!busy} onClick={() => tryDemo('rider')}>
                {busy === 'rider' ? <Spinner label="Working" /> : 'Demo as rider'}
              </button>
              <button type="button" className="btn btn-dark" disabled={!!busy} onClick={() => tryDemo('driver')}>
                {busy === 'driver' ? <Spinner label="Working" /> : 'Demo as driver'}
              </button>
            </div>
            <p className="small mt12"><a href="/demo.html">Side-by-side demo</a></p>
          </div>
        )}

        <p className="muted small mt16">
          We keep the minimum personal data needed to run your trips. You can delete your account at any time from Account.
          {' '}<a href="/privacy.html" target="_blank" rel="noopener">Privacy notice</a>
        </p>
      </div>
    </main>
  );
}
