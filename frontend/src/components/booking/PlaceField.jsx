import { useId, useState } from 'react';
import { Sheet } from '../shared';
import { QUICK_PLACES } from '../../places';
import { PinIcon, LocateIcon } from '../../icons';

// Address field with a place picker (quick places with coordinates + recent addresses) and an optional "Use my location" tap.
// value = { address, lat, lng }. Typing drops the coordinates (the trip is then priced from an estimate).
export default function PlaceField({ label, value, onChange, placeholder, recent = [], locate = false, hint, required }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const [geoMsg, setGeoMsg] = useState('');
  const [busy, setBusy] = useState(false);

  const pickPlace = (p) => { onChange({ address: p.address, lat: p.lat, lng: p.lng }); setOpen(false); };
  const pickRecent = (a) => { onChange({ address: a, lat: null, lng: null }); setOpen(false); };

  const useMyLocation = () => {
    setGeoMsg('');
    if (!navigator.geolocation) { setGeoMsg('Location is not available on this device. Type an address or pick a place.'); return; }
    setBusy(true);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setBusy(false);
        onChange({ address: 'Current location (approx.)', lat: +pos.coords.latitude.toFixed(5), lng: +pos.coords.longitude.toFixed(5) });
      },
      () => { setBusy(false); setGeoMsg('Location permission was not granted. Type an address or pick a place.'); },
      { enableHighAccuracy: false, timeout: 10000, maximumAge: 60000 },
    );
  };

  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <div className="input-row">
        <input id={id} className="input" value={value.address} placeholder={placeholder} required={required} maxLength={200}
          autoComplete="street-address" aria-describedby={`${id}-h`}
          onChange={(e) => onChange({ address: e.target.value, lat: null, lng: null })} />
        <button type="button" className="icon-btn" style={{ width: 48, height: 48 }} aria-label={`Pick ${label.toLowerCase()} from places`} onClick={() => setOpen(true)}><PinIcon /></button>
      </div>
      <div id={`${id}-h`} className="hint">
        {value.lat != null ? 'Map point set: the distance is worked out for you.' : hint}
      </div>
      {locate && (
        <button type="button" className="btn-link" onClick={useMyLocation} disabled={busy}>
          <LocateIcon style={{ width: 16, height: 16, verticalAlign: 'text-bottom', marginRight: 4 }} />{busy ? 'Finding you...' : 'Use my location'}
        </button>
      )}
      {geoMsg && <div className="error" role="alert">{geoMsg}</div>}

      <Sheet open={open} onClose={() => setOpen(false)} title={`Pick ${label.toLowerCase()}`}>
        <div className="card-title">Popular places</div>
        <div className="col gap8">
          {QUICK_PLACES.map((p) => (
            <button key={p.id} type="button" className="car-opt" onClick={() => pickPlace(p)}>
              <PinIcon style={{ width: 20, height: 20, color: 'var(--accent)', flex: 'none' }} />
              <span><b>{p.name}</b><br /><span className="muted small">{p.city}, CA</span></span>
            </button>
          ))}
        </div>
        {recent.length > 0 && (
          <>
            <div className="card-title mt16">Recent addresses</div>
            <div className="col gap8">
              {recent.map((a) => (
                <button key={a} type="button" className="car-opt" onClick={() => pickRecent(a)}>
                  <PinIcon style={{ width: 20, height: 20, color: 'var(--text-muted)', flex: 'none' }} />
                  <span>{a}</span>
                </button>
              ))}
            </div>
          </>
        )}
      </Sheet>
    </div>
  );
}
