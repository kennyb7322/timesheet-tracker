import { useState, useCallback, useRef } from 'react';
import { ToastCtx } from './toastContext';

// Two persistent live regions so assistive tech announces new toasts: status (polite) and alert (assertive).
export default function ToastProvider({ children }) {
  const [items, setItems] = useState([]);
  const seq = useRef(0);

  const toast = useCallback((message, type = 'success') => {
    const id = ++seq.current;
    setItems((cur) => [...cur.slice(-2), { id, message, type }]);
    setTimeout(() => setItems((cur) => cur.filter((t) => t.id !== id)), type === 'error' ? 5000 : 3200);
  }, []);

  return (
    <ToastCtx.Provider value={toast}>
      {children}
      <div className="toast-stack">
        <div role="status" aria-live="polite" className="col gap8 items-center">
          {items.filter((t) => t.type !== 'error').map((t) => <div key={t.id} className={`toast ${t.type}`}>{t.message}</div>)}
        </div>
        <div role="alert" className="col gap8 items-center">
          {items.filter((t) => t.type === 'error').map((t) => <div key={t.id} className="toast error">{t.message}</div>)}
        </div>
      </div>
    </ToastCtx.Provider>
  );
}
