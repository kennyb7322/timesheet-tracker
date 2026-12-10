import { useEffect, useRef, useId } from 'react';
import { CloseIcon } from '../../icons';
import { pushLayer, popLayer } from '../../nav';

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';

// Bottom sheet dialog: traps focus, closes on Escape or backdrop tap, returns focus to the opener.
export function Sheet({ open, title, onClose, children, dismissible = true }) {
  const ref = useRef(null);
  const titleId = useId();
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; });

  useEffect(() => {
    if (!open) return undefined;
    const opener = document.activeElement;
    const el = ref.current;
    const layer = dismissible ? pushLayer(() => closeRef.current?.()) : 0;   // Back closes the sheet
    // Focus goes to the dialog itself (announced by its title) so a phone's keyboard does not open over the sheet.
    // Only a field marked data-autofocus (a PIN or a search box) takes focus.
    (el?.querySelector('[data-autofocus]') || el)?.focus({ preventScroll: true });
    const onKey = (e) => {
      if (e.key === 'Escape' && dismissible) { e.stopPropagation(); closeRef.current?.(); return; }
      if (e.key !== 'Tab' || !el) return;
      const nodes = [...el.querySelectorAll(FOCUSABLE)].filter((n) => n.offsetParent !== null);
      if (!nodes.length) { e.preventDefault(); return; }
      const a = nodes[0];
      const z = nodes[nodes.length - 1];
      if (e.shiftKey && document.activeElement === a) { e.preventDefault(); z.focus(); }
      else if (!e.shiftKey && document.activeElement === z) { e.preventDefault(); a.focus(); }
    };
    document.addEventListener('keydown', onKey, true);
    return () => {
      document.removeEventListener('keydown', onKey, true);
      popLayer(layer);
      if (opener && typeof opener.focus === 'function' && document.contains(opener)) opener.focus({ preventScroll: true });
    };
  }, [open, dismissible]);

  if (!open) return null;
  return (
    <div className="modal-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget && dismissible) onClose?.(); }}>
      <div className="modal-sheet" role="dialog" aria-modal="true" aria-labelledby={title ? titleId : undefined} ref={ref} tabIndex={-1}>
        <div className="modal-handle" aria-hidden="true" />
        <div className="modal-head">
          {title ? <h2 className="modal-title" id={titleId}>{title}</h2> : <span />}
          {dismissible && <button type="button" className="icon-btn" onClick={onClose} aria-label="Close"><CloseIcon /></button>}
        </div>
        {children}
      </div>
    </div>
  );
}

export default Sheet;
