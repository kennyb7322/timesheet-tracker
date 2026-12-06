import { Sheet } from '../components/shared/Modal';
import { ShareIcon, PlusIcon } from '../icons';

// Safari on iPhone/iPad has no install prompt: explain Share -> Add to Home Screen.
export default function IosInstallSheet({ open, onClose }) {
  return (
    <Sheet open={open} onClose={onClose} title="Add RideshareB to your Home Screen">
      <ol className="col gap12" style={{ paddingLeft: 20 }}>
        <li>Open this page in <b>Safari</b>.</li>
        <li>Tap the <b>Share</b> button <ShareIcon style={{ width: 18, height: 18, verticalAlign: 'text-bottom' }} /> in the toolbar.</li>
        <li>Scroll down and tap <b>Add to Home Screen</b> <PlusIcon style={{ width: 18, height: 18, verticalAlign: 'text-bottom' }} />.</li>
        <li>Tap <b>Add</b>. RideshareB then opens like an app.</li>
      </ol>
      <button type="button" className="btn btn-primary mt16" onClick={onClose}>Got it</button>
    </Sheet>
  );
}
