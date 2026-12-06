// Display metadata for each payment method. Handles and deeplinks never live here: the server decides.
export const PAY_META = {
  stripe:  { label: 'Credit / Debit Card', short: 'CC', bg: '#4B44D6', sub: 'Card' },
  cashapp: { label: 'Cash App', short: '$', bg: '#087A29', sub: 'Cash App' },
  venmo:   { label: 'Venmo', short: 'V', bg: '#2A7CB0', sub: 'Venmo' },
  paypal:  { label: 'PayPal', short: 'P', bg: '#003087', sub: 'PayPal' },
  zelle:   { label: 'Zelle', short: 'Z', bg: '#6D1ED4', sub: 'Zelle' },
  cash:    { label: 'Cash', short: '$', bg: '#15803D', sub: 'Pay your driver' },
};
export const PAY_ORDER = ['stripe', 'cashapp', 'venmo', 'paypal', 'zelle', 'cash'];
export const payLabel = (m) => PAY_META[m]?.label || m;
export const DEMO_PAY = 'Demo - no money moves';
