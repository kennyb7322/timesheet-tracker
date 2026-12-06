import { CopyIcon } from '../../icons';

// A 4-digit PIN with spaced digits that screen readers read one by one.
export default function PinCard({ title, pin, hint, onCopy }) {
  if (!pin) return null;
  const digits = String(pin).split('');
  return (
    <div className="card" style={{ marginBottom: 10 }}>
      <div className="card-title">{title}</div>
      <div className="row-between">
        <div className="pin-digits" role="img" aria-label={`${title}: ${digits.join(' ')}`}>
          {digits.map((d, i) => <span key={i} aria-hidden="true">{d}</span>)}
        </div>
        <button type="button" className="icon-btn" aria-label={`Copy ${title}`} onClick={() => onCopy?.(pin)}><CopyIcon /></button>
      </div>
      {hint && <p className="muted small mt8">{hint}</p>}
    </div>
  );
}
