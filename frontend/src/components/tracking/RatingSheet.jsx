import { useState } from 'react';
import * as api from '../../api/client';
import { Sheet, Spinner } from '../shared';
import { StarIcon } from '../../icons';
import { formatMoney } from '../../format';

const PRESETS = [0, 2, 5, 10];
const STAR_WORDS = ['', 'Poor', 'Fair', 'Good', 'Very good', 'Excellent'];

// Stars, tip presets (0/2/5/10 or custom) and an optional comment. A tip is charged only before any payment exists.
export default function RatingSheet({ ride, open, onClose, onRated, toast }) {
  const [stars, setStars] = useState(5);
  const [tip, setTip] = useState(0);
  const [custom, setCustom] = useState('');
  const [comment, setComment] = useState('');
  const [busy, setBusy] = useState(false);
  const alreadyPaying = ride.payment_status === 'paid' || ride.payment_status === 'pending';
  const tipValue = custom !== '' ? Math.min(100, Math.max(0, Number(custom) || 0)) : tip;
  const name = ride.driver?.name || 'your driver';

  const send = async () => {
    setBusy(true);
    try {
      const r = await api.rateRide(ride.id, stars, Math.round(tipValue * 100) / 100, comment.trim());
      if (tipValue > 0) toast(r.tip_charged ? `Tip of ${formatMoney(tipValue)} added to your payment` : 'Tip recorded - settle directly with your driver', r.tip_charged ? 'success' : 'info');
      else toast('Thanks for rating', 'success');
      onRated(r);
      onClose();
    } catch (e) {
      if (e.status === 409) { onRated({ already: true }); onClose(); }
      toast(e.message, e.status === 409 ? 'info' : 'error');
    } finally { setBusy(false); }
  };

  return (
    <Sheet open={open} onClose={onClose} title={`Rate ${name}`}>
      <div className="stars" role="radiogroup" aria-label="Rating">
        {[1, 2, 3, 4, 5].map((n) => (
          <button key={n} type="button" role="radio" aria-checked={stars === n} aria-label={`${n} star${n > 1 ? 's' : ''}`} className="icon-btn"
            style={{ border: 'none', background: 'none', width: 48, height: 48, color: n <= stars ? 'var(--gold)' : 'var(--text-muted)' }} onClick={() => setStars(n)}>
            <StarIcon style={{ width: 34, height: 34 }} />
          </button>
        ))}
      </div>
      <p className="center muted small mb12" role="status">{stars} of 5 stars - {STAR_WORDS[stars]}</p>
      <div className="card-title">Add a tip (optional)</div>
      <div className="chip-grid mb12" role="group" aria-label="Tip amount">
        {PRESETS.map((p) => (
          <button key={p} type="button" className="chip" aria-pressed={custom === '' && tip === p} onClick={() => { setTip(p); setCustom(''); }}>
            {p === 0 ? 'No tip' : formatMoney(p)}
          </button>
        ))}
      </div>
      <div className="field">
        <label htmlFor="tip-custom">Custom tip ($0 to $100)</label>
        <input id="tip-custom" className="input" type="number" inputMode="decimal" min="0" max="100" step="0.5" value={custom} onChange={(e) => setCustom(e.target.value)} placeholder="0.00" />
        <div className="hint">{alreadyPaying
          ? 'This trip is already paid or being paid, so a tip is recorded and settled directly with your driver.'
          : 'The tip is added to what you pay and goes 100% to your driver.'}</div>
      </div>
      <div className="field">
        <label htmlFor="rate-comment">Comment (optional)</label>
        <textarea id="rate-comment" className="input" maxLength={200} value={comment} onChange={(e) => setComment(e.target.value)} />
      </div>
      <button type="button" className="btn btn-primary" onClick={send} disabled={busy}>{busy ? <Spinner label="Working" /> : 'Submit'}</button>
    </Sheet>
  );
}
