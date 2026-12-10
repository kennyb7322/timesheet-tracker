import { useState, useEffect, useRef } from 'react';
import * as api from '../api/client';
import { useAuth } from '../auth';
import { Segmented, PageLoader, KindBadge, StatusBadge, ScheduledBadge } from './shared';
import BookingFlow from './BookingFlow';
import RideTracking from './RideTracking';
import InstallPrompt from '../pwa/InstallPrompt';
import { pushLayer, popLayer } from '../nav';
import { DeliveryBooking, FreightBooking } from '../booking';
import { CarIcon, PackageIcon, TruckIcon, ChevronIcon } from '../icons';
import { formatMoney } from '../format';

const OPEN = ['requested', 'accepted', 'arriving', 'in_progress'];
const SERVICES = [
  { value: 'ride', label: 'Ride', Icon: CarIcon },
  { value: 'deliver', label: 'Deliver', Icon: PackageIcon },
  { value: 'freight', label: 'Freight', Icon: TruckIcon },
];

// Rider Ride tab: booking (Ride | Deliver | Freight) or the tracking view of a chosen trip.
export default function RiderHome({ toast, focusRide, clearFocus, intent, clearIntent }) {
  const { user } = useAuth();
  const [service, setService] = useState(intent?.go || 'ride');
  const [startGo] = useState(intent?.go || null); // a ?go= deep link means "book": do not jump into an open trip
  const [ride, setRide] = useState(null);
  const [open, setOpen] = useState([]);
  const [loading, setLoading] = useState(true);
  const [reload, setReload] = useState(0);
  const autoOpen = useRef(false);   // an automatic resume of a live trip is the first screen: Back leaves the app from there

  useEffect(() => { if (intent?.go) clearIntent?.(['go']); }, [intent?.go, clearIntent]);

  // Resume: open the most recent live trip that is not weeks away, and list the others on the booking page.
  useEffect(() => {
    let alive = true;
    if (focusRide) {
      setLoading(true);
      api.getRide(focusRide).then((r) => { if (alive) setRide(r); }).catch((e) => toast(e.message, 'error'))
        .finally(() => { if (alive) { setLoading(false); clearFocus(); } });
      return () => { alive = false; };
    }
    api.myRides({ limit: 30 }).then((rides) => {
      if (!alive) return;
      const live = rides.filter((r) => OPEN.includes(r.status));
      setOpen(live);
      const nowRide = live.find((r) => !r.upcoming && !(r.status === 'requested' && r.scheduled_at));
      if (nowRide && reload === 0 && !startGo) { autoOpen.current = true; setRide(nowRide); }
    }).catch(() => {}).finally(() => { if (alive) setLoading(false); });
    return () => { alive = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusRide, reload]);

  const backToBooking = () => { setRide(null); setLoading(true); setReload((n) => n + 1); };
  const backRef = useRef(backToBooking);
  useEffect(() => { backRef.current = backToBooking; });
  useEffect(() => {
    if (!ride) return undefined;
    if (autoOpen.current) { autoOpen.current = false; return undefined; }
    const layer = pushLayer(() => backRef.current());   // Back from an opened trip returns to booking
    return () => popLayer(layer);
  }, [ride?.id]);   // eslint-disable-line react-hooks/exhaustive-deps

  // Opening a trip (or returning to booking) starts at the top of the screen.
  useEffect(() => { document.getElementById('main')?.scrollTo(0, 0); }, [ride?.id, loading]);

  if (loading) return <PageLoader label="Loading your trips" />;

  if (ride) {
    return (
      <RideTracking key={ride.id} ride={ride} toast={toast}
        onBack={backToBooking} />
    );
  }

  const others = open;

  return (
    <div className="page">
      <h1 className="section-title">Where to, {user?.name?.split(' ')[0]}?</h1>
      <p className="section-sub">Ride. Hire by the hour. Hand off deliveries.</p>

      {others.length > 0 && (
        <div className="mb12">
          <div className="card-title">Your open trips</div>
          {others.map((r) => (
            <button key={r.id} type="button" className="ride-card" onClick={() => setRide(r)} style={{ marginBottom: 8 }}>
              <div className="row-between">
                <span className="flex gap8 wrap"><KindBadge kind={r.kind} /><StatusBadge status={r.status} />{r.scheduled_at && <ScheduledBadge at={r.scheduled_at} />}</span>
                <ChevronIcon style={{ width: 18, height: 18 }} />
              </div>
              <div className="row-between mt8"><span className="small">{r.pickup_address}</span><b className="money">{formatMoney(r.final_fare || r.fare_estimate)}</b></div>
            </button>
          ))}
        </div>
      )}

      <Segmented label="Service" value={service} onChange={setService} options={SERVICES} />
      {service === 'ride' && <BookingFlow toast={toast} onBooked={setRide} />}
      {service === 'deliver' && <DeliveryBooking toast={toast} onBooked={setRide} />}
      {service === 'freight' && <FreightBooking toast={toast} onBooked={setRide} />}
      {/* below the form: an install banner on top would push the pickup field down the screen */}
      <div className="mt16"><InstallPrompt variant="banner" /></div>
    </div>
  );
}
