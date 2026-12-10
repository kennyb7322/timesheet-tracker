// Small helpers for the driver screens.
import { formatMoney } from '../format';

// Which vehicle tiers can serve a job tier (API 1.7 / SPEC 4.6).
export function tierServes(vehicleTier, jobTier) {
  if (jobTier === 'standard') return vehicleTier !== 'cargo';
  if (jobTier === 'xl') return vehicleTier === 'xl' || vehicleTier === 'lux';
  if (jobTier === 'lux') return vehicleTier === 'lux';
  return vehicleTier === 'cargo';
}

// How a payment looks to the driver: the app cannot see cash or app-to-app transfers, so those are confirmed by the driver.
export const HANDLE_METHODS = ['cashapp', 'venmo', 'paypal', 'zelle'];
export const canConfirmReceipt = (ride) => ride.status === 'completed' && ride.payment_status !== 'paid' && HANDLE_METHODS.includes(ride.payment_method);
export function paymentLabel(ride) {
  if (ride.payment_status !== 'paid') {
    if (ride.payment_reference === 'reported') return { text: 'Rider says they paid - confirm when it arrives', tone: 'alert' };
    return { text: 'Awaiting payment', tone: 'requested' };
  }
  switch (ride.payment_reference) {
    case 'driver-confirmed': return { text: 'Confirmed by you', tone: 'in_progress' };
    case 'stripe': return { text: 'Paid by card', tone: 'in_progress' };
    case 'demo': return { text: 'Demo payment', tone: 'demo' };
    case 'cash': return { text: 'Cash - unverified', tone: 'alert' };
    case 'self-reported': return { text: 'Self-reported - unverified', tone: 'alert' };
    default: return { text: 'Paid', tone: 'in_progress' };
  }
}

export const fareOf = (r) => formatMoney(r.final_fare || r.fare_estimate);
export const nameOf = (u) => (u && u.name) || 'Rider';
export const telHref = (p) => `tel:${String(p).replace(/[^0-9+]/g, '')}`;
