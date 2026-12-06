import { useState, useEffect } from 'react';
import * as api from '../api/client';
import { useAuth } from '../auth';
import { useHealth } from '../health';
import { PageLoader } from './shared';
import { PayMethodPicker } from './booking';
import { payLabel, PAY_META } from '../payments';
import { WalletIcon } from '../icons';
import { formatMoney, formatDate, DEMO_COPY } from '../format';

const STATUS = { paid: 'Paid', pending: 'Pending', failed: 'Replaced' };

// Wallet tab: default payment method and payment history. No handles or deeplinks are ever shown here.
export default function PaymentsPage({ toast }) {
  const { user, patchUser } = useAuth();
  const { demo } = useHealth();
  const [methods, setMethods] = useState(null);
  const [history, setHistory] = useState(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api.paymentMethods().then(setMethods).catch(() => setMethods([]));
    api.paymentHistory().then(setHistory).catch(() => setHistory([]));
  }, []);

  const setDefault = async (m) => {
    setSaving(true);
    try {
      const u = await api.updateMe({ default_payment_method: m });
      patchUser(u);
      toast(`${payLabel(m)} is now your default`, 'success');
    } catch (e) { toast(e.message, 'error'); } finally { setSaving(false); }
  };

  return (
    <div className="page">
      <h1 className="section-title">Wallet</h1>
      <p className="section-sub">Pay with Cash App, Venmo, PayPal, Zelle, card or cash.</p>
      {demo && <div className="banner warn" role="status"><span><b>{DEMO_COPY}</b></span></div>}

      <div className="card">
        <div className="card-title">Default payment method</div>
        {!methods ? <PageLoader label="Loading methods" /> : (
          <PayMethodPicker methods={methods} value={user?.default_payment_method || 'cash'} onChange={setDefault} disabled={saving} />
        )}
        <p className="muted small mt8">Cash is always available. Other methods show &quot;Demo - simulated&quot; until the operator turns on real payments.</p>
      </div>

      <div className="card">
        <div className="card-title">Payment history</div>
        {!history ? <PageLoader label="Loading history" />
          : history.length === 0 ? (
            <div className="empty" style={{ padding: '20px 0' }}><WalletIcon /><p>No payments yet.</p></div>
          ) : history.map((p) => (
            <div key={p.id} className="row-between" style={{ padding: '10px 0', borderBottom: '1px solid var(--border-soft)' }}>
              <div className="flex gap8 items-center">
                <span className="pay-logo" style={{ background: PAY_META[p.method]?.bg, width: 30, height: 30, fontSize: '0.72rem' }} aria-hidden="true">{PAY_META[p.method]?.short}</span>
                <div>
                  <div className="pay-name">Trip #{p.ride_id}</div>
                  <div className="pay-sub">{formatDate(p.created_at)} - {payLabel(p.method)} - {STATUS[p.status] || p.status}{p.reference === 'demo' ? ' - Demo' : ''}</div>
                </div>
              </div>
              <b className="money">{formatMoney(p.amount)}</b>
            </div>
          ))}
      </div>
    </div>
  );
}
