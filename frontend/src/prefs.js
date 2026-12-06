// Ride and handling preference catalogue (keys are validated by the server).
export const PREF_GROUPS = [
  { id: 'conversation', title: 'Conversation', exclusive: true, kinds: ['ride'], items: [['chat', 'Happy to chat'], ['quiet', 'Quiet ride, please']] },
  { id: 'music', title: 'Music', exclusive: true, kinds: ['ride'], items: [['music_ok', 'Music is fine'], ['no_music', 'No music']] },
  { id: 'food', title: 'Food and drink', exclusive: true, kinds: ['ride'], items: [['food_ok', 'I may bring a drink or snack'], ['no_food', 'No food or drink in the car']] },
  { id: 'smoking', title: 'Smoking and vaping', kinds: ['ride'], items: [['no_smoking', 'No smoking or vaping']] },
  { id: 'pets', title: 'Pets and service animals', kinds: ['ride'], items: [['pet', 'Travelling with a pet'], ['service_animal', 'Travelling with a service animal']] },
  { id: 'luggage', title: 'Luggage and bags', kinds: ['ride'], items: [['luggage', 'Extra luggage'], ['bag_help', 'Help with bags']] },
  { id: 'access', title: 'Accessibility', kinds: ['ride'], items: [['wheelchair_vehicle', 'Wheelchair-accessible vehicle'], ['step_free', 'Step-free boarding help'], ['mobility_aid', 'Folding wheelchair or walker to stow']] },
  { id: 'climate', title: 'Climate', exclusive: true, kinds: ['ride'], items: [['cool', 'Keep it cool'], ['warm', 'Keep it warm']] },
  { id: 'child', title: 'Child seat', kinds: ['ride'], items: [['child_seat', 'Child seat'], ['booster', 'Booster seat']] },
  { id: 'calls', title: 'Calls', kinds: ['ride'], items: [['no_calls', 'No phone calls during the ride']] },
  { id: 'handling', title: 'Handling', kinds: ['delivery', 'freight'], items: [['fragile', 'Fragile'], ['keep_upright', 'Keep upright'], ['stairs', 'Stairs involved'], ['no_elevator', 'No elevator']] },
  { id: 'load', title: 'Loading', kinds: ['freight'], items: [['help_load', 'Driver helps load and unload']] },
];

export const prefGroupsForKind = (kind) => PREF_GROUPS.filter((g) => g.kinds.includes(kind));

const LABELS = Object.fromEntries(PREF_GROUPS.flatMap((g) => g.items));
// Unknown legacy strings are shown verbatim.
export const prefLabel = (key) => LABELS[key] || key;

// Toggle a key; selecting one key of an exclusive group clears the others in that group.
export function togglePref(selected, key, kind) {
  if (selected.includes(key)) return selected.filter((k) => k !== key);
  const group = prefGroupsForKind(kind).find((g) => g.items.some(([k]) => k === key));
  const without = group?.exclusive ? selected.filter((k) => !group.items.some(([gk]) => gk === k)) : selected;
  return [...without, key];
}

const SAVED = 'rb_prefs';
export function loadPrefs(kind = 'ride') {
  try {
    const raw = JSON.parse(localStorage.getItem(SAVED) || '[]');
    const valid = new Set(prefGroupsForKind(kind).flatMap((g) => g.items.map(([k]) => k)));
    return Array.isArray(raw) ? raw.filter((k) => valid.has(k)) : [];
  } catch { return []; }
}
export function savePrefs(list) {
  try { localStorage.setItem(SAVED, JSON.stringify(list)); } catch { /* ignore */ }
}
