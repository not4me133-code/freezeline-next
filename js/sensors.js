// Live road sensors: thermometers set into the pavement by state highway departments, read every few minutes.
// Collected and shared by Iowa State University's Iowa Environmental Mesonet (free, no key).
import { haversineMi } from './geo.js';

// Rough boxes [west, south, east, north] for the states that publish road temperatures.
const STATES = {
  AK: [-170, 54, -130, 71.5], CO: [-109.1, 36.9, -102, 41.1], CT: [-73.8, 40.9, -71.7, 42.1], IA: [-96.7, 40.3, -90.1, 43.6], ID: [-117.3, 41.9, -111, 49.1], IL: [-91.6, 36.9, -87, 42.6],
  IN: [-88.1, 37.7, -84.7, 41.8], MD: [-79.5, 37.9, -75, 39.8], ME: [-71.1, 42.9, -66.9, 47.5], MN: [-97.3, 43.4, -89.4, 49.4], MT: [-116.1, 44.3, -104, 49.1], NE: [-104.1, 39.9, -95.3, 43.1],
  NH: [-72.6, 42.6, -70.6, 45.4], NM: [-109.1, 31.3, -103, 37.1], NV: [-120.1, 35, -114, 42.1], NY: [-79.8, 40.4, -71.8, 45.1], OH: [-84.9, 38.4, -80.5, 42], OR: [-124.6, 41.9, -116.4, 46.3],
  PA: [-80.6, 39.7, -74.6, 42.3], VT: [-73.5, 42.7, -71.4, 45.1], WY: [-111.1, 40.9, -104, 45.1],
};
const NEAR_MI = 1.5; // on this road, or close enough to be the same weather and traffic
const FRESH_MS = 90 * 60 * 1000;
const MAX_STATES = 6;
const cache = new Map(); // state -> { at, list }

/** What the sensor says is on the road, in our words. */
export function sensorState(text, f) {
  const t = String(text || '').toLowerCase();
  if (/ice|snow|frost|slush/.test(t)) {
    if (f > 36) return null; // "ice" on a warm road is a broken sensor
    return { key: 'ice', say: /warning|watch/.test(t) ? 'Ice or snow' : /snow/.test(t) ? 'Snow' : /frost/.test(t) ? 'Frost' : /slush/.test(t) ? 'Slush' : 'Ice' };
  }
  if (/chemical/.test(t)) return { key: 'wet', say: 'Wet, treated' };
  if (/wet/.test(t)) return { key: 'wet', say: 'Wet' };
  if (/moist/.test(t)) return { key: 'wet', say: 'Damp' };
  if (/^dry/.test(t)) return { key: 'dry', say: 'Dry' };
  return { key: 'none', say: '' };
}

/** One tidy reading, or null if it's old, missing or can't be right. */
export function tidy(x, now = Date.now()) {
  const road = x.tsf0; const at = Date.parse(x.utc_valid);
  if (road == null || road === '' || !Number.isFinite(+road) || !(now - at < FRESH_MS) || x.lat == null || x.lon == null) return null;
  if (+road < -50 || +road > 150 || (x.tmpf != null && (road - x.tmpf < -16 || road - x.tmpf > 50))) return null; // a road can bake in the sun, not freeze in warm air
  if (Math.abs(+road - 14.018) < 0.002 || Math.abs(+road - 32.018) < 0.002) return null; // -9.99 and 0.01 C: what a dead probe sends
  const state = sensorState(x.scond0, +road);
  if (!state) return null;
  return { id: x.station, name: String(x.name || '').replace(/\s+/g, ' ').trim(), lat: +x.lat, lon: +x.lon, f: +road, at, ...state };
}

async function stateSensors(st) {
  const hit = cache.get(st);
  if (hit && Date.now() - hit.at < 4 * 60 * 1000) return hit.list;
  const res = await fetch(`https://mesonet.agron.iastate.edu/api/1/currents.json?network=${st}_RWIS`, { signal: AbortSignal.timeout(12000) });
  if (!res.ok) throw new Error(`Road sensors answered ${res.status}`);
  const list = (await res.json()).data.map((x) => tidy(x)).filter(Boolean);
  cache.set(st, { at: Date.now(), list });
  return list;
}

/** Pavement can't be far colder than the air over it: a reading like that is a dead sensor. airC: forecast air there now. */
export const plausible = (s, airC) => airC == null || (s.f > airC * 1.8 + 32 - 18 && s.f < airC * 1.8 + 32 + 55);

/** Sensors on this drive, in driving order: [{ ...reading, seg, mile, off }]. */
export function alongRoute(list, segments) {
  const out = [];
  for (const s of list) {
    let best = NEAR_MI; let seg = -1; let at = 0;
    segments.forEach((g, i) => {
      if (haversineMi(g.mid, [s.lat, s.lon]) > g.miles + 3) return; // too far to matter: skip the close look
      g.coords.forEach(([lat, lon], k) => { const d = haversineMi([lat, lon], [s.lat, s.lon]); if (d < best) { best = d; seg = i; at = k; } });
    });
    if (seg < 0) continue;
    const { coords, startMi, miles } = segments[seg]; let before = 0; let all = 0; // how far along the stretch, by distance
    for (let k = 1; k < coords.length; k++) { all += haversineMi(coords[k - 1], coords[k]); if (k === at) before = all; }
    out.push({ ...s, seg, off: best, mile: startMi + miles * (all ? before / all : 0) });
  }
  return out.sort((a, b) => a.mile - b.mile);
}

export async function roadSensors(segments) {
  const inBox = ([w, s, e, n]) => segments.reduce((k, g) => k + (g.mid[0] >= s && g.mid[0] <= n && g.mid[1] >= w && g.mid[1] <= e), 0);
  const want = Object.entries(STATES).map(([st, box]) => [st, inBox(box)]).filter(([, k]) => k).sort((a, b) => b[1] - a[1]).slice(0, MAX_STATES);
  if (!want.length) return [];
  const got = await Promise.allSettled(want.map(([st]) => stateSensors(st)));
  if (got.every((g) => g.status === 'rejected')) throw got[0].reason;
  return alongRoute(got.flatMap((g) => g.value || []), segments);
}
