import PlaceField from './PlaceField';
import { PlusIcon, CloseIcon } from '../../icons';

export const MAX_STOPS = 8;
export const STOP_FEE = 1.5;

// Up to 8 intermediate stops, $1.50 each.
export default function StopsEditor({ stops, onChange, recent }) {
  const set = (i, v) => onChange(stops.map((s, j) => (j === i ? v : s)));
  const remove = (i) => onChange(stops.filter((_, j) => j !== i));
  return (
    <div>
      {stops.map((s, i) => (
        <div key={i} className="flex gap8" style={{ alignItems: 'flex-start' }}>
          <div className="grow">
            <PlaceField label={`Stop ${i + 1}`} value={s} onChange={(v) => set(i, v)} placeholder="Address or place" recent={recent} />
          </div>
          <button type="button" className="icon-btn" style={{ marginTop: 28, width: 48, height: 48 }} onClick={() => remove(i)} aria-label={`Remove stop ${i + 1}`}><CloseIcon /></button>
        </div>
      ))}
      {stops.length < MAX_STOPS && (
        <button type="button" className="btn btn-ghost btn-sm" onClick={() => onChange([...stops, { address: '', lat: null, lng: null }])}>
          <PlusIcon style={{ width: 16, height: 16 }} /> Add a stop (+$1.50)
        </button>
      )}
    </div>
  );
}
