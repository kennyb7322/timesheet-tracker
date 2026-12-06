import { PAY_META, PAY_ORDER } from '../../payments';

// Payment method choice. Availability and notes come from /payments/methods; no handles are ever shown.
export default function PayMethodPicker({ methods, value, onChange, disabled }) {
  const byKey = Object.fromEntries((methods || []).map((m) => [m.method, m]));
  return (
    <div className="pay-grid" role="group" aria-label="Payment method">
      {PAY_ORDER.map((key) => {
        const meta = PAY_META[key];
        const info = byKey[key];
        const selectable = info ? info.selectable : key === 'cash';
        const note = info ? info.note : '';
        return (
          <button key={key} type="button" className="pay-chip" aria-pressed={value === key} disabled={disabled || !selectable} onClick={() => onChange(key)}>
            <span className="pay-logo" style={{ background: meta.bg }} aria-hidden="true">{meta.short}</span>
            <span>
              <span className="pay-name">{info?.label || meta.label}</span><br />
              <span className="pay-sub">{selectable ? (note || meta.sub) : 'Not available'}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
}
