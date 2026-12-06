import { useState, useEffect } from 'react';
import * as api from '../../api/client';
import { useHealth } from '../../health';
import { Sheet, Spinner } from '../shared';
import { PayMethodPicker } from '../booking';
import { PAY_META, payLabel, DEMO_PAY } from '../../payments';
import { formatMoney } from '../../format';
import { CheckIcon } from '../../icons';

// Payment flow. Demo: simulated and labelled "Demo - no money moves" (no handle or deeplink shown).
// Live: handle methods show instructions and an "I paid" confirmation; card opens the hosted checkout.
export default function PaySheet({ ride, open, onClose, onPaid, toast }) {
  const { demo } = useHealth();
  const [methods, setMethods] = useState(null);
  const [method, setMethod] = useState(ride.payment_method);
  const [changing, setChanging] = useState(false);
  const [result, setResult] = useState(null);
  const [busy, setBusy] = useState(false);
  const amount = Number(ride.final_fare || ride.fare_estimate) + Number(ride.tip || 0);

  useEffect(() => {
    if (!open) return;
    setResult(null);
    setChanging(false);
    setMethod(ride.payment_method);
    api.paymentMethods().then(setMethods).catch(() => setMethods([]));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const start = async () => {
    setBusy(true);
    try {
      const r = await api.payRide(ride.id, method !== ride.payment_method ? method : undefined);
      setResult(r);
      if (r.payment_status === 'paid') { onPaid(); toast(r.demo ? DEMO_PAY : 'Payment complete. Thank you!', 'success'); }
    } catch (e) { toast(e.message, 'error'); } finally { setBusy(false); }
  };

  const confirm = async () => {
    setBusy(true);
    try {
      const r = await api.confirmPay(ride.id, {});
      setResult((cur) => ({ ...cur, ...r }));
      onPaid();
      toast('Payment recorded. Thank you!', 'success');
    } catch (e) { toast(e.message, 'error'); } finally { setBusy(false); }
  };

  const paid = result?.payment_status === 'paid';
  const live = result && !result.demo && !paid;

  return (
    <Sheet open={open} onClose={onClose} title={paid ? 'Payment complete' : 'Pay for your trip'}>
      {!result && (
        <>
          <div className="card">
            <div className="row-between"><span className="muted">Amount</span><b className="money" style={{ fontSize: '1.4rem' }}>{formatMoney(amount)}</b></div>
            <div className="row-between mt8">
              <span className="flex gap8 items-center">
                <span className="pay-logo" style={{ background: PAY_META[method]?.bg }} aria-hidden="true">{PAY_META[method]?.short}</span>
                <b>{payLabel(method)}</b>
              </span>
              <button type="button" className="btn-link" onClick={() => setChanging((c) => !c)}>Use a different method</button>
            </div>
            {demo && method !== 'cash' && <p className="demo-note mt8"><b>{DEMO_PAY}.</b> This payment is simulated.</p>}
          </div>
          {changing && <div className="mb12"><PayMethodPicker methods={methods || []} value={method} onChange={(m) => { setMethod(m); setChanging(false); }} /></div>}
          <button type="button" className="btn btn-primary" onClick={start} disabled={busy}>
            {busy ? <Spinner label="Working" /> : `Pay ${formatMoney(amount)}`}
          </button>
        </>
      )}

      {paid && (
        <div className="center">
          <CheckIcon style={{ width: 52, height: 52, color: 'var(--accent)' }} />
          <h3 className="section-title mt8">{formatMoney(result.amount ?? amount)} paid</h3>
          <p className="muted">{result.instructions || (result.demo ? DEMO_PAY : `Paid with ${result.label || payLabel(method)}.`)}</p>
          {result.demo && <p className="demo-note mt8"><b>{DEMO_PAY}</b></p>}
          <button type="button" className="btn btn-primary mt16" onClick={onClose}>Done</button>
        </div>
      )}

      {live && (
        <>
          <div className="card">
            <div className="row-between"><b>{result.label}</b><b className="money">{formatMoney(result.amount)}</b></div>
            {result.handle && <p className="mono mt8" style={{ fontSize: '1.1rem', overflowWrap: 'anywhere' }}>{result.handle}</p>}
            <p className="muted mt8">{result.instructions}</p>
          </div>
          {result.deeplink && <a className="btn btn-dark mb12" href={result.deeplink} target="_blank" rel="noreferrer">Open {result.label}</a>}
          {result.checkout_url && <a className="btn btn-primary mb12" href={result.checkout_url}>Continue to secure card checkout</a>}
          {result.confirm_required && !result.checkout_url && (
            <>
              <button type="button" className="btn btn-primary" onClick={confirm} disabled={busy}>{busy ? <Spinner label="Working" /> : 'I paid'}</button>
              <p className="muted small mt8">Handle payments run on trust: the driver sees this as self-reported until they see the transfer.</p>
            </>
          )}
        </>
      )}
    </Sheet>
  );
}
