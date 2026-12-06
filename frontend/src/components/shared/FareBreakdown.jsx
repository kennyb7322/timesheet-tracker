import { formatMoney } from '../../format';

// Renders Quote/Receipt `lines`. `kind` says whether the total is an estimate or a maximum.
export default function FareBreakdown({ lines = [], total, tip = 0, label = 'Total', note }) {
  return (
    <div>
      {lines.map((l) => (
        <div className="fare-line" key={l.key + l.label}><span>{l.label}</span><span>{formatMoney(l.amount)}</span></div>
      ))}
      {tip > 0 && <div className="fare-line"><span>Tip</span><span>{formatMoney(tip)}</span></div>}
      <div className="fare-line total"><span>{label}</span><span>{formatMoney(Number(total) + Number(tip || 0))}</span></div>
      {note && <p className="muted small mt8">{note}</p>}
    </div>
  );
}
