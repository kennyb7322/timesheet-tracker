import { useState, useEffect, useCallback } from 'react';
import * as api from '../api/client';
import { Sheet, Field, ConfirmSheet, Spinner } from '../components/shared';
import { tierLabel, vehicleLabel } from '../format';
import { CarIcon, TruckIcon, PlusIcon, TrashIcon } from '../icons';

const TIERS = [['standard', 'Standard car'], ['xl', 'XL (SUV or van)'], ['lux', 'Lux'], ['cargo', 'Cargo van']];
const SEATS = { standard: 4, xl: 6, lux: 4, cargo: 2 };
const BLANK = { make: '', model: '', year: String(new Date().getFullYear() - 3), color: '', plate: '', seats: '4', tier: 'standard' };

// Vehicles in the driver's Account: list, add (including a cargo van) and delete (blocked while a live job uses it).
export default function VehiclesSection({ toast }) {
  const [vehicles, setVehicles] = useState(null);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState(BLANK);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [del, setDel] = useState(null);

  const load = useCallback(() => api.myVehicles().then(setVehicles).catch((e) => { toast(e.message, 'error'); setVehicles([]); }), [toast]);
  useEffect(() => { load(); }, [load]);

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.value }));
  const setTier = (e) => { const tier = e.target.value; setForm((f) => ({ ...f, tier, seats: String(SEATS[tier]) })); };

  const add = async (e) => {
    e.preventDefault();
    setErr('');
    if (!form.make.trim() || !form.model.trim()) { setErr('Add the make and model.'); return; }
    setBusy(true);
    try {
      await api.addVehicle({
        make: form.make.trim(), model: form.model.trim(), year: Number(form.year) || undefined, color: form.color.trim(),
        plate: form.plate.trim(), seats: Number(form.seats) || undefined, tier: form.tier,
      });
      toast('Vehicle added', 'success');
      setAdding(false); setForm(BLANK); load();
    } catch (ex) { setErr(ex.message); } finally { setBusy(false); }
  };

  const remove = async () => {
    setBusy(true);
    try { await api.deleteVehicle(del.id); toast('Vehicle removed', 'info'); setDel(null); load(); }
    catch (ex) { toast(ex.message, 'error'); setDel(null); } finally { setBusy(false); }
  };

  return (
    <div className="card" id="vehicles">
      <div className="row-between mb12">
        <div className="card-title" style={{ margin: 0 }}>Your vehicles</div>
        <button type="button" className="btn btn-dark btn-sm" onClick={() => { setErr(''); setAdding(true); }}><PlusIcon style={{ width: 16, height: 16 }} />Add</button>
      </div>
      {vehicles === null ? <Spinner label="Loading vehicles" /> : vehicles.length === 0 ? (
        <p className="muted">No vehicles yet. Add one to go online. A cargo van takes freight jobs.</p>
      ) : (
        <ul style={{ listStyle: 'none' }}>
          {vehicles.map((v) => (
            <li key={v.id} className="job-row" data-testid="vehicle-row">
              <div className="flex gap12 items-center grow">
                <span className="tier-ico">{v.tier === 'cargo' ? <TruckIcon /> : <CarIcon />}</span>
                <div>
                  <div className="pay-name">{vehicleLabel(v)}{v.year ? `, ${v.year}` : ''}</div>
                  <div className="pay-sub">{tierLabel(v.tier)}{v.plate ? ` - ${v.plate}` : ''} - {v.seats} seats{v.is_default ? ' - default' : ''}</div>
                </div>
              </div>
              <button type="button" className="icon-btn" aria-label={`Remove ${vehicleLabel(v)}`} onClick={() => setDel(v)}><TrashIcon /></button>
            </li>
          ))}
        </ul>
      )}

      <Sheet open={adding} onClose={() => setAdding(false)} title="Add a vehicle">
        <form onSubmit={add}>
          <div className="flex gap8">
            <div className="grow"><Field label="Make" value={form.make} maxLength={40} onChange={set('make')} placeholder="Toyota" autoComplete="off" /></div>
            <div className="grow"><Field label="Model" value={form.model} maxLength={40} onChange={set('model')} placeholder="Camry" autoComplete="off" /></div>
          </div>
          <div className="flex gap8">
            <div className="grow"><Field label="Year" type="number" inputMode="numeric" value={form.year} onChange={set('year')} /></div>
            <div className="grow"><Field label="Colour" value={form.color} maxLength={24} onChange={set('color')} placeholder="Silver" autoComplete="off" /></div>
          </div>
          <div className="flex gap8">
            <div className="grow"><Field label="Plate" value={form.plate} maxLength={12} onChange={set('plate')} placeholder="ABC1234" autoComplete="off" /></div>
            <div className="grow"><Field label="Seats" type="number" inputMode="numeric" min="1" max="15" value={form.seats} onChange={set('seats')} /></div>
          </div>
          <Field as="select" label="Vehicle type" value={form.tier} onChange={setTier}>
            {TIERS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </Field>
          {err && <div className="banner error" role="alert">{err}</div>}
          <button type="submit" className="btn btn-primary" disabled={busy}>{busy ? <Spinner label="Saving" /> : 'Add vehicle'}</button>
        </form>
      </Sheet>
      <ConfirmSheet open={!!del} onClose={() => setDel(null)} onConfirm={remove} busy={busy} danger title="Remove this vehicle?" confirmLabel="Remove vehicle" cancelLabel="Keep it">
        <p>{del ? vehicleLabel(del) : ''} will be removed. A vehicle in use by a live job cannot be removed.</p>
      </ConfirmSheet>
    </div>
  );
}
