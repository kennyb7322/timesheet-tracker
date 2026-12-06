import { useState } from 'react';
import { useInstall } from './installStore';
import IosInstallSheet from './IosInstallSheet';
import { DownloadIcon, CloseIcon } from '../icons';

const KEY = 'rb_install_dismissed';
const wasDismissed = () => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } };

// Install call to action: native prompt where the browser offers one, an instruction sheet on iOS Safari, nothing when installed.
// variant "card" (Account page) or "banner" (dismissible strip on the Ride tab).
export default function InstallPrompt({ variant = 'card' }) {
  const { canPrompt, showIosHelp, standalone, prompt } = useInstall();
  const [sheet, setSheet] = useState(false);
  const [hidden, setHidden] = useState(variant === 'banner' && wasDismissed());

  if (hidden || (!canPrompt && !showIosHelp)) {
    if (variant === 'card' && standalone) return <p className="muted small center">RideshareB is installed on this device.</p>;
    return null;
  }

  const act = () => (canPrompt ? prompt() : setSheet(true));
  const dismiss = () => { try { localStorage.setItem(KEY, '1'); } catch { /* ignore */ } setHidden(true); };

  return (
    <>
      <div className={variant === 'banner' ? 'banner ok' : 'card'}>
        <DownloadIcon style={{ width: 22, height: 22, flex: 'none', color: 'var(--accent)' }} />
        <div className="grow">
          <div className="pay-name">Install RideshareB</div>
          <div className="pay-sub">{canPrompt ? 'Add it to your device for one-tap access.' : 'Add it to your Home Screen for one-tap access.'}</div>
          <button type="button" className="btn btn-dark btn-sm mt8" onClick={act}>{canPrompt ? 'Install app' : 'How to install'}</button>
        </div>
        {variant === 'banner' && <button type="button" className="icon-btn" aria-label="Dismiss install suggestion" onClick={dismiss}><CloseIcon /></button>}
      </div>
      <IosInstallSheet open={sheet} onClose={() => setSheet(false)} />
    </>
  );
}
