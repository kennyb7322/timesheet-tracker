import { useEffect, useState } from 'react';
import * as api from '../../api/client';

// Debounced price quote. `payload` must be JSON-serialisable; the previous answer is ignored once the payload changes.
export function useQuote(payload, enabled = true, delay = 300) {
  const key = enabled ? JSON.stringify(payload) : '';
  const [state, setState] = useState({ key: '', quote: null, error: '' });
  useEffect(() => {
    if (!key) return undefined;
    let alive = true;
    const t = setTimeout(() => {
      api.quote(JSON.parse(key))
        .then((quote) => alive && setState({ key, quote, error: '' }))
        .catch((e) => alive && setState({ key, quote: null, error: e.message }));
    }, delay);
    return () => { alive = false; clearTimeout(t); };
  }, [key, delay]);
  const fresh = !!key && state.key === key;
  return { quote: fresh ? state.quote : null, error: fresh ? state.error : '', loading: !!key && !fresh };
}

// One quote per variant (e.g. every tier) so a picker can show live prices.
export function useQuoteSet(payloads, enabled = true, delay = 350) {
  const key = enabled ? JSON.stringify(payloads) : '';
  const [state, setState] = useState({ key: '', results: {} });
  useEffect(() => {
    if (!key) return undefined;
    let alive = true;
    const t = setTimeout(async () => {
      const list = JSON.parse(key);
      const out = {};
      await Promise.all(Object.entries(list).map(async ([name, body]) => {
        try { out[name] = { quote: await api.quote(body) }; } catch (e) { out[name] = { error: e.message }; }
      }));
      if (alive) setState({ key, results: out });
    }, delay);
    return () => { alive = false; clearTimeout(t); };
  }, [key, delay]);
  return state.key === key ? state.results : {};
}
