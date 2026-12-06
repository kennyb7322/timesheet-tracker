import { PackageIcon, TruckIcon } from '../../icons';

// Seam: replaced by the delivery and freight booking forms. Kept as a small "coming up next" card until then.
export default function ServicePlaceholder({ kind }) {
  const Icon = kind === 'freight' ? TruckIcon : PackageIcon;
  const name = kind === 'freight' ? 'Freight' : 'Delivery';
  return (
    <div className="card coming">
      <Icon aria-hidden="true" />
      <h2 className="section-title">{name} is coming up next</h2>
      <p className="muted">
        {kind === 'freight'
          ? 'Cargo van by the trip or by the hour, no passengers.'
          : 'Send an object with a PIN handover, a chain-of-custody timeline, optional driver-to-driver relay, proof of delivery and a tracking link for the recipient.'}
      </p>
      <p className="muted small mt8">Rides are available now.</p>
    </div>
  );
}
