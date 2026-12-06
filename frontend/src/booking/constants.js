// Delivery item sizes and their fees (server SIZE_FEE: small 0, medium 3, large 8).
export const SIZES = [
  { key: 'small', name: 'Small', desc: 'Fits in a bag or a small box', fee: 0 },
  { key: 'medium', name: 'Medium', desc: 'A box or a suitcase', fee: 3 },
  { key: 'large', name: 'Large', desc: 'Bulky, two hands needed', fee: 8 },
];
// Freight load sizes (no surcharge).
export const LOADS = [
  { key: 'small', name: 'A few items', desc: 'Fits in a corner of the van', fee: 0 },
  { key: 'medium', name: 'Half a van', desc: 'Furniture or several boxes', fee: 0 },
  { key: 'large', name: 'A full van', desc: 'A full cargo van load', fee: 0 },
];

export const ACCEPTABLE_USE = 'Not allowed: cash, weapons, hazardous or illegal items, or anything too large for the vehicle.';
