// Bakes the Buffalo Dec 23 2022 flash-freeze replay into data/buffalo-2022.json.
// Real routes (OSRM) + real archived hourly forecasts (Open-Meteo historical-forecast API).
// Run once: node scripts/bake-buffalo.mjs
import { writeFile } from 'node:fs/promises';
import { chunkRoute, gridKey } from '../js/geo.js';

const UA = { headers: { 'User-Agent': 'FreezeLine hackathon bake script' } };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const round = (n) => Math.round(n * 1e5) / 1e5;

async function route(from, to) {
  const url = `https://router.project-osrm.org/route/v1/driving/${from[1]},${from[0]};${to[1]},${to[0]}?overview=full&geometries=geojson&steps=true`;
  const res = await fetch(url, UA);
  if (!res.ok) throw new Error(`OSRM ${res.status}`);
  const r = (await res.json()).routes[0];
  await sleep(1100); // demo server asks for <= 1 request per second
  const coords = r.geometry.coordinates.map(([lon, lat]) => [round(lat), round(lon)]);
  return { coords, steps: r.legs.flatMap((l) => l.steps), miles: r.distance / 1609.34, minutes: r.duration / 60 };
}

const COMMUTE = {
  name: 'Downtown Buffalo to UB North Campus',
  fromLabel: 'Niagara Square, Buffalo',
  toLabel: 'UB North Campus, Amherst',
  from: [42.8864, -78.8781],
  to: [43.0008, -78.7890],
};

// Major corridors a county or city crew would pre-treat. Endpoints chosen so OSRM follows the named road.
const CORRIDORS = [
  { id: 'kensington', name: 'Kensington Expressway (NY 33)', from: [42.8962, -78.8560], to: [42.9330, -78.7400] },
  { id: 'i190', name: 'Niagara Thruway (I-190)', from: [42.8835, -78.8745], to: [42.9640, -78.9080] },
  { id: 'skyway', name: 'Buffalo Skyway (NY 5)', bridge: true, from: [42.8768, -78.8762], to: [42.8370, -78.8590] },
  { id: 'i90', name: 'NY State Thruway (I-90)', from: [42.9450, -78.7350], to: [42.8540, -78.7980] },
  { id: 'aurora', name: 'Aurora Expressway (NY 400)', from: [42.8660, -78.8060], to: [42.7860, -78.6550] },
  { id: 'i290', name: 'Youngmann Expressway (I-290)', from: [42.9880, -78.8900], to: [42.9780, -78.7450] },
  { id: 'i990', name: 'Lockport Expressway (I-990)', from: [42.9950, -78.7950], to: [43.0650, -78.7300] },
  { id: 'ny198', name: 'Scajaquada Expressway (NY 198)', from: [42.9310, -78.8980], to: [42.9200, -78.8420] },
];

console.log('Routing commute...');
const c = await route(COMMUTE.from, COMMUTE.to);
const commute = { ...COMMUTE, miles: c.miles, minutes: c.minutes, segments: chunkRoute(c.coords, c.steps, 28) };

const corridors = [];
for (const k of CORRIDORS) {
  console.log(`Routing ${k.name}...`);
  const r = await route(k.from, k.to);
  // Keep only the named highway: drop on-ramps and connector streets at the ends.
  const segs = chunkRoute(r.coords, r.steps, Math.max(6, Math.round(r.miles / 0.5)));
  const byRoad = {};
  for (const s of segs) byRoad[s.road] = (byRoad[s.road] || 0) + s.miles;
  const main = Object.entries(byRoad).sort((x, y) => y[1] - x[1])[0][0];
  const kept = segs.filter((s) => s.road === main);
  corridors.push({ id: k.id, name: k.name, bridge: !!k.bridge, road: main, miles: kept.reduce((x, s) => x + s.miles, 0), segments: kept });
}

// Unique weather points (grid-rounded midpoints).
const keys = new Map();
const allSegments = [...commute.segments, ...corridors.flatMap((k) => k.segments)];
for (const s of allSegments) {
  const k = gridKey(s.mid);
  if (!keys.has(k)) keys.set(k, keys.size);
  s.point = keys.get(k);
}
const pts = [...keys.keys()].map((k) => k.split(',').map(Number));
console.log(`Fetching archived forecasts for ${pts.length} points...`);

const hourly = 'temperature_2m,soil_temperature_0cm,dew_point_2m,precipitation,weather_code';
const wurl = `https://historical-forecast-api.open-meteo.com/v1/forecast?latitude=${pts.map((p) => p[0]).join(',')}&longitude=${pts.map((p) => p[1]).join(',')}&start_date=2022-12-22&end_date=2022-12-24&hourly=${hourly}&timezone=America%2FNew_York`;
const wres = await fetch(wurl, UA);
if (!wres.ok) throw new Error(`Open-Meteo ${wres.status}: ${await wres.text()}`);
let w = await wres.json();
if (!Array.isArray(w)) w = [w];

const out = {
  meta: {
    title: 'Buffalo flash freeze, Dec 23 2022',
    note: 'Archived hourly model forecasts (Open-Meteo historical-forecast API). Routes from OSRM / OpenStreetMap.',
    timezone: 'America/New_York',
    hours: w[0].hourly.time,
    startIndex: w[0].hourly.time.indexOf('2022-12-23T00:00'),
  },
  points: w.map((p) => ({
    lat: p.latitude,
    lon: p.longitude,
    air: p.hourly.temperature_2m,
    soil: p.hourly.soil_temperature_0cm,
    dew: p.hourly.dew_point_2m,
    precip: p.hourly.precipitation,
    code: p.hourly.weather_code,
  })),
  commute,
  corridors,
};
// Drop OSRM step objects; keep only what the app draws.
const slim = (s) => ({ coords: s.coords, miles: +s.miles.toFixed(3), road: s.road, startMi: +s.startMi.toFixed(3), point: s.point });
out.commute.segments = out.commute.segments.map(slim);
out.corridors = out.corridors.map((k) => ({ ...k, segments: k.segments.map(slim) }));

await writeFile(new URL('../data/buffalo-2022.json', import.meta.url), JSON.stringify(out));
console.log('Wrote data/buffalo-2022.json');
console.log('Commute:', commute.miles.toFixed(1), 'mi,', commute.minutes.toFixed(0), 'min. Roads:', [...new Set(commute.segments.map((s) => s.road))].join(' | '));
for (const k of corridors) console.log(k.name, '->', k.road, k.miles.toFixed(1), 'mi,', k.segments.length, 'segments');
