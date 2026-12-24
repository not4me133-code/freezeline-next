// Live mode: address -> route -> hourly forecast along the route. All free, no keys.
import { chunkRoute, chunkNamed, sharedWith, gridKey, haversineMi, simplifyLine, matchBridges } from './geo.js';
import { isIceAlert, sortAlerts } from './alerts.js';
import { roadTemps, iceChance } from './road.js';

const TIMEOUT_MS = 8000;
const FORECAST_TIMEOUT_MS = 25000;
const FORECAST_CACHE_MS = 15 * 60 * 1000;
const FORECAST_KEEP_MS = 12 * 60 * 60 * 1000; // an older forecast is kept only for when there's no signal, and shown with its real age
const ROUTES_KEPT = 5;
const FORECASTS_KEPT = 5;
// One forecast about every 12 miles, so a long drive doesn't stretch one town's weather over 100 miles.
const weatherPoints = (miles) => Math.max(10, Math.min(24, Math.round(miles / 12)));

// The weather is free up to a limit per internet connection (a minute, an hour, a day). When it's reached, say so in
// plain words and don't keep asking. `limit` tells the freeze line how long to leave it alone.
export async function overLimit(res) {
  const said = await Promise.resolve().then(() => res.json()).then((j) => String(j.reason), () => '');
  const limit = /daily/i.test(said) ? 'day' : /hourly/i.test(said) ? 'hour' : 'minute';
  return Object.assign(new Error({
    day: 'The free weather service has reached today’s limit for your internet connection. Try mobile data, or try again tomorrow.',
    hour: 'The free weather service has reached this hour’s limit for your internet connection. Try mobile data, or try again next hour.',
    minute: 'The weather service is busy. Try again in a minute.',
  }[limit]), { limit });
}

async function getJSON(url, what, timeoutMs = TIMEOUT_MS) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    if (res.status === 429 && what === 'Weather service') throw await overLimit(res);
    if (!res.ok) throw new Error(`${what} answered ${res.status}`);
    return await res.json();
  } catch (e) {
    if (e.name === 'AbortError') throw new Error(`${what} took too long to answer. Try again.`);
    if (e instanceof TypeError) throw new Error(`Couldn’t reach the ${what.toLowerCase()}. Check your connection.`);
    throw e;
  } finally {
    clearTimeout(timer);
  }
}

/* ---- Routes: the fastest way, and up to two others that are really different ---- */
const pieces = (miles) => Math.max(12, Math.min(miles > 200 ? 60 : 40, Math.round(miles / 0.4)));

// Valhalla's road names come as a list: ["I 90 East", "New York State Thruway"]. Say it the way the signs do.
const NUMBER = /^(?:([A-Z]{1,3}|Highway|Route)[ -]?)?(\d{1,4}[A-Z]?)(?: (?:North|South|East|West))?$/;
export function roadName(list, numbers = new Map()) {
  let ref = ''; let base = '';
  for (const n of list || []) {
    const m = NUMBER.exec(n);
    if (m) { if (!ref) ref = m[1] === 'I' ? `I-${m[2]}` : `${/^[A-Z]{1,3}$/.test(m[1] || '') ? m[1] : 'Hwy'} ${m[2]}`; } else if (!base) base = n;
  }
  if (!ref) ref = numbers.get(base) || '';
  return ref && base ? `${base} (${ref})` : ref || base;
}
/** Some stretches come with only a road's name. If another stretch gives that name one number, and always the same one, use it. */
export function roadNumbers(lists) {
  const seen = new Map();
  for (const l of lists) { const m = /^(.*) \((.+)\)$/.exec(roadName(l)); if (m) seen.set(m[1], seen.has(m[1]) && seen.get(m[1]) !== m[2] ? '' : m[2]); }
  return seen;
}

/** The line on the map, packed the way Valhalla sends it: differences between points, in millionths of a degree. */
export function unpackLine(str) {
  const out = []; let i = 0; let lat = 0; let lon = 0;
  const next = () => { let x = 0; let shift = 0; let b; do { b = str.charCodeAt(i++) - 63; x |= (b & 31) << shift; shift += 5; } while (b >= 32); return x & 1 ? ~(x >> 1) : x >> 1; };
  while (i < str.length) { lat += next(); lon += next(); out.push([+(lat / 1e6).toFixed(5), +(lon / 1e6).toFixed(5)]); }
  return out;
}

const SLOW_MS = 3500;
const FAST_MPH = 57; // a highway you drive this fast on is a real highway: those are plowed and salted first
async function fromValhalla(a, b) {
  const ask = { locations: [a, b].map((p) => ({ lat: +p.lat.toFixed(6), lon: +p.lon.toFixed(6) })), costing: 'auto', alternates: 2, units: 'miles' };
  const d = await getJSON(`https://valhalla1.openstreetmap.de/route?json=${encodeURIComponent(JSON.stringify(ask))}`, 'Route service');
  const trips = [d.trip, ...(d.alternates || []).map((x) => x.trip)].filter((t) => t?.legs?.length);
  const numbers = roadNumbers(trips.flatMap((t) => t.legs[0].maneuvers.map((m) => m.street_names)));
  return trips.map((t) => {
    const leg = t.legs[0]; const coords = unpackLine(leg.shape); const names = new Array(coords.length).fill(''); const fast = new Array(coords.length).fill(false);
    let last = ''; let quick = 0;
    for (const m of leg.maneuvers) {
      last = roadName(m.street_names, numbers) || last; // a ramp without a name belongs to the road it leaves
      const f = !!m.highway && m.length / (m.time / 3600) > FAST_MPH; if (f) quick += m.length;
      names.fill(last, m.begin_shape_index, m.end_shape_index + 1); fast.fill(f, m.begin_shape_index, m.end_shape_index + 1);
    }
    const miles = t.summary.length;
    return { miles, minutes: t.summary.time / 60, fast: miles ? quick / miles : 0, segments: chunkNamed(coords, names, pieces(miles), fast) };
  });
}
async function fromOsrm(a, b) {
  const d = await getJSON(`https://router.project-osrm.org/route/v1/driving/${a.lon},${a.lat};${b.lon},${b.lat}?overview=full&geometries=geojson&steps=true&alternatives=true`, 'Route service')
    .catch((e) => { throw / answered 400/.test(e.message) ? new Error('There’s no road between those places.') : e; }); // it answers 400 when it finds no way
  return (d.routes || []).map((r) => {
    const miles = r.distance / 1609.34;
    const segments = chunkRoute(r.geometry.coordinates.map(([lon, lat]) => [lat, lon]), r.legs.flatMap((l) => l.steps), pieces(miles));
    for (const s of segments) { s.fast = /\bI-\d/.test(s.road); s.coords = s.coords.map(([lat, lon]) => [+lat.toFixed(5), +lon.toFixed(5)]); }
    return { miles, minutes: r.duration / 60, fast: segments.reduce((x, s) => x + (s.fast ? s.miles : 0), 0) / (miles || 1), segments };
  });
}

// Another way is worth showing when a real part of it is on other roads and it doesn't take far longer.
// In town every street shares the same forecast, so a second way would only look like a choice.
const NEAR_TRIP_MI = 8;
export function otherWays([main, ...rest]) {
  if (!main || main.miles < NEAR_TRIP_MI) return [];
  const kept = [];
  for (const r of rest) {
    if (r.minutes > main.minutes * 1.5 + 10) continue;
    const own = (from) => { const sh = sharedWith(r.segments, from.segments); return r.segments.reduce((x, s, i) => x + (sh[i] < 0 ? s.miles : 0), 0); };
    if ([main, ...kept].every((k) => own(k) >= Math.max(2, r.miles * 0.12))) kept.push(r);
  }
  return kept.slice(0, 2);
}

/** Every way worth showing, fastest first. */
export async function routes(a, b) {
  if (haversineMi([a.lat, a.lon], [b.lat, b.lon]) < 0.1) throw new Error('Those are the same place. Pick a different destination.');
  const key = `fl:route:v4:${a.lat.toFixed(4)},${a.lon.toFixed(4)}:${b.lat.toFixed(4)},${b.lon.toFixed(4)}`;
  try { const hit = JSON.parse(localStorage.getItem(key)); if (Array.isArray(hit) && hit.length) return hit; } catch {}
  // Valhalla first: it offers other ways far more often and its drive times are closer. OSRM is the backup, and takes the
  // very long drives Valhalla turns down.
  const some = (list) => { const ok = list.filter((r) => r.segments.length); if (!ok.length) throw new Error('There’s no road between those places.'); return ok; };
  let done = false;
  const first = fromValhalla(a, b).then((x) => { const r = some(x); done = true; return r; });
  const backup = (async () => { // ask the backup as soon as the first one fails, or when it's slow to answer
    await Promise.race([first.catch(() => {}), new Promise((r) => setTimeout(r, SLOW_MS))]);
    return done ? first : some(await fromOsrm(a, b));
  })();
  const found = await Promise.any([first, backup]).catch((e) => { throw e.errors[1]; });
  found.sort((x, y) => x.minutes - y.minutes);
  const out = [found[0], ...otherWays(found)];
  pruneRoutes();
  try { localStorage.setItem(key, JSON.stringify(out)); } catch {}
  return out;
}

// Old routes used to pile up until saving a drive silently failed. Keep only a few.
function pruneRoutes() {
  try {
    const keys = Object.keys(localStorage);
    keys.filter((k) => /^fl:route:v[123]:|^fl:wx:v[12]:/.test(k)).forEach((k) => localStorage.removeItem(k));
    keys.filter((k) => k.startsWith('fl:route:v4:')).slice(ROUTES_KEPT - 1).forEach((k) => localStorage.removeItem(k));
    keys.filter((k) => k.startsWith('fl:bridges:')).slice(60).forEach((k) => localStorage.removeItem(k));
  } catch {}
}

// The other ways use the main drive's forecast wherever they share its road, so the same road never shows two answers.
// Only the stretches of their own ask for more weather.
const NEAR_POINT_MI = 3;
export function pointsForOthers(main, others, pts) {
  const all = [...pts];
  for (const r of others) {
    const shared = sharedWith(r.segments, main);
    const own = r.segments.filter((_, i) => shared[i] < 0);
    const keys = [...new Set(own.map((s) => gridKey(s.mid)))].map((k) => k.split(',').map(Number));
    const n = Math.min(keys.length, Math.max(3, Math.min(12, Math.round(own.reduce((x, s) => x + s.miles, 0) / 12))));
    for (let i = 0; i < n; i++) {
      const p = keys[n === 1 ? 0 : Math.round((i * (keys.length - 1)) / (n - 1))];
      if (all.every((q) => haversineMi(p, q) >= NEAR_POINT_MI)) all.push(p);
    }
    r.segments.forEach((s, i) => {
      if (shared[i] >= 0) { s.point = main[shared[i]].point; return; }
      let best = Infinity; all.forEach((q, k) => { const d = haversineMi(s.mid, q); if (d < best) { best = d; s.point = k; } });
    });
  }
  return all;
}

function sampleWeatherPoints(segments) {
  const MAX_WEATHER_POINTS = weatherPoints(segments.reduce((x, s) => x + s.miles, 0));
  const unique = [];
  const seen = new Set();
  for (const s of segments) {
    const k = gridKey(s.mid);
    if (!seen.has(k)) { seen.add(k); unique.push(k.split(',').map(Number)); }
  }
  if (unique.length <= MAX_WEATHER_POINTS) {
    const idx = new Map(unique.map((p, i) => [`${p[0].toFixed(2)},${p[1].toFixed(2)}`, i]));
    for (const s of segments) s.point = idx.get(gridKey(s.mid));
    return unique;
  }
  const picked = [];
  for (let i = 0; i < MAX_WEATHER_POINTS; i++) {
    picked.push(unique[Math.round((i * (unique.length - 1)) / (MAX_WEATHER_POINTS - 1))]);
  }
  for (const s of segments) {
    let best = 0; let bestD = Infinity;
    for (let j = 0; j < picked.length; j++) {
      const d = haversineMi(s.mid, picked[j]);
      if (d < bestD) { bestD = d; best = j; }
    }
    s.point = best;
  }
  return picked;
}

function pruneForecastCache() {
  try {
    const now = Date.now(); const kept = [];
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (!k || !k.startsWith('fl:wx:v3:')) continue;
      const row = JSON.parse(localStorage.getItem(k) || 'null');
      if (!row || now - row.ts > FORECAST_KEEP_MS) localStorage.removeItem(k); else kept.push([row.ts, k]);
    }
    kept.sort((x, y) => y[0] - x[0]).slice(FORECASTS_KEPT - 1).forEach(([, k]) => localStorage.removeItem(k));
  } catch {}
}

async function fetchWeatherRaw(pts) {
  const buildUrl = (batch) => `https://api.open-meteo.com/v1/forecast?latitude=${batch.map((p) => p[0]).join(',')}&longitude=${batch.map((p) => p[1]).join(',')}`
    + '&hourly=temperature_2m,soil_temperature_0cm,dew_point_2m,precipitation,weather_code,wind_speed_10m,cloud_cover,shortwave_radiation&past_days=3&forecast_days=4&timezone=auto&timeformat=unixtime';
  const fetchOne = async (batch) => {
    const res = await getJSON(buildUrl(batch), 'Weather service', FORECAST_TIMEOUT_MS);
    return Array.isArray(res) ? res : [res];
  };
  try {
    return await fetchOne(pts);
  } catch (err) {
    if (pts.length <= 5 || err.limit) throw err; // over the limit: asking again only makes you wait
    // Retry sequentially in smaller 5-point batches, in case one big answer timed out.
    const out = [];
    for (let i = 0; i < pts.length; i += 5) {
      if (i > 0) await new Promise((r) => setTimeout(r, 1000));
      out.push(...await fetchOne(pts.slice(i, i + 5)));
    }
    return out;
  }
}

export async function forecast(segments, { force = false, others = [] } = {}) {
  const pts = pointsForOthers(segments, others, sampleWeatherPoints(segments));
  const cacheKey = `fl:wx:v3:${pts.map((p) => `${p[0].toFixed(2)},${p[1].toFixed(2)}`).join(';')}`;
  let w = null; let old = false;
  let fetched = Date.now(); // the real age of the forecast, even when it comes from the cache
  let hit = null;
  try { hit = JSON.parse(localStorage.getItem(cacheKey) || 'null'); } catch {}
  if (!Array.isArray(hit?.w) || hit.w.length !== pts.length || Date.now() - hit.ts > FORECAST_KEEP_MS) hit = null;
  if (!force && hit && Date.now() - hit.ts < FORECAST_CACHE_MS) { w = hit.w; fetched = hit.ts; }
  if (!w) {
    try {
      w = await fetchWeatherRaw(pts);
      pruneForecastCache();
      try { localStorage.setItem(cacheKey, JSON.stringify({ ts: Date.now(), w })); } catch {}
    } catch (e) {
      if (force || !hit) throw e;
      w = hit.w; fetched = hit.ts; old = true; // no signal: the last forecast for this drive, with its real age
    }
  }
  const base = w[0];
  const baseTimes = base.hourly.time;
  const tz = base.timezone || 'UTC';
  const fmt = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23' });
  const toIso = (sec) => {
    const parts = Object.fromEntries(fmt.formatToParts(new Date(sec * 1000)).map((x) => [x.type, x.value]));
    return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:00`;
  };
  const hours = baseTimes.map(toIso);
  const nowSec = Math.floor(Date.now() / 3600000) * 3600;
  let nowIndex = baseTimes.indexOf(nowSec);
  if (nowIndex < 0) nowIndex = Math.max(0, baseTimes.findIndex((t) => t >= nowSec));
  // Reindex every point by UTC unix timestamp so routes crossing timezone boundaries stay aligned.
  const align = (p) => {
    const idx = new Map(p.hourly.time.map((t, j) => [t, j]));
    const pick = (arr) => baseTimes.map((t) => { const j = idx.get(t); return j == null ? null : arr[j]; });
    const road = roadTemps(p.hourly);
    return {
      road: pick(road),
      ice: pick(iceChance(p.hourly, road)),
      air: pick(p.hourly.temperature_2m),
      soil: pick(p.hourly.soil_temperature_0cm),
      dew: pick(p.hourly.dew_point_2m),
      precip: pick(p.hourly.precipitation),
      code: pick(p.hourly.weather_code),
    };
  };
  return { hours, times: baseTimes, nowIndex, tz, fetched, old, points: w.map(align) };
}

// Bridges the route drives over, from OpenStreetMap (Overpass). Resolves to Map(segment index -> count).
// Throws if the lookup fails, so the app can say so instead of quietly showing no bridges.
const OVERPASS = 'https://overpass-api.de/api/interpreter';
const BRIDGE_CHUNK = 400; // route points per question, so one long drive isn't one huge query
export async function detectBridges(segments) {
  if (!segments.length) return new Map();
  const line = simplifyLine(segments.flatMap((s, i) => (i ? s.coords.slice(1) : s.coords)));
  const ways = new Map();
  for (let i = 0; i < line.length - 1; i += BRIDGE_CHUNK) {
    const pts = line.slice(i, i + BRIDGE_CHUNK + 1).map(([lat, lon]) => `${lat.toFixed(5)},${lon.toFixed(5)}`);
    // Each part is saved as it arrives, so trying again after an outage picks up where it stopped.
    const cacheKey = `fl:bridges:v2:${pts.length}:${pts[0]};${pts[pts.length >> 1]};${pts.at(-1)}`;
    let part = null;
    try { part = JSON.parse(localStorage.getItem(cacheKey)); } catch {}
    if (!Array.isArray(part)) {
      // Only bridges touching the route itself, with their shape, so none are cut off by a limit.
      const found = await overpass(`[out:json][timeout:10];way(around:20,${pts.join(',')})["bridge"]["bridge"!="no"]["highway"];out geom;`);
      part = found.filter((w) => w.geometry).map((w) => [w.id, w.geometry.map((g) => [+g.lat.toFixed(5), +g.lon.toFixed(5)])]);
      try { localStorage.setItem(cacheKey, JSON.stringify(part)); } catch {}
    }
    for (const [id, shape] of part) ways.set(id, shape);
  }
  return matchBridges(segments, [...ways.values()]);
}

// This free server is sometimes busy: wait and ask again before giving up.
async function overpass(query) {
  let err;
  for (const wait of [0, 2000, 6000]) {
    if (wait) await new Promise((r) => setTimeout(r, wait));
    try {
      const res = await fetch(OVERPASS, { method: 'POST', body: new URLSearchParams({ data: query }), signal: AbortSignal.timeout(12000) });
      if (!res.ok) throw Object.assign(new Error(`Bridge lookup answered ${res.status}`), { final: res.status < 500 && res.status !== 429 });
      const j = await res.json();
      if (/error|timed out/i.test(j.remark || '')) throw new Error('Bridge lookup ran out of time'); // it answers 200 with a partial list
      return j.elements || [];
    } catch (e) { err = e; if (e.final) break; } // a refusal won't change, a busy server might
  }
  throw err;
}

// Official NWS alerts along the drive (US only, free, no API key). Points outside the US answer with an error and are skipped.
const ALERT_POINTS = 8;
export async function fetchNwsAlerts(segments) {
  if (!segments.length) return [];
  const n = Math.min(ALERT_POINTS, segments.length);
  const at = new Set(Array.from({ length: n }, (_, k) => Math.round((k * (segments.length - 1)) / Math.max(1, n - 1))));
  const answers = await Promise.allSettled([...at].map((i) => {
    const [lat, lon] = segments[i].mid;
    return getJSON(`https://api.weather.gov/alerts/active?point=${lat.toFixed(4)},${lon.toFixed(4)}`, 'Weather alerts');
  }));
  const byEvent = new Map(); // one line per kind of alert, even when several counties issue it
  for (const { value } of answers) {
    for (const { properties: p } of value?.features || []) {
      if (!p || !isIceAlert(p.event)) continue;
      const a = { event: p.event, starts: p.onset || p.effective || null, ends: p.ends || p.expires || null };
      const old = byEvent.get(a.event);
      if (!old || Date.parse(a.starts) < Date.parse(old.starts)) byEvent.set(a.event, a);
    }
  }
  return sortAlerts([...byEvent.values()]);
}

// ---- Place search ----
// As you type: Esri's World Geocoding suggest (free for searches that aren't stored, no key, built for
// autocomplete): towns, street addresses, landmarks, schools and businesses, nearest first.
// Coordinates are looked up only for the place the user picks (locate).
// Backup if Esri is down: Open-Meteo towns as you type, plus a Nominatim search row (one search per tap,
// since Nominatim's policy forbids search-as-you-type).

const near2 = (a, b) => Math.hypot(a.lat - b.lat, (a.lon - b.lon) * Math.cos((a.lat * Math.PI) / 180));
const ESRI = 'https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer';
const DEPT = /\b(Pharmacy|Photo|Vision|Optical|Auto Care|Tire|Bakery|Deli|Garden Center|Fuel|Gas Station|Pickup|Entrance)\b/i;
const POSTCODE = /^(\d{4,6}(-\d{4})?|[A-Z]\d[A-Z] ?\d[A-Z]\d)$/; // ZIP and other number-only postcodes, Canadian postcodes

// "Empire State Building, 350 5th Ave, New York, NY, 10001, USA" -> title, subtitle and a short label.
export function esriPlace(text) {
  const parts = text.split(', ').filter((x) => !POSTCODE.test(x));
  if (parts.length > 1 && parts.at(-1) === 'USA') parts.pop();
  const [title, ...rest] = parts;
  const core = rest.length > 1 && /^[A-Z]{3}$/.test(rest.at(-1)) ? rest.slice(0, -1) : rest; // drop "CAN", "FRA"...
  const town = core.length >= 2 ? core.at(-2) : core[0];
  return { title, town, subtitle: rest.join(', '), label: [title, town].filter(Boolean).join(', '), rest };
}

export async function suggest(query, near, signal) {
  try {
    return await placeSuggest(query, near, signal);
  } catch (e) {
    if (e.name === 'AbortError') throw e;
    return { items: await townSuggest(query, near, signal), fallback: true };
  }
}

async function placeSuggest(query, near, signal) {
  const at = near ? `&location=${near.lon.toFixed(4)},${near.lat.toFixed(4)}` : '';
  // Give up after 5 s (a TimeoutError, not AbortError) so the backup search takes over.
  const limited = AbortSignal.any && AbortSignal.timeout ? AbortSignal.any([signal, AbortSignal.timeout(5000)]) : signal;
  const res = await fetch(`${ESRI}/suggest?text=${encodeURIComponent(query)}&f=json&maxSuggestions=10${at}`, { signal: limited });
  if (!res.ok) throw new Error('Place search is busy.');
  const d = await res.json();
  if (!Array.isArray(d.suggestions)) throw new Error('Place search is busy.');
  const seen = new Set();
  const items = [];
  for (const s of d.suggestions) {
    if (s.isCollection) continue; // "Walmart" as a category, not one place
    const p = esriPlace(s.text);
    if (!p.title) continue;
    // One row per place: stores list each counter (pharmacy, photo...) at one address, and big places
    // list each entrance. A block apart doesn't change an ice forecast, so keep the first of each.
    const brand = `${p.title.split(" ")[0]}|${p.town}`;
    const keys = [p.label, brand, /^\d/.test(p.rest[0] || '') ? p.subtitle : ''].filter(Boolean);
    if (seen.has(p.label) || seen.has(keys[2]) || (DEPT.test(p.title) && seen.has(brand))) continue;
    keys.forEach((k) => seen.add(k));
    items.push({ key: s.magicKey, text: s.text, title: p.title, subtitle: p.subtitle, label: p.label });
  }
  return { items: items.slice(0, 5) };
}

const located = new Map();
export async function locate(p) {
  if (located.has(p.key)) return located.get(p.key);
  const d = await getJSON(`${ESRI}/findAddressCandidates?SingleLine=${encodeURIComponent(p.text)}&magicKey=${encodeURIComponent(p.key)}&f=json&maxLocations=1`, 'Place search');
  const c = d.candidates?.[0]?.location;
  if (!c) throw new Error('Couldn’t find that place on the map. Try another search.');
  const out = { lat: c.y, lon: c.x };
  located.set(p.key, out);
  return out;
}

async function townSuggest(query, near, signal) {
  const res = await fetch(`https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(query)}&count=10&language=en&format=json`, { signal });
  if (!res.ok) throw new Error('Place search is busy. Try again in a moment.');
  const d = await res.json();
  let list = (d.results || []).map((p) => ({
    lat: p.latitude,
    lon: p.longitude,
    title: p.name,
    subtitle: [p.admin1 !== p.name ? p.admin1 : '', p.country_code !== 'US' ? p.country : ''].filter(Boolean).join(', '),
    label: [p.name, p.admin1].filter(Boolean).join(', '),
    pop: p.population || 0,
  }));
  // Prefer places near where the user is (or the other picked place), then bigger places.
  if (near) list.sort((a, b) => (near2(a, near) < 3 ? 0 : 1) - (near2(b, near) < 3 ? 0 : 1) || b.pop - a.pop);
  return list.slice(0, 5);
}

let lastNominatim = 0;
export async function searchAddress(query, near, signal) {
  // Nominatim asks for at most one request per second.
  const wait = 1100 - (Date.now() - lastNominatim);
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastNominatim = Date.now();
  const box = near ? `&viewbox=${near.lon - 1.5},${near.lat + 1},${near.lon + 1.5},${near.lat - 1}` : '';
  const res = await fetch(`https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(query)}&format=jsonv2&limit=6&addressdetails=1&accept-language=en${box}`, { signal });
  if (!res.ok) throw new Error('Address search is busy. Try again in a moment.');
  const seen = new Set();
  const out = [];
  for (const p of await res.json()) {
    const a = p.address || {};
    const street = [a.house_number, a.road].filter(Boolean).join(' ');
    const town = a.city || a.town || a.village || a.hamlet || a.suburb || a.county;
    const title = p.name || street || town;
    if (!title) continue;
    const subtitle = [p.name && street ? street : '', town !== title ? town : '', a.state, a.country_code && a.country_code !== 'us' ? a.country : ''].filter(Boolean).join(', ');
    const key = `${title}|${subtitle}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ lat: +p.lat, lon: +p.lon, title, subtitle, label: [title, town].filter(Boolean).join(', ') });
  }
  return out;
}

// The town you're in, never your street: this name shows on screen and goes into links you share.
export async function reverse({ lat, lon }) {
  const d = await getJSON(`https://nominatim.openstreetmap.org/reverse?lat=${lat.toFixed(3)}&lon=${lon.toFixed(3)}&format=jsonv2&zoom=14&accept-language=en`, 'Address search');
  const a = d.address || {};
  return a.city || a.town || a.village || a.hamlet || a.county || 'Your location';
}
