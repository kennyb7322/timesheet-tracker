import { useId } from 'react';

// Four-digit PIN entry: one labelled numeric input, digits shown large and spaced. PINs are strings ("0042"), never numbers.
export default function PinEntry({ label, value, onChange, hint, error, autoFocus = false, name = 'pin' }) {
  const id = useId();
  return (
    <div className="field">
      <label htmlFor={id}>{label}</label>
      <input id={id} name={name} className="input pin-input mono" inputMode="numeric" pattern="[0-9]{4}" maxLength={4} autoComplete="one-time-code"
        value={value} autoFocus={autoFocus} data-autofocus={autoFocus ? '' : undefined} aria-invalid={error ? 'true' : undefined} aria-describedby={`${id}-d`} placeholder="0000"
        onChange={(e) => onChange(e.target.value.replace(/\D/g, '').slice(0, 4))} />
      <div id={`${id}-d`} className={error ? 'error' : 'hint'} role={error ? 'alert' : undefined}>{error || hint}</div>
    </div>
  );
}
