import { useId } from 'react';

// Distance for single trips. With two map points the server computes it; otherwise the rider gives an estimate.
export default function DistanceField({ coordinates, serverMiles, miles, onMiles }) {
  const id = useId();
  if (coordinates) {
    return (
      <p className="banner info" role="status">
        {serverMiles ? `${serverMiles} mi between the map points (road distance estimate)` : 'Working out the distance between the map points...'}
      </p>
    );
  }
  const clamp = (v) => Math.min(500, Math.max(0.5, Math.round(v * 2) / 2));
  return (
    <div className="field">
      <label htmlFor={id}>Estimated distance (mi)</label>
      <div className="stepper" style={{ justifyContent: 'flex-start' }}>
        <button type="button" aria-label="Decrease estimated distance" onClick={() => onMiles(clamp(miles - 0.5))} disabled={miles <= 0.5}>-</button>
        <input id={id} className="input mono" type="number" inputMode="decimal" min="0.5" max="500" step="0.5" value={miles}
          style={{ width: 110, textAlign: 'center', fontWeight: 800 }}
          onChange={(e) => onMiles(e.target.value === '' ? '' : Number(e.target.value))}
          onBlur={() => onMiles(clamp(Number(miles) || 4.5))} />
        <button type="button" aria-label="Increase estimated distance" onClick={() => onMiles(clamp(Number(miles) + 0.5))} disabled={miles >= 500}>+</button>
      </div>
      <div className="hint">Typed addresses are not looked up. Enter your best estimate. Drivers see the distance and fare before accepting.</div>
    </div>
  );
}
