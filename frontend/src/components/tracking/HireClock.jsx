import { useNow } from '../shared';
import { formatClock, formatHours } from '../../format';

// Elapsed and remaining time of an hourly hire, from started_at and duration_hours.
export default function HireClock({ ride }) {
  const running = ride.status === 'in_progress' && !!ride.started_at;
  const now = useNow(running);
  const booked = ride.duration_hours * 3600;
  const elapsed = running ? (now - new Date(ride.started_at).getTime()) / 1000 : 0;
  return (
    <div>
      <div className="clock" role="timer" aria-label="Hire clock">
        <div><div className="num">{formatClock(elapsed)}</div><div className="lbl">Elapsed</div></div>
        <div><div className="num">{formatHours(ride.duration_hours).replace(' hours', 'h').replace(' hour', 'h')}</div><div className="lbl">Booked</div></div>
        <div><div className="num">{formatClock(Math.max(0, booked - elapsed))}</div><div className="lbl">Remaining</div></div>
      </div>
      {!running && <p className="muted small mt8">The clock starts when your driver starts the trip.</p>}
    </div>
  );
}
