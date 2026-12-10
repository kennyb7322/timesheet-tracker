import { useState, useEffect } from 'react';
import * as api from '../api/client';
import { KindBadge, Badge, PageLoader } from '../components/shared';
import { paymentLabel, canConfirmReceipt } from './util';
import { formatMoney, formatDate } from '../format';
import { InfoIcon } from '../icons';

const KINDS = ['ride', 'delivery', 'freight'];

// Earnings tab: take-home from paid jobs, money still to come, fuel and net after fuel, jobs by kind and the completed jobs list.
export default function DriverEarnings({ toast, goTab }) {
  const [stats, setStats] = useState(null);
  const [jobs, setJobs] = useState(null);
  const [busyId, setBusyId] = useState(0);

  useEffect(() => {
    let alive = true;
    api.earnings().then((s) => alive && setStats(s)).catch((e) => toast(e.message, 'error'));
    api.drivingRides({ scope: 'past' }).then((r) => alive && setJobs(r.filter((x) => x.status === 'completed'))).catch(() => alive && setJobs([]));
    return () => { alive = false; };
  }, [toast]);

  const received = async (id) => {
    setBusyId(id);
    try {
      await api.payReceived(id);
      toast('Marked as received. Thank you!', 'success');
      setJobs((list) => list.map((j) => (j.id === id ? { ...j, payment_status: 'paid', payment_reference: 'driver-confirmed' } : j)));
      api.earnings().then(setStats).catch(() => {});
    } catch (e) { toast(e.message, 'error'); } finally { setBusyId(0); }
  };

  if (!stats || !jobs) return <PageLoader label="Loading earnings" />;
  const byKind = stats.jobs_by_kind || {};

  return (
    <div className="page">
      <h1 className="section-title">Earnings</h1>
      <p className="section-sub">Take-home counts jobs the rider has paid for, after the 15% service fee, plus tips.</p>

      <div className="stat-grid">
        <div className="stat"><div className="num">{formatMoney(stats.take_home)}</div><div className="lbl">Take-home</div></div>
        <div className="stat"><div className="num">{stats.paid_trips}</div><div className="lbl">Paid jobs</div></div>
        <div className="stat"><div className="num">{formatMoney(stats.gross)}</div><div className="lbl">Gross</div></div>
        <div className="stat"><div className="num">{formatMoney(stats.tips)}</div><div className="lbl">Tips</div></div>
      </div>

      <div className="card">
        <div className="card-title">Still to come</div>
        <div className="job-row"><span>Awaiting payment</span><b className="money">{formatMoney(stats.unpaid_gross)}</b></div>
        <div className="job-row"><span>Tips recorded outside the app</span><b className="money">{formatMoney(stats.unsettled_tips)}</b></div>
        <p className="muted small mt8"><InfoIcon style={{ width: 14, height: 14, verticalAlign: 'text-bottom' }} /> Settle recorded tips directly with the rider.</p>
      </div>

      <div className="card">
        <div className="card-title">Fuel</div>
        <div className="job-row"><span>Service fee (15%)</span><b className="money">{formatMoney(stats.service_fee)}</b></div>
        <div className="job-row"><span>Fuel spend</span><b className="money">{formatMoney(stats.fuel_spend)}</b></div>
        <div className="job-row"><span><b>Net after fuel</b></span><b className="money" style={{ color: Number(stats.net_after_fuel) < 0 ? 'var(--danger)' : 'var(--accent)' }}>{formatMoney(stats.net_after_fuel)}</b></div>
        <button type="button" className="btn btn-ghost btn-sm mt8" onClick={() => goTab?.('fuel')}>Open the fuel log</button>
      </div>

      <div className="card">
        <div className="card-title">Jobs by kind ({stats.completed_trips} completed)</div>
        <div className="job-row" role="list" style={{ display: 'flex', flexWrap: 'wrap', gap: 10, borderBottom: 0 }}>
          {KINDS.map((k) => <span key={k} role="listitem" className="flex gap8 items-center"><KindBadge kind={k} /><b data-testid={`kind-${k}`}>{byKind[k] || 0}</b></span>)}
        </div>
      </div>

      <div className="card">
        <div className="card-title">Completed jobs</div>
        {jobs.length === 0 ? <p className="muted">No completed jobs yet.</p> : jobs.map((r) => {
          const pay = paymentLabel(r);
          return (
            <div key={r.id} className="job-row">
              <div className="grow">
                <div className="flex gap8 wrap items-center mb8"><KindBadge kind={r.kind} /><span className="muted small">{formatDate(r.completed_at || r.created_at)}</span></div>
                <div className="small">{r.pickup_address}{r.dropoff_address ? ` to ${r.dropoff_address}` : ''}</div>
                <div className="mt8"><Badge tone={pay.tone}>{pay.text}</Badge></div>
                {canConfirmReceipt(r) && (
                  <button type="button" className="btn btn-dark btn-sm mt8" onClick={() => received(r.id)} disabled={busyId === r.id}>
                    I received the payment
                  </button>
                )}
              </div>
              <b className="money">{formatMoney(r.final_fare || r.fare_estimate)}</b>
            </div>
          );
        })}
        <p className="muted small mt8">The app cannot see cash or Cash App, Venmo, PayPal and Zelle transfers. Those jobs count as paid once you confirm the money arrived.</p>
      </div>
    </div>
  );
}
