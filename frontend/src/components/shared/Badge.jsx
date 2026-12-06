import { kindLabel, statusLabel, formatDateTime } from '../../format';
import { CalendarIcon, CarIcon, PackageIcon, TruckIcon, UsersIcon } from '../../icons';

const KIND_ICON = { ride: CarIcon, delivery: PackageIcon, freight: TruckIcon };

export function KindBadge({ kind }) {
  const Icon = KIND_ICON[kind] || CarIcon;
  return <span className="badge kind"><Icon />{kindLabel(kind)}</span>;
}
export function StatusBadge({ status }) {
  return <span className={`badge ${status}`}>{statusLabel(status)}</span>;
}
export function ScheduledBadge({ at }) {
  return <span className="badge scheduled"><CalendarIcon />Scheduled{at ? ` ${formatDateTime(at)}` : ''}</span>;
}
export function RelayBadge() {
  return <span className="badge relay"><UsersIcon />Relay</span>;
}
export default function Badge({ tone = '', children }) {
  return <span className={`badge ${tone}`}>{children}</span>;
}
