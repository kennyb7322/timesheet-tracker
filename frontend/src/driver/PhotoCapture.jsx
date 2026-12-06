import { useId, useState } from 'react';
import { preparePhoto } from './photo';
import { CameraIcon, ImageIcon, CloseIcon } from '../icons';

// Take or choose a photo (the camera opens on phones), shrink it to <= 400 KB and hand the data URL to the parent.
export default function PhotoCapture({ label, photo, onPhoto, required = false, hint }) {
  const id = useId();
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const pick = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setErr('');
    setBusy(true);
    try { onPhoto(await preparePhoto(file)); }
    catch (ex) { setErr(ex.message); }
    finally { setBusy(false); }
  };

  return (
    <div className="field">
      <div className="label" id={`${id}-l`}>{label}{required ? ' (required)' : ' (optional)'}</div>
      {photo ? (
        <div className="photo-row">
          <img className="photo-thumb" src={photo.dataUrl} alt="Proof photo preview" />
          <div className="grow"><b>Photo ready</b><div className="muted small">{Math.round(photo.bytes / 1024)} KB, {photo.width} x {photo.height}</div></div>
          <button type="button" className="icon-btn" onClick={() => onPhoto(null)} aria-label="Remove photo"><CloseIcon /></button>
        </div>
      ) : (
        <div className="photo-choices">
          <div className="photo-btn-wrap">
            <span className="btn btn-dark" aria-hidden="true"><CameraIcon style={{ width: 20, height: 20 }} />{busy ? 'Preparing...' : 'Take photo'}</span>
            <input id={id} className="photo-file" type="file" accept="image/*" capture="environment" onChange={pick} aria-label={`${label}: take a photo with the camera`} />
          </div>
          <div className="photo-btn-wrap">
            <span className="btn btn-ghost" aria-hidden="true"><ImageIcon style={{ width: 20, height: 20 }} />Choose file</span>
            <input className="photo-file" type="file" accept="image/*" onChange={pick} aria-label={`${label}: choose a photo file`} />
          </div>
        </div>
      )}
      {err ? <div className="error" role="alert">{err}</div> : <div className="hint">{hint || 'The photo is shrunk on your device before it is sent.'}</div>}
    </div>
  );
}
