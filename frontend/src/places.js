// Quick-pick Bay Area places with coordinates, so trips between two picks are priced from coordinates.
export const DEFAULT_CENTER = { lat: 37.7749, lng: -122.4194 };

const p = (id, name, city, lat, lng) => ({ id, name, city, lat, lng, address: `${name}, ${city}, CA` });

export const QUICK_PLACES = [
  p('ferry', 'Ferry Building', 'San Francisco', 37.7955, -122.3937),
  p('union', 'Union Square', 'San Francisco', 37.788, -122.4075),
  p('oracle', 'Oracle Park', 'San Francisco', 37.7786, -122.3893),
  p('ggp', 'Golden Gate Park', 'San Francisco', 37.7726, -122.4598),
  p('wharf', "Fisherman's Wharf", 'San Francisco', 37.808, -122.4177),
  p('sfo', 'SFO Airport', 'San Francisco', 37.6213, -122.379),
  p('oak', 'Oakland Airport OAK', 'Oakland', 37.7126, -122.2197),
  p('dtoak', 'Downtown Oakland', 'Oakland', 37.8044, -122.2712),
  p('sather', 'UC Berkeley Sather Gate', 'Berkeley', 37.8695, -122.2588),
  p('caltrain', 'Palo Alto Caltrain', 'Palo Alto', 37.4435, -122.1649),
  p('diridon', 'San Jose Diridon Station', 'San Jose', 37.3297, -121.902),
  p('sjc', 'San Jose Airport SJC', 'San Jose', 37.3626, -121.9291),
];
