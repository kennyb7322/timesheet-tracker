// Numeric stepper. `unit` is a small caption under the value. Buttons carry the field name for screen readers.
export default function Stepper({ value, onChange, min = 0, max = 99, step = 1, unit, label, format }) {
  const dec = () => onChange(Math.max(min, +(value - step).toFixed(2)));
  const inc = () => onChange(Math.min(max, +(value + step).toFixed(2)));
  return (
    <div className="stepper" role="group" aria-label={label}>
      <button type="button" onClick={dec} disabled={value <= min} aria-label={`Decrease ${label || 'value'}`}>-</button>
      <div className="val" aria-live="polite">{format ? format(value) : value}{unit && <small>{unit}</small>}</div>
      <button type="button" onClick={inc} disabled={value >= max} aria-label={`Increase ${label || 'value'}`}>+</button>
    </div>
  );
}
