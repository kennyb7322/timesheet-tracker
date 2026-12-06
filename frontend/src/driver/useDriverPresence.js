import { useEffect } from 'react';
import { usePresenceState, initPresence, togglePresence, locateOnce } from './presenceStore';

// Online/offline switch for the Drive tab. The heartbeat itself lives in presenceStore (it must outlive this tab). The position is the
// labelled demo area unless the driver taps "Use my location": location is never requested on load.
export default function useDriverPresence({ user, patchUser, toast }) {
  const s = usePresenceState();
  useEffect(() => { initPresence(user); }, [user]);
  useEffect(() => { if (s.userId === user.id && s.online !== !!user.is_online) patchUser({ is_online: s.online }); }, [s.online, s.userId, user.id, user.is_online, patchUser]);

  const toggle = async () => {
    try {
      const next = await togglePresence();
      toast(next ? 'You are online and can accept jobs' : 'You are offline', next ? 'success' : 'info');
    } catch (e) { toast(e.message, 'error'); }
  };

  const mine = s.userId === user.id; // before the store has seen this account, trust the profile
  return { online: mine ? s.online : !!user.is_online, busy: s.busy, toggle, pos: s.pos, locate: locateOnce, geoMsg: s.geoMsg, wentOffline: s.wentOffline };
}
