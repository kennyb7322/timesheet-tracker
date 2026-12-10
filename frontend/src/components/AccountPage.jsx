import { useState } from 'react';
import * as api from '../api/client';
import { useAuth } from '../auth';
import { useHealth } from '../health';
import { useTheme } from '../theme';
import { Segmented, Field, Spinner, Avatar } from './shared';
import SecuritySection from './account/SecuritySection';
import DeleteAccountSheet from './account/DeleteAccountSheet';
import InstallPrompt from '../pwa/InstallPrompt';
import { DriverAccountSection } from '../driver';
import { StarIcon, LogoutIcon, SteeringIcon, SunIcon, MoonIcon } from '../icons';
import { DEMO_COPY } from '../format';

export default function AccountPage({ toast }) {
  const { user, logout, patchUser } = useAuth();
  const { demo } = useHealth();
  const [theme, setTheme] = useTheme();
  const [name, setName] = useState(user.name);
  const [phone, setPhone] = useState(user.phone || '');
  const [rate, setRate] = useState(String(user.hourly_rate ?? 45));
  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);

  const isDriver = user.role === 'driver' || user.role === 'both';
  const isDemo = !!user.is_demo;
  const rateNum = Number(rate);
  const rateBad = isDriver && (!Number.isFinite(rateNum) || rateNum < 30 || rateNum > 100);

  const save = async (e) => {
    e.preventDefault();
    const body = {};
    if (!isDemo && name.trim() !== user.name) body.name = name.trim();
    if (!isDemo && phone.trim() !== (user.phone || '')) body.phone = phone.trim();
    if (isDriver && rateNum !== Number(user.hourly_rate)) body.hourly_rate = rateNum;
    if (!Object.keys(body).length) { toast('Nothing to save', 'info'); return; }
    setSaving(true);
    try { patchUser(await api.updateMe(body)); toast('Profile saved', 'success'); }
    catch (e2) { toast(e2.message, 'error'); } finally { setSaving(false); }
  };

  const becomeDriver = async () => {
    try { patchUser(await api.updateMe({ role: 'both' })); toast('You can now drive. Use the Drive button at the top.', 'success'); }
    catch (e2) { toast(e2.message, 'error'); }
  };

  return (
    <div className="page">
      <div className="card center">
        <div style={{ display: 'flex', justifyContent: 'center', margin: '4px auto 10px' }}><Avatar name={user.name} color={user.avatar_color} size={72} /></div>
        <h1 className="section-title" style={{ marginBottom: 2 }}>{user.name}</h1>
        <div className="muted">{isDemo ? 'Demo account (expires in 24 hours)' : user.email}</div>
        <div className="flex gap8 items-center" style={{ justifyContent: 'center', marginTop: 8 }}>
          <StarIcon style={{ width: 15, height: 15, color: 'var(--gold)' }} />
          <b>{Number(user.rating).toFixed(2)}</b>
          <span className="pill" style={{ textTransform: 'capitalize' }}>{user.role}</span>
        </div>
      </div>

      {demo && <div className="banner warn" role="status"><span><b>{DEMO_COPY}</b></span></div>}

      <form className="card" onSubmit={save}>
        <div className="card-title">Profile</div>
        <Field label="Name" value={name} onChange={(e) => setName(e.target.value)} disabled={isDemo} maxLength={60} autoComplete="name"
          hint={isDemo ? 'Demo accounts cannot change that.' : undefined} />
        <Field label="Phone" type="tel" value={phone} onChange={(e) => setPhone(e.target.value)} disabled={isDemo} maxLength={24} autoComplete="tel" />
        {isDriver && (
          <Field label="Your hourly rate ($/hour, 30 to 100)" type="number" inputMode="decimal" min="30" max="100" step="1" value={rate}
            onChange={(e) => setRate(e.target.value)} error={rateBad ? 'Enter a rate between 30 and 100.' : undefined}
            hint="Used when riders hire you by the hour." />
        )}
        <button className="btn btn-primary" disabled={saving || rateBad}>{saving ? <Spinner label="Saving" /> : 'Save changes'}</button>
      </form>

      <div className="card">
        <div className="card-title">Appearance</div>
        <Segmented label="Theme" value={theme} onChange={setTheme}
          options={[{ value: 'dark', label: 'Dark', Icon: MoonIcon }, { value: 'light', label: 'Light', Icon: SunIcon }]} />
      </div>

      <InstallPrompt variant="card" />

      {isDriver && <DriverAccountSection toast={toast} />}

      {!isDriver && (
        <div className="card">
          <div className="flex gap8 items-center mb12">
            <SteeringIcon style={{ width: 22, height: 22, color: 'var(--accent)' }} />
            <div><div className="pay-name">Drive with RideshareB</div><div className="pay-sub">Take rides, deliveries and freight on your schedule.</div></div>
          </div>
          <button type="button" className="btn btn-dark" onClick={becomeDriver} disabled={isDemo}>Become a driver</button>
          {isDemo && <p className="muted small mt8">Demo accounts cannot change that. Use the demo driver login instead.</p>}
        </div>
      )}

      {demo && (
        <div className="card">
          <div className="card-title">Demo</div>
          <p className="muted small mb12">See the rider and driver apps side by side in one window.</p>
          <a className="btn btn-dark" href="/demo.html">Open the side-by-side demo</a>
        </div>
      )}

      {!isDemo && <SecuritySection toast={toast} />}

      <div className="card">
        <div className="card-title">Privacy</div>
        <ul className="muted small" style={{ paddingLeft: 18 }}>
          <li>We keep the minimum personal data needed to run your trips.</li>
          <li>Your driver sees your trip status, and your phone only if you allow it, while the trip is live.</li>
          <li>Location is only used when you tap &quot;Use my location&quot;.</li>
          <li>No analytics, no third-party scripts, no tracking cookies.</li>
        </ul>
        <p className="small mt8"><a href="/privacy.html" target="_blank" rel="noopener">Read the full privacy notice</a></p>
        {isDemo
          ? <p className="muted small mt12">Demo accounts and their data are removed automatically after 24 hours.</p>
          : <button type="button" className="btn btn-danger mt12" onClick={() => setDeleting(true)}>Delete my account</button>}
      </div>

      <button type="button" className="btn btn-ghost" onClick={() => { logout(); toast('Signed out', 'info'); }}>
        <LogoutIcon style={{ width: 18, height: 18 }} /> Sign out
      </button>
      <p className="center muted small mt16">RideshareB, by You See Solutions. Proof of concept.</p>
      <DeleteAccountSheet open={deleting} onClose={() => setDeleting(false)} toast={toast} />
    </div>
  );
}
