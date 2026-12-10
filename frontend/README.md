# RideshareB frontend

React 19 + Vite + vite-plugin-pwa. Talks to the PHP API in `server/api` (contract: `docs/API.md`, behaviour: `docs/SPEC.md`).

```
npm ci                                 # frontend/.npmrc sets legacy-peer-deps (vite-plugin-pwa lags the Vite major)
npm run lint && npm run build          # dist/ is served by Apache or by `php -S ... server/dev_router.php`
npm run dev                            # Vite; /api is proxied to RB_API_ORIGIN (default http://127.0.0.1:8100)
```

## Layout (`src/`)

| Path | What |
|------|------|
| `api/client.js` | One function per endpoint in `docs/API.md`. Token namespacing by `?as=rider\|driver`, `ApiError` (`.status`, `.field`), 401 handling |
| `auth.jsx`, `health.jsx` | Session context (demo bootstrap, deep-link intent) and the `/api/health` demo flag |
| `theme.js`, `format.js`, `places.js`, `prefs.js`, `payments.js` | Theme store (`rb_theme`), formatters, quick places, preference catalogue, payment labels |
| `components/shared/` | Design-system pieces re-exported from `index.js`: `Sheet/Modal`, `useToast`, `Field`, `Segmented`, `Stepper`, `Chip`, `Toggle`, `Badge`s, `MapView`, `MilestoneBar`, `CustodyTimeline`, `PinCard`, `FareBreakdown`, `ConfirmSheet`, `Frame` |
| `components/booking/` | Reusable booking blocks: `PlaceField`, `StopsEditor`, `SchedulePicker`, `DistanceField`, `PreferenceChips`, `PayMethodPicker`, `FindCar`, `useQuote` / `useQuoteSet` |
| `components/` | `Shell`, `Header`, `BottomNav`, `AuthPage`, `RiderHome`, `BookingFlow` (rides), `RideTracking` (+ `tracking/`), `ActivityPage` (Trips), `PaymentsPage` (Wallet), `AccountPage` (+ `account/`) |
| `booking/` | The Deliver form (item, size, recipient, handover, relay, cargo or car) and the Freight form (cargo van by the trip or hour), plus size/handover pickers |
| `components/tracking/` | Rider tracking extras: `DeliveryExtras` (PIN cards, item, tracking link, custody timeline), `RelayPanel`, `ProofViewer` (token fetch to a blob URL), hire clock, sheets |
| `driver/` | Driver mode: `DriverDashboard` (online switch, requests, relay offers, upcoming), `ActiveJob` (steps, PIN entry, relay offer, deliver sheet, problems), `presenceStore` (60 s heartbeat that outlives the tab), `DriverEarnings`, `FuelPage`, `VehiclesSection`, `photo.js` (client-side shrink to <= 400 KB) |
| `track/TrackPage.jsx` | Public tracking page for `/?track=<token>` (no sign-in, redacted, refreshes every 8 s) |
| `demo/`, `../demo.html` | Side-by-side demo page (rider and driver frames, one shared demo group); built as a second Vite entry |
| `pwa/` | `installStore.js` (captures `beforeinstallprompt`), `InstallPrompt`, `IosInstallSheet` |
| `sw.js` | The service worker (injectManifest): app-shell precache and a navigation fallback; `/api` is never cached |

Deep links: `/?go=ride|deliver|freight`, `/?track=<token>`, `/?as=rider|driver[&pair=<hex>]`, `/?paid=<id>&session_id=...`.

Icons are generated with `node tools/gen_icons.cjs` (Playwright chromium).

## Browser tests

`tests/run_e2e.sh` builds the frontend, assembles `dist-dev/` (`tools/assemble_dev.sh`), starts the PHP server on a throwaway data directory and
runs the Playwright specs in `tests/e2e/` (`fe2_*.cjs`: rider booking, delivery with relay and proof, driver app, public tracking, demo.html,
accessibility in both themes) at 390x844, 360x800 and 1280x800. Screenshots go to `docs/screenshots/`. Useful switches:
`SPECS="fe2_driver"`, `VIEWPORTS="390x844"`, `SKIP_BUILD=1`, `SHOTS=0`, and `RB_E2E_MOCK=1` to use `tests/e2e/mock_full.cjs` (a contract mock of the API) instead of PHP.
