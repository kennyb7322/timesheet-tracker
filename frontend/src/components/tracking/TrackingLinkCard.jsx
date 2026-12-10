import { copyText, shareOrCopy } from '../../clipboard';
import { ShareIcon, CopyIcon } from '../../icons';

// The public tracking link of a trip: progress only (no PINs, no exact addresses). Copy or share it with anyone who should follow the trip.
export default function TrackingLinkCard({ ride, toast, what = 'trip', title = 'Tracking link' }) {
  const link = ride.share_token ? `${window.location.origin}/?track=${ride.share_token}` : '';
  if (!link) return null;
  const copyLink = async () => { const ok = await copyText(link); toast(ok ? 'Tracking link copied' : 'Could not copy the link', ok ? 'info' : 'error'); };
  const share = async () => {
    const r = await shareOrCopy({ title: `Track my ${what}`, text: `Follow this ${what} on RideshareB`, url: link });
    if (r === 'copied') toast('Tracking link copied', 'info');
    else if (r === 'failed') toast('Could not share the link', 'error');
  };
  return (
    <div className="card">
      <div className="card-title">{title}</div>
      <p className="muted small mb8">Anyone with this link sees progress only: no PINs, no exact addresses.</p>
      <p className="mono small link-box" data-testid="track-link">{link}</p>
      <div className="flex gap8 mt8">
        <button type="button" className="btn btn-dark btn-sm" onClick={copyLink}><CopyIcon style={{ width: 16, height: 16 }} /> Copy link</button>
        <button type="button" className="btn btn-dark btn-sm" onClick={share}><ShareIcon style={{ width: 16, height: 16 }} /> Share</button>
      </div>
    </div>
  );
}
