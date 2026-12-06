# RideshareB frontend

React 19 + Vite + vite-plugin-pwa. Talks to the PHP API in `server/api` (contract: `docs/API.md`, behaviour: `docs/SPEC.md`).

```
npm install --legacy-peer-deps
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
| `booking/` | Seams for the Deliver and Freight forms (`DeliveryBooking`, `FreightBooking`) |
| `driver/` | Seam for driver mode: `DRIVER_TABS` and `DriverAccountSection` (the current pages are the earlier driver screens on the new API) |
| `track/TrackPage.jsx` | Public tracking page for `/?track=<token>` |
| `pwa/` | `installStore.js` (captures `beforeinstallprompt`), `InstallPrompt`, `IosInstallSheet` |

Deep links: `/?go=ride|deliver|freight`, `/?track=<token>`, `/?as=rider|driver[&pair=<hex>]`, `/?paid=<id>&session_id=...`.

Icons are generated with `node tools/gen_icons.cjs` (Playwright chromium). Browser smoke tests are in `tests/e2e/`.
