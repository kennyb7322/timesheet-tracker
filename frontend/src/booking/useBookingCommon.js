import { useEffect, useMemo, useState } from 'react';
import * as api from '../api/client';
import { useAuth } from '../auth';

// State both the delivery and the freight form need: payment methods (with the user's default), the last few addresses, the chosen method.
export default function useBookingCommon() {
  const { user } = useAuth();
  const [methods, setMethods] = useState(null);
  const [recent, setRecent] = useState([]);
  const [payChoice, setPayChoice] = useState(null);

  useEffect(() => {
    api.paymentMethods().then(setMethods).catch(() => setMethods([]));
    api.myRides({ limit: 40 }).then((rides) => {
      const seen = [];
      rides.forEach((r) => [r.pickup_address, r.dropoff_address].forEach((a) => {
        if (a && !seen.includes(a) && seen.length < 5) seen.push(a);
      }));
      setRecent(seen);
    }).catch(() => {});
  }, []);

  const methodList = useMemo(() => methods || [], [methods]);
  const defaultPay = useMemo(() => {
    const d = user?.default_payment_method;
    const info = methodList.find((m) => m.method === d);
    return info && info.selectable ? d : 'cash';
  }, [user, methodList]);

  return { methodList, recent, payMethod: payChoice || defaultPay, setPayChoice };
}
