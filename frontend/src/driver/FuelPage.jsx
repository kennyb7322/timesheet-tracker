import { useState, useEffect, useCallback } from 'react';
import * as api from '../api/client';
import { Field, ConfirmSheet, PageLoader, Spinner } from '../components/shared';
import { formatMoney, formatDate } from '../format';
import { TrashIcon } from '../icons';

const today = () => new Date().toISOString().slice(0, 10);
const r2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

// Fuel tab: summary tiles, an add form and the log list with delete. Net after fuel comes from the earnings summary.
export default function FuelPage({ toast }) {
  const [summary, setSummary] = useState(null);
  const [logs, setLogs] = useState(null);
  const [net, setNet] = useState(null);
  const [form, setForm] = useState({ date: today(), gallons: '', price: '', total: '', odometer: '', station: '' });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [del, setDel] = useState(null);

  const load = useCallback(async () => {
    try {
      const [s, l, e] = await Promise.all([api.fuelSummary(), api.fuelList(100), api.earnings()]);
      setSummary(s); setLogs(l); setNet(e);
    } catch (e) { toast(e.message, 'error'); setLogs((x) => x || []); }
  }, [toast]);
  useEffect(() => { load(); }, [load]);

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const g = Number(form.gallons);
  const p = Number(form.price);
  const auto = g > 0 && p > 0 ? r2(g * p) : null;

  const add = async (e) => {
    e.preventDefault();
    setErr('');
    if (!(g > 0 && g <= 200)) { setErr('Gallons must be more than 0 and at most 200.'); return; }
    if (!(p > 0 && p <= 20)) { setErr('Price per gallon must be more than 0 and at most 20.'); return; }
    const body = { date: form.date || today(), gallons: g, price_per_gallon: p };
    if (form.total !== '') body.total = Number(form.total);
    if (form.odometer !== '') body.odometer = Math.trunc(Number(form.odometer));
    if (form.station.trim()) body.station = form.station.trim();
    setBusy(true);
    try {
      await api.fuelAdd(body);
      toast('Fuel log added', 'success');
      setForm({ date: today(), gallons: '', price: '', total: '', odometer: '', station: '' });
      load();
    } catch (ex) { setErr(ex.message); } finally { setBusy(false); }
  };

  const remove = async () => {
    setBusy(true);
    try { await api.fuelDelete(del.id); toast('Fuel log deleted', 'info'); setDel(null); load(); }
    catch (ex) { toast(ex.message, 'error'); } finally { setBusy(false); }
  };

  if (!summary || !logs) return <PageLoader label="Loading fuel log" />;
  return (
    <div className="page">
      <h1 className="section-title">Fuel log</h1>
      <p className="section-sub">Track fuel spend and see what you keep after fuel.</p>

      <div className="stat-grid">
        <div className="stat"><div className="num" data-testid="fuel-spend">{formatMoney(summary.spend)}</div><div className="lbl">Spend</div></div>
        <div className="stat"><div className="num">{Number(summary.gallons).toFixed(1)}</div><div className="lbl">Gallons</div></div>
        <div className="stat"><div className="num">{formatMoney(summary.avg_price)}</div><div className="lbl">Avg per gallon</div></div>
        <div className="stat"><div className="num">{summary.logs_count}</div><div className="lbl">Logs</div></div>
      </div>
      {net && (
        <div className="card">
          <div className="job-row"><span>Take-home</span><b className="money">{formatMoney(net.take_home)}</b></div>
          <div className="job-row"><span><b>Net after fuel</b></span><b className="money" data-testid="net-after-fuel" style={{ color: Number(net.net_after_fuel) < 0 ? 'var(--danger)' : 'var(--accent)' }}>{formatMoney(net.net_after_fuel)}</b></div>
        </div>
      )}

      <form className="card" onSubmit={add} aria-label="Add a fuel log">
        <div className="card-title">Add a fill-up</div>
        <Field label="Date" type="date" value={form.date} max={today()} onChange={set('date')} />
        <div className="flex gap8">
          <div className="grow"><Field label="Gallons" type="number" inputMode="decimal" step="any" min="0" value={form.gallons} onChange={set('gallons')} /></div>
          <div className="grow"><Field label="Price per gallon" type="number" inputMode="decimal" step="any" min="0" value={form.price} onChange={set('price')} /></div>
        </div>
        <Field label="Total (optional)" type="number" inputMode="decimal" step="any" min="0" value={form.total} onChange={set('total')}
          hint={auto != null ? `Worked out for you: ${formatMoney(auto)}` : 'Leave empty to use gallons x price.'} />
        <div className="flex gap8">
          <div className="grow"><Field label="Odometer (optional)" type="number" inputMode="numeric" step="1" min="0" value={form.odometer} onChange={set('odometer')} /></div>
          <div className="grow"><Field label="Station (optional)" value={form.station} maxLength={60} onChange={set('station')} autoComplete="off" /></div>
        </div>
        {err && <div className="banner error" role="alert">{err}</div>}
        <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? <Spinner label="Saving" /> : 'Add fuel log'}</button>
      </form>

      <div className="card">
        <div className="card-title">Recent fill-ups</div>
        {logs.length === 0 ? <p className="muted">No fuel logs yet.</p> : logs.map((l) => (
          <div key={l.id} className="job-row" data-testid="fuel-row">
            <div className="grow">
              <b>{formatDate(`${l.date}T12:00:00`)}{l.station ? ` - ${l.station}` : ''}</b>
              <div className="muted small">{Number(l.gallons).toFixed(2)} gal at {formatMoney(l.price_per_gallon)}{l.odometer != null ? `, odometer ${l.odometer}` : ''}</div>
            </div>
            <b className="money">{formatMoney(l.total)}</b>
            <button type="button" className="icon-btn" aria-label={`Delete fuel log of ${formatMoney(l.total)} on ${l.date}`} onClick={() => setDel(l)}><TrashIcon /></button>
          </div>
        ))}
      </div>
      <ConfirmSheet open={!!del} onClose={() => setDel(null)} onConfirm={remove} busy={busy} danger title="Delete this fuel log?" confirmLabel="Delete log" cancelLabel="Keep it">
        <p>{del ? `${formatMoney(del.total)} on ${del.date}` : ''} will be removed from your fuel spend.</p>
      </ConfirmSheet>
    </div>
  );
}
