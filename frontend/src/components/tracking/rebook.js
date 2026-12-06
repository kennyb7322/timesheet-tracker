// Build a POST /rides body from an existing ride so "Try again" re-books with the same details.
export function rebookPayload(ride) {
  const body = {
    kind: ride.kind, mode: ride.mode, tier: ride.tier,
    pickup_address: ride.pickup_address,
    stops: (ride.stops || []).map((s) => ({ address: s.address, ...(s.lat ? { lat: s.lat, lng: s.lng } : {}) })),
    preferences: ride.preferences || [], passengers: ride.passengers, notes: ride.notes || '',
    payment_method: ride.payment_method, consent: true, share_phone: !!ride.share_phone,
  };
  if (ride.share_contact_name) body.share_contact_name = ride.share_contact_name;
  if (ride.share_contact_phone) body.share_contact_phone = ride.share_contact_phone;
  const byCoords = ride.distance_source === 'coordinates';
  if (byCoords) Object.assign(body, { pickup_lat: ride.pickup_lat, pickup_lng: ride.pickup_lng });
  if (ride.mode === 'hourly') body.duration_hours = ride.duration_hours;
  else {
    body.dropoff_address = ride.dropoff_address;
    if (byCoords) Object.assign(body, { dropoff_lat: ride.dropoff_lat, dropoff_lng: ride.dropoff_lng });
    else body.distance_miles = ride.distance_miles;
  }
  ['item_desc', 'item_size', 'recipient_name', 'recipient_phone', 'handoff_instructions', 'leave_with'].forEach((k) => { if (ride[k]) body[k] = ride[k]; });
  if (ride.kind === 'delivery') body.relay = !!ride.relay;
  // A scheduled time that has already passed (or is about to) is dropped, so the request runs now.
  const at = ride.scheduled_at ? new Date(ride.scheduled_at).getTime() : 0;
  body.scheduled_time = at > Date.now() + 20 * 60000 ? ride.scheduled_at : '';
  return body;
}
