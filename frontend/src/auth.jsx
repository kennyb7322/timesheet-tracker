import { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react';
import * as api from './api/client';
import { useHealth } from './health';

const AuthCtx = createContext(null);
// eslint-disable-next-line react-refresh/only-export-components
export const useAuth = () => useContext(AuthCtx);

// Deep-link intent read once from the URL: ?go=ride|deliver|freight, ?paid=<id>&session_id=, ?pay_cancelled=<id>.
// It lives in memory so it survives the sign-in screen; ?as= and ?pair= stay in the URL (they namespace the token).
function readIntent() {
  const q = new URLSearchParams(window.location.search);
  const go = q.get('go');
  const intent = {
    go: ['ride', 'deliver', 'freight'].includes(go) ? go : null,
    paid: /^\d+$/.test(q.get('paid') || '') ? Number(q.get('paid')) : null,
    sessionId: q.get('session_id') || '',
    payCancelled: /^\d+$/.test(q.get('pay_cancelled') || '') ? Number(q.get('pay_cancelled')) : null,
    as: ['rider', 'driver'].includes(q.get('as')) ? q.get('as') : null,
    pair: /^[0-9a-f]{16}$/.test(q.get('pair') || '') ? q.get('pair') : '',
  };
  if (intent.go || intent.paid || intent.payCancelled) {
    ['go', 'paid', 'session_id', 'pay_cancelled'].forEach((k) => q.delete(k));
    const qs = q.toString();
    window.history.replaceState(null, '', `${window.location.pathname}${qs ? `?${qs}` : ''}${window.location.hash}`);
  }
  return intent;
}

export function AuthProvider({ children }) {
  const { demo, loaded: healthLoaded } = useHealth();
  const [user, setUser] = useState(null);
  const [loading, setLoading] = useState(true);
  const [bootError, setBootError] = useState('');
  const [offlineSession, setOfflineSession] = useState(false);   // signed in on this device but the server cannot be reached
  const [notice, setNotice] = useState('');
  const [initialIntent] = useState(readIntent);
  const [intent, setIntentState] = useState(initialIntent);
  const started = useRef(false);

  const clearIntent = useCallback((keys) => setIntentState((cur) => {
    const next = { ...cur };
    keys.forEach((k) => { next[k] = k === 'sessionId' ? '' : null; });
    return next;
  }), []);

  const boot = useCallback(async () => {
    setLoading(true);
    setBootError('');
    setOfflineSession(false);
    try {
      const i = initialIntent;
      if (i.paid && !api.getToken()) {
        const t = api.findReturnToken();
        if (t) api.setToken(t);
      }
      // demo.html frames (?as=rider|driver): silently mint a throwaway account in the shared partition.
      const silentDemo = async () => {
        const r = await api.demoLogin(i.as, i.pair || api.getDemoPair() || undefined);
        api.setToken(r.token);
        api.setDemoPair(r.pair);
        setNotice('');
        setUser(r.user);
      };
      if (api.getToken()) {
        try { setUser(await api.fetchMe()); }
        catch (e) {
          if (e.status !== 401) throw e;
          if (i.as && demo) await silentDemo(); // an expired demo token is replaced without a sign-in screen
        }
      } else if (i.as && demo) {
        await silentDemo();
      }
    } catch (e) {
      if (e.status === 0 && api.getToken()) setOfflineSession(true);   // keep the saved session; do not show a sign-in form
      else setBootError(e.message);
    } finally {
      setLoading(false);
    }
  }, [demo, initialIntent]);

  useEffect(() => {
    if (!healthLoaded || started.current) return;
    started.current = true;
    boot();
  }, [healthLoaded, boot]);

  // Any 401 clears the token (in the client); here we drop the user and explain.
  useEffect(() => api.onUnauthorized(() => {
    setNotice('Your session ended. Please sign in again.');
    setUser(null);
  }), []);

  const startSession = useCallback((token, u) => {
    api.setToken(token);
    setNotice('');
    setUser(u);
    return u;
  }, []);

  const login = useCallback(async (email, password) => {
    const r = await api.login({ email, password });
    return startSession(r.token, r.user);
  }, [startSession]);

  const signup = useCallback(async (data) => {
    const r = await api.signup(data);
    return startSession(r.token, r.user);
  }, [startSession]);

  const demoSignIn = useCallback(async (as) => {
    const pair = initialIntent.pair || api.getDemoPair();
    // Reuse a demo session that is still valid for this role (the shared demo pool is limited), else mint a throwaway account.
    const saved = api.getDemoSession(as);
    let token = null;
    let u = null;
    if (saved) {
      u = await api.peekMe(saved.token);
      if (u && u.is_demo) token = saved.token; else api.clearDemoSession(as);
    }
    if (!token) {
      const r = await api.demoLogin(as, pair || undefined);
      api.setDemoPair(r.pair);
      api.setDemoSession(as, r.token);
      token = r.token;
      u = r.user;
    }
    setIntentState((cur) => ({ ...cur, as }));   // "Demo as driver" opens driver mode, "Demo as rider" the booking page
    return startSession(token, u);
  }, [startSession, initialIntent]);

  const logout = useCallback(() => {
    api.setToken(null);
    setUser(null);
  }, []);

  const refresh = useCallback(async () => {
    const u = await api.fetchMe();
    setUser(u);
    return u;
  }, []);

  const patchUser = useCallback((partial) => setUser((u) => (u ? { ...u, ...partial } : u)), []);

  return (
    <AuthCtx.Provider value={{
      user, loading, bootError, offlineSession, notice, intent, clearIntent, retryBoot: boot,
      login, signup, demoSignIn, logout, refresh, patchUser, startSession,
    }}>
      {children}
    </AuthCtx.Provider>
  );
}
