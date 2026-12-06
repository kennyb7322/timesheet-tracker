import { Spinner } from '../shared';
import { StarIcon } from '../../icons';
import { tierLabel, vehicleLabel, initial, formatMoney } from '../../format';

// "Find a car": nearby live drivers. Picking one locks the tier to that driver's vehicle and sends preferred_driver_id.
export default function FindCar({ drivers, loading, selectedId, onSelect, hourly, demo }) {
  return (
    <div>
      {loading && !drivers.length && <div className="center-load" style={{ padding: 20 }}><Spinner label="Looking for nearby cars" /></div>}
      {!loading && drivers.length === 0 && <p className="muted small">No cars are online near this pickup right now. You can still request a ride.</p>}
      <div className="car-list">
        {drivers.map((d) => {
          const selected = d.id === selectedId;
          return (
            <button key={d.id} type="button" className="car-opt" aria-pressed={selected} onClick={() => onSelect(selected ? null : d)}>
              <span className="avatar" style={{ background: d.avatar_color }} aria-hidden="true">{initial(d.name)}</span>
              <span className="grow">
                <b>{d.name}</b>{' '}
                <span className="pay-sub"><StarIcon style={{ width: 12, height: 12, color: 'var(--gold)', verticalAlign: 'text-top' }} /> {Number(d.rating).toFixed(2)}</span><br />
                <span className="pay-sub">{vehicleLabel(d.vehicle)} - {tierLabel(d.vehicle?.tier)}</span>
              </span>
              <span style={{ textAlign: 'right' }}>
                <b className="mono">{d.eta_min} min</b><br />
                <span className="pay-sub">{hourly ? `${formatMoney(d.hourly_rate)}/hr` : `${d.distance_mi} mi away`}</span>
              </span>
            </button>
          );
        })}
      </div>
      {selectedId && <p className="muted small mt8">Your chosen driver gets first look for 2 minutes, then other drivers can accept.</p>}
      {demo && <p className="muted small mt8">Demo drivers are simulated near your pickup.</p>}
    </div>
  );
}
