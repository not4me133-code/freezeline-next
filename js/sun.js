// How high the sun is, in degrees above the horizon (negative = below). Good to about half a degree,
// which is plenty to know if you'd be driving in daylight, at dusk or in the dark. No DOM use.
export function sunHeight(unixSec, lat, lon) {
  const rad = Math.PI / 180;
  const d = unixSec / 86400 - 10957.5; // days since noon UTC, Jan 1, 2000
  const g = (357.529 + 0.98560028 * d) * rad;
  const L = (280.459 + 0.98564736 * d + 1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * rad;
  const e = 23.439 * rad;
  const ra = Math.atan2(Math.cos(e) * Math.sin(L), Math.cos(L));
  const dec = Math.asin(Math.sin(e) * Math.sin(L));
  const sidereal = (280.46061837 + 360.98564736629 * d + lon) * rad;
  const ha = sidereal - ra;
  return Math.asin(Math.sin(lat * rad) * Math.sin(dec) + Math.cos(lat * rad) * Math.cos(dec) * Math.cos(ha)) / rad;
}
