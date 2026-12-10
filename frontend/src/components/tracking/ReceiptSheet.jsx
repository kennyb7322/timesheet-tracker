import { useEffect, useState } from 'react';
import * as api from '../../api/client';
import { Sheet, FareBreakdown, PageLoader } from '../shared';
import { formatDateTime, kindLabel } from '../../format';
import { DEMO_PAY } from '../../payments';

export default function ReceiptSheet({ rideId, open, onClose }) {
  const [data, setData] = useState(null);
  const [error, setError] = useState('');
  useEffect(() => {
    if (!open) return;
    setData(null);
    setError('');
    api.receipt(rideId).then(setData).catch((e) => setError(e.message));
  }, [open, rideId]);

  return (
    <Sheet open={open} onClose={onClose} title="Receipt">
      {error && <div className="banner error" role="alert">{error}</div>}
      {!data && !error && <PageLoader label="Loading receipt" />}
      {data && (
        <div>
          <div className="row-between mb8"><b className="mono">{data.receipt_no}</b><span className="muted small">{data.final ? formatDateTime(data.completed_at) : 'Estimate'}</span></div>
          <p className="muted small mb12">{kindLabel(data.kind)}{data.driver_name ? ` with ${data.driver_name}` : ''}</p>
          <div className="ride-route mb12">
            <div className="route-pt"><small>Pickup</small>{data.pickup_address}</div>
            {data.dropoff_address && <div className="route-pt dest"><small>Drop-off</small>{data.dropoff_address}</div>}
          </div>
          <FareBreakdown lines={data.lines} total={data.fare_total} tip={data.tip} label={data.final ? 'Total' : 'Estimated total'} />
          <div className="divider" />
          <div className="row-between"><span className="muted">Payment</span><span>{data.payment_label} - {data.payment_status}</span></div>
          {data.paid_amount > 0 && <div className="row-between mt8"><span className="muted">Paid</span><b className="money">${Number(data.paid_amount).toFixed(2)}</b></div>}
          {data.demo && <p className="demo-note mt12"><b>{DEMO_PAY}.</b> This receipt is for a simulated payment.</p>}
          {data.payment_reference === 'reported' && <p className="muted small mt8">You said you paid. Your driver confirms when the money arrives.</p>}
          {data.payment_reference === 'driver-confirmed' && <p className="muted small mt8">Receipt confirmed by your driver.</p>}
        </div>
      )}
    </Sheet>
  );
}
