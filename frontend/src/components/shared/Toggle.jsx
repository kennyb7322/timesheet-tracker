import { useId } from 'react';

// Labelled on/off switch (role="switch").
export default function Toggle({ checked, onChange, label, hint }) {
  const id = useId();
  return (
    <div className="switch-row">
      <div className="grow">
        <div id={`${id}-l`} className="pay-name">{label}</div>
        {hint && <div id={`${id}-h`} className="pay-sub">{hint}</div>}
      </div>
      <button type="button" role="switch" aria-checked={checked} aria-labelledby={`${id}-l`} aria-describedby={hint ? `${id}-h` : undefined}
        className="switch-hit" onClick={() => onChange(!checked)}>
        <span className="switch" aria-hidden="true" />
      </button>
    </div>
  );
}
