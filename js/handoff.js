import { sharedWith, ownStretch } from './geo.js';

// Hands the drive over to Google Maps for directions (its documented link format, no key).
// Google picks its own road unless you give it a point to pass, so the road you chose goes along as one stop.
const at = (p) => `${(+p.lat).toFixed(5)},${(+p.lon).toFixed(5)}`;

/** start, end: { lat, lon, near }. A start that is where you are is left out: Google Maps then starts from your phone's own location. */
export function googleMaps(start, end, stop = null) {
  const q = new URLSearchParams({ api: '1' });
  if (!start.near) q.set('origin', at(start));
  q.set('destination', at(end));
  if (stop) q.set('waypoints', stop.map((x) => x.toFixed(5)).join(','));
  q.set('travelmode', 'driving');
  return `https://www.google.com/maps/dir/?${q}`;
}

/** A point in the middle of the stretch only this route uses, or null. */
export const stopOn = (route) => (route.own ? straight(route.segments[(route.own.from + route.own.to) >> 1]) : null);

/**
 * The same for the drive home. The other side of a divided highway is a road of its own: a point on the wrong side sends
 * you to the next exit and back, 30 miles extra on the Thruway. So the point has to come from a route that really runs home.
 * home: the ways from the end back to the start. Finds the one on the road you picked, clear of the other one, or null.
 */
const SIDES_M = 150; // how far apart the two sides of one highway can be
export function stopHome(home, picked, other) {
  let best = null;
  for (const r of home) {
    const [on, off] = [picked, other].map((x) => sharedWith(r.segments, x.segments, SIDES_M));
    const own = ownStretch(r.segments, r.segments.map((_, i) => (on[i] >= 0 && off[i] < 0 ? -1 : 0)));
    if (own && (!best || own.miles > best.own.miles)) best = { segments: r.segments, own };
  }
  return best && best.own.miles >= picked.own.miles * 0.4 ? stopOn(best) : null;
}
// Halfway along the longest straight piece: clear of ramps, bends and crossings, where a point could land on the wrong road.
function straight({ coords, mid }) {
  let at = null; let most = 0;
  for (let i = 1; i < (coords?.length || 0); i++) {
    const [a, b] = [coords[i - 1], coords[i]]; const len = Math.hypot(a[0] - b[0], (a[1] - b[1]) * Math.cos((a[0] * Math.PI) / 180));
    if (len > most) { most = len; at = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]; }
  }
  return at || mid;
}
