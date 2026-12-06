import { Sheet } from './Modal';
import Spinner from './Spinner';

// Small confirmation dialog for destructive or irreversible actions.
export default function ConfirmSheet({ open, title, children, confirmLabel = 'Confirm', cancelLabel = 'Keep it', danger = false, busy = false, onConfirm, onClose }) {
  return (
    <Sheet open={open} title={title} onClose={onClose}>
      <div className="mb12">{children}</div>
      <button type="button" className={`btn ${danger ? 'btn-danger' : 'btn-primary'}`} onClick={onConfirm} disabled={busy}>
        {busy ? <Spinner label="Working" /> : confirmLabel}
      </button>
      <button type="button" className="btn btn-ghost mt8" onClick={onClose} disabled={busy}>{cancelLabel}</button>
    </Sheet>
  );
}
