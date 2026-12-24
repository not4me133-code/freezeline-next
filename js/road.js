// What the road itself will be like, learned from real sensors set into state highways.
// Weather models forecast the air. Ice depends on the pavement, which soaks up sun by day, loses heat at night
// and remembers yesterday's snow. Two small neural networks learned that from state highway sensors:
//   roadTemps  the pavement temperature
//   iceChance  the chance a sensor in that road would report ice, snow, slush or frost
// Trained by ml/, tested on roads and a winter they never saw (ml/results.json). They run on this device.
import model from './road-model.js';

export const ROAD_VARS = 'temperature_2m,dew_point_2m,wind_speed_10m,cloud_cover,shortwave_radiation,precipitation';
const LAG = 12; // hours of weather needed before the first road temperature
const MEMORY = 24; // hours of road temperature needed before the first ice chance
const SNOW = new Set([71, 73, 75, 77, 85, 86]);
const WET = 0.1;

// Weather unlike anything a network learned from is held at the edge of what it knows, so it can't run away.
function run(net, raw) {
  let x = raw.map((v, k) => Math.max(-4, Math.min(4, (v - net.mu[k]) / net.sd[k])));
  net.layers.forEach(([w, b], l) => {
    const y = b.slice();
    for (let r = 0; r < x.length; r++) { const row = w[r]; const v = x[r]; for (let c = 0; c < y.length; c++) y[c] += v * row[c]; }
    x = l < net.layers.length - 1 ? y.map(Math.tanh) : y;
  });
  return x[0];
}
const mean = (x, i, k) => { let s = 0; for (let j = i - k + 1; j <= i; j++) s += x[j]; return s / k; };
const sum = (x, i, k) => { let s = 0; for (let j = Math.max(0, i - k + 1); j <= i; j++) s += x[j] || 0; return s; };

/** Road temperature (°C) for every hour of one spot, from Open-Meteo's hourly arrays. Null where the forecast has gaps. */
export function roadTemps(h) {
  const { temperature_2m: A, dew_point_2m: D, wind_speed_10m: W, cloud_cover: C, shortwave_radiation: S, precipitation: P } = h;
  const n = A?.length || 0; const out = new Array(n).fill(null);
  if (!D || !W || !C || !S || !P) return out;
  let good = 0; // hours in a row with a full forecast
  for (let i = 0; i < n; i++) {
    good = A[i] == null || D[i] == null || W[i] == null || C[i] == null || S[i] == null ? 0 : good + 1;
    if (good < LAG) continue;
    const a = A[i];
    out[i] = a + run(model.road, [a / 10, (mean(A, i, 3) - a) / 3, (mean(A, i, 6) - a) / 4, (mean(A, i, 12) - a) / 5, (a - D[i]) / 5, Math.sqrt(Math.max(W[i], 0)) / 4, C[i] / 100,
      S[i] / 300, mean(S, i, 3) / 300, mean(S, i, 6) / 300, Math.min(sum(P, i, 3), 6) / 3, Math.min(sum(P, i, 12), 12) / 6, (P[i] || 0) >= WET ? 1 : 0]);
  }
  return out;
}

/** Chance (0 to 1) of ice, snow, slush or frost on the road for every hour. Needs weather_code too. */
export function iceChance(h, road = roadTemps(h)) {
  const { temperature_2m: A, dew_point_2m: D, wind_speed_10m: W, cloud_cover: C, shortwave_radiation: S, precipitation: P, weather_code: K } = h;
  const n = road.length; const out = new Array(n).fill(null);
  if (!K) return out;
  const snow = P.map((p, i) => (SNOW.has(K[i]) ? p || 0 : 0)); const lg = (x) => Math.log1p(x * 4);
  let since = 24; let good = 0;
  for (let i = 0; i < n; i++) {
    since = (P[i] || 0) >= WET ? 0 : Math.min(24, since + 1);
    good = road[i] == null ? 0 : good + 1;
    if (good < MEMORY) continue;
    const r = road[i]; let lo = Infinity; let hi = -Infinity;
    for (let j = i - 5; j <= i; j++) lo = Math.min(lo, road[j]);
    for (let j = i - 11; j <= i; j++) hi = Math.max(hi, road[j]);
    const z = run(model.ice, [r / 5, Math.tanh(r / 1.5), A[i] / 8, (D[i] - r) / 3, lg(sum(P, i, 3)), lg(sum(P, i, 12)), lg(sum(P, i, 24)), lg(sum(snow, i, 3)), lg(sum(snow, i, 12)), lg(sum(snow, i, 24)),
      lg(sum(snow, i, 48)), lg(sum(snow, i, 72)), lg(sum(P, i, 48)), mean(road, i, 24) / 5, since / 12, lo / 5, hi / 5, S[i] / 300, mean(S, i, 6) / 300, C[i] / 100, Math.sqrt(Math.max(W[i], 0)) / 4]);
    out[i] = 1 / (1 + Math.exp(-z));
  }
  return out;
}
