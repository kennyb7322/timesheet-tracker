import { useCallback, useEffect, useRef, useState } from 'react';
import * as api from '../api/client';

const EMPTY = { live: [], upcoming: [], available: [], offers: [], loaded: false, lost: false, at: 0 };

// Polls the driver's job feed every 5 s while the tab is visible (and straight away on resume): live and upcoming jobs always,
// open requests and relay hand-off offers only while online and not already on a live job.
export default function useDriverFeed(online) {
  const [feed, setFeed] = useState(EMPTY);
  const onlineRef = useRef(online);
  useEffect(() => { onlineRef.current = online; });

  const load = useCallback(async () => {
    const at = Date.now(); // requests started before an action finished must not overwrite its result
    try {
      const [live, upcoming] = await Promise.all([api.drivingRides({ scope: 'live' }), api.drivingRides({ scope: 'upcoming' })]);
      let available = [];
      let offers = [];
      if (onlineRef.current && live.length === 0) {
        [available, offers] = await Promise.all([api.availableRides(), api.handoffOffers()]);
      }
      setFeed({ live, upcoming, available, offers, loaded: true, lost: false, at });
    } catch {
      setFeed((f) => ({ ...f, loaded: true, lost: true }));
    }
  }, []);

  useEffect(() => {
    const t = setInterval(() => { if (!document.hidden) load(); }, 5000);
    const onVis = () => { if (!document.hidden) load(); };
    document.addEventListener('visibilitychange', onVis);
    return () => { clearInterval(t); document.removeEventListener('visibilitychange', onVis); };
  }, [load]);

  // First load, and a refresh at once whenever the driver goes online or offline.
  useEffect(() => { load(); }, [online, load]);

  return { ...feed, reload: load, setFeed };
}
