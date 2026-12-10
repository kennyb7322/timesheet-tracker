// Back button support (Android Back, iOS edge swipe, browser Back). Each layer the app opens on top of its first screen (a sheet, a trip,
// a tab other than the first) pushes one history entry; Back closes the top layer instead of leaving the app. The first screen is the exit.
// A layer that the UI closes itself pops its entry again, so the stack never grows from normal use.
const layers = []; // { id, close }
let seq = 0;

export function pushLayer(close) {
  const id = ++seq;
  try { window.history.pushState({ rbLayer: id }, ''); } catch { return 0; }
  layers.push({ id, close });
  return id;
}

// The UI closed this layer on its own: drop it and, when it is the top one, remove its history entry.
export function popLayer(id) {
  if (!id) return;
  const i = layers.findIndex((l) => l.id === id);
  if (i < 0) return;                       // already closed by Back
  const top = i === layers.length - 1;
  layers.splice(i, 1);
  if (top && window.history.state?.rbLayer === id) { try { window.history.back(); } catch { /* ignore */ } }
}

if (typeof window !== 'undefined') {
  window.addEventListener('popstate', () => {
    const at = window.history.state?.rbLayer || 0;   // the entry we landed on: every layer above it has been popped
    for (let i = layers.length - 1; i >= 0; i -= 1) {
      if (layers[i].id > at) {
        const [l] = layers.splice(i, 1);
        try { l.close(); } catch { /* ignore */ }
      }
    }
  });
}
