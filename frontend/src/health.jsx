import { createContext, useContext, useEffect, useState } from 'react';
import * as api from './api/client';

const HealthCtx = createContext({ demo: false, loaded: false, ok: true });
// eslint-disable-next-line react-refresh/only-export-components
export const useHealth = () => useContext(HealthCtx);

// Reads /api/health once at start-up: the demo flag drives the ribbon, demo buttons and payment labelling.
export function HealthProvider({ children }) {
  const [state, setState] = useState({ demo: false, loaded: false, ok: true });
  useEffect(() => {
    let alive = true;
    api.health()
      .then((h) => alive && setState({ demo: !!h.demo, loaded: true, ok: !!h.ok }))
      .catch(() => alive && setState({ demo: false, loaded: true, ok: false }));
    return () => { alive = false; };
  }, []);
  return <HealthCtx.Provider value={state}>{children}</HealthCtx.Provider>;
}
