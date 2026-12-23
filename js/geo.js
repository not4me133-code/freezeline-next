// Route geometry helpers (no DOM use).

const R_MI = 3958.8;

export function haversineMi([lat1, lon1], [lat2, lon2]) {
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R_MI * Math.asin(Math.sqrt(a));
}

// Name each vertex of the route with the OSRM step it belongs to.
function namesPerVertex(coords, steps) {
  const names = new Array(coords.length).fill('');
  if (!steps?.length) return names;
  const key = ([lat, lon]) => `${lat.toFixed(5)},${lon.toFixed(5)}`;
  const index = new Map();
  for (const step of steps) {
    // Interstate refs come as "I 94" or "I 39; I 90": show them the way road signs do.
    const ref = step.ref ? step.ref.replace(/\b(I|US) (\d+)/g, (_, p, n) => (p === 'I' ? `I-${n}` : `US ${n}`)).replace(/; /g, ' / ') : '';
    const label = ref ? `${step.name || ref}${step.name ? ` (${ref})` : ''}` : step.name;
    for (const [lon, lat] of step.geometry?.coordinates || []) {
      if (!index.has(key([lat, lon]))) index.set(key([lat, lon]), label || '');
    }
  }
  let last = '';
  coords.forEach((c, i) => {
    const n = index.get(key(c));
    if (n) last = n;
    names[i] = n || last;
  });
  return names;
}

/**
 * Split a route into `count` segments of roughly equal length.
 * coords: [[lat, lon], ...]. steps: OSRM steps (geojson geometry) for road names.
 * Returns [{ coords, miles, road, mid: [lat, lon], startMi }]
 */
export function chunkRoute(coords, steps, count) {
  const names = namesPerVertex(coords, steps);
  const cum = [0];
  for (let i = 1; i < coords.length; i++) cum.push(cum[i - 1] + haversineMi(coords[i - 1], coords[i]));
  const total = cum[cum.length - 1];
  const segments = [];
  let i = 0;
  for (let k = 0; k < count; k++) {
    const end = (total * (k + 1)) / count;
    const start = i;
    const seg = [coords[i]];
    while (i < coords.length - 1 && cum[i + 1] <= end + 1e-9) seg.push(coords[++i]);
    if (seg.length < 2 && i < coords.length - 1) seg.push(coords[++i]);
    const miles = cum[i] - cum[start];
    // Road name: the name covering most of this segment's vertices.
    const tally = {};
    for (let v = start; v <= i; v++) if (names[v]) tally[names[v]] = (tally[names[v]] || 0) + 1;
    const road = Object.entries(tally).sort((a, b) => b[1] - a[1])[0]?.[0] || 'Unnamed road';
    segments.push({ coords: seg, miles, road, mid: seg[Math.floor(seg.length / 2)], startMi: cum[start] });
  }
  return segments.filter((s) => s.coords.length >= 2 && s.miles > 0);
}

// Round a point to the weather grid we query (~1 km), so nearby segments share one forecast.
export const gridKey = ([lat, lon]) => `${lat.toFixed(2)},${lon.toFixed(2)}`;

// Match named bridge corridors immediately without waiting on network lookups.
export const isBridgeName = (name) => /\b(bridge|overpass|viaduct|causeway|skyway|river\s+xing)\b/i.test(name || '');

// ---- Bridges the route actually drives over ----
const M_PER_DEG = 111320;
const flat = (lat0) => { const kx = M_PER_DEG * Math.cos((lat0 * Math.PI) / 180); return ([lat, lon]) => [lon * kx, lat * M_PER_DEG]; };

// Drop points that barely bend the line (Douglas-Peucker, tolerance in meters) so a long route fits in one query.
export function simplifyLine(coords, tolM = 4) {
  if (coords.length < 3) return coords.slice();
  const P = coords.map(flat(coords[0][0]));
  const keep = new Uint8Array(coords.length); keep[0] = keep[coords.length - 1] = 1;
  const stack = [[0, coords.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const dx = P[b][0] - P[a][0]; const dy = P[b][1] - P[a][1]; const len2 = dx * dx + dy * dy;
    let far = -1; let farD = tolM;
    for (let i = a + 1; i < b; i++) {
      const t = len2 ? Math.max(0, Math.min(1, ((P[i][0] - P[a][0]) * dx + (P[i][1] - P[a][1]) * dy) / len2)) : 0;
      const d = Math.hypot(P[i][0] - P[a][0] - t * dx, P[i][1] - P[a][1] - t * dy);
      if (d > farD) { farD = d; far = i; }
    }
    if (far > 0) { keep[far] = 1; stack.push([a, far], [far, b]); }
  }
  return coords.filter((_, i) => keep[i]);
}

// ways: [[[lat, lon], ...], ...] of OpenStreetMap bridges near the route.
// A bridge counts only if the route runs along it: both ends sit on the route and it points the same way.
// That leaves out overpasses that cross above the road. Pieces of one bridge (and its twin deck) count once.
// Returns Map(segment index -> number of bridges).
export function matchBridges(segments, ways, { offM = 15, turnDeg = 30, gapM = 50 } = {}) {
  const out = new Map();
  if (!segments.length) return out;
  const xy = flat(segments[0].coords[0][0]);
  const edges = []; let run = 0;
  segments.forEach((s, seg) => {
    for (let i = 1; i < s.coords.length; i++) {
      const a = xy(s.coords[i - 1]); const b = xy(s.coords[i]); const len = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (len > 0) { edges.push({ a, b, len, at: run, seg }); run += len; }
    }
  });
  const spans = [];
  for (const way of ways) {
    if (way.length < 2) continue;
    const p = xy(way[0]); const q = xy(way.at(-1));
    const wx = q[0] - p[0]; const wy = q[1] - p[1]; const wl = Math.hypot(wx, wy);
    if (!wl) continue;
    const snap = (pt) => {
      let best = null;
      for (const e of edges) {
        const dx = e.b[0] - e.a[0]; const dy = e.b[1] - e.a[1];
        const t = Math.max(0, Math.min(1, ((pt[0] - e.a[0]) * dx + (pt[1] - e.a[1]) * dy) / (e.len * e.len)));
        const d = Math.hypot(pt[0] - e.a[0] - t * dx, pt[1] - e.a[1] - t * dy);
        if (d <= offM && (!best || d < best.d)) best = { d, at: e.at + t * e.len, seg: e.seg };
      }
      return best;
    };
    const A = snap(p); if (!A) continue;
    const B = snap(q); if (!B) continue;
    const along = Math.abs(A.at - B.at);
    // Compare the way with the stretch of route between its two ends: a crossing road covers almost none of it.
    if (along < wl * Math.cos((turnDeg * Math.PI) / 180) || along > wl * 1.5 + 2 * offM) continue;
    const [lo, hi] = A.at <= B.at ? [A, B] : [B, A];
    spans.push({ from: lo.at, to: hi.at, seg: lo.seg });
  }
  spans.sort((x, y) => x.from - y.from);
  let end = -Infinity;
  for (const s of spans) {
    if (s.from > end + gapM) out.set(s.seg, (out.get(s.seg) || 0) + 1);
    end = Math.max(end, s.to);
  }
  return out;
}
