// Historical Central NJ storm backtest for FreezeLine's scoreHour() risk rules.
// Pulls Open-Meteo ERA5 reanalysis hourly weather (free, no key) and prints honest results:
// hits, partial detections, misses, false alarms on a warm control period, and data caveats.
// Run: node scripts/backtest.mjs
import { scoreHour, HIGH, ELEVATED } from '../js/risk.js';

const EVENTS = [
  { name: 'Jan 22-26 2026 Coastal Winter Storm', start: '2026-01-22', end: '2026-01-26', lat: 40.52, lon: -74.41, kind: 'storm' },
  { name: 'Dec 25-28 2025 Freezing Rain/Snow', start: '2025-12-25', end: '2025-12-28', lat: 40.52, lon: -74.41, kind: 'storm' },
  { name: 'Dec 2 2025 Somerset Freezing Rain (0.06" glaze)', start: '2025-12-01', end: '2025-12-03', lat: 40.57, lon: -74.55, kind: 'storm' },
  { name: 'Feb 6 2025 Ice Mix / Commute Black Ice', start: '2025-02-05', end: '2025-02-07', lat: 40.52, lon: -74.41, kind: 'storm' },
  { name: 'Feb 8-9 2025 Icy Mix / Freezing Drizzle', start: '2025-02-07', end: '2025-02-10', lat: 40.52, lon: -74.41, kind: 'storm' },
  { name: 'Dec 24 2024 Christmas Eve Icy Mix', start: '2024-12-23', end: '2024-12-25', lat: 40.52, lon: -74.41, kind: 'storm' },
  { name: 'Warm Control (May 10-12 2025)', start: '2025-05-10', end: '2025-05-12', lat: 40.52, lon: -74.41, kind: 'control' },
];

console.log('FreezeLine Historical Backtest — Central NJ (Open-Meteo ERA5 Reanalysis)');
console.log('Caveat: archive provides soil_temperature_0_to_7cm (not 0cm or asphalt/bridge deck).\n');

let stormTotal = 0; let stormHigh = 0; let stormElevPlus = 0;
let controlHours = 0; let controlFalseAlerts = 0;

for (const ev of EVENTS) {
  const url = `https://archive-api.open-meteo.com/v1/archive?latitude=${ev.lat}&longitude=${ev.lon}`
    + `&start_date=${ev.start}&end_date=${ev.end}`
    + '&hourly=temperature_2m,soil_temperature_0_to_7cm,dew_point_2m,precipitation,weather_code&timezone=America%2FNew_York';
  const res = await fetch(url);
  if (!res.ok) { console.log(`${ev.name}: HTTP ${res.status}`); continue; }
  const h = (await res.json()).hourly;
  const p = {
    air: h.temperature_2m,
    soil: h.soil_temperature_0_to_7cm,
    dew: h.dew_point_2m,
    precip: h.precipitation,
    code: h.weather_code,
  };
  const counts = [0, 0, 0];
  let firstElev = -1; let firstHigh = -1;
  const reasons = {};
  for (let i = 0; i < h.time.length; i++) {
    const r = scoreHour(p, i);
    counts[r.level]++;
    if (r.level >= ELEVATED && firstElev < 0) firstElev = i;
    if (r.level === HIGH && firstHigh < 0) firstHigh = i;
    if (r.level >= ELEVATED) reasons[r.short] = (reasons[r.short] || 0) + 1;
  }
  const fzCodeHrs = h.weather_code.filter((c) => [56, 57, 66, 67].includes(c)).length;
  const status = ev.kind === 'control'
    ? (counts[1] + counts[2] === 0 ? 'PASS (0 false alerts)' : `FALSE ALERTS: ${counts[1] + counts[2]}`)
    : (counts[2] > 0 ? 'DETECTED (HIGH)' : counts[1] > 0 ? 'PARTIAL (ELEVATED only)' : 'MISSED');

  if (ev.kind === 'storm') {
    stormTotal++;
    if (counts[2] > 0) stormHigh++;
    if (counts[1] + counts[2] > 0) stormElevPlus++;
  } else {
    controlHours += h.time.length;
    controlFalseAlerts += counts[1] + counts[2];
  }

  console.log(`${ev.name}`);
  console.log(`  Result: ${status} | L/E/H hrs: ${counts.join('/')} (of ${h.time.length}h) | ERA5 fz-rain codes: ${fzCodeHrs}h`);
  console.log(`  First Elevated: ${firstElev >= 0 ? h.time[firstElev] : 'none'} | First High: ${firstHigh >= 0 ? h.time[firstHigh] : 'none'}`);
  if (Object.keys(reasons).length) console.log(`  Triggers: ${Object.entries(reasons).map(([k, v]) => `${k} (${v}h)`).join(', ')}`);
  console.log('');
}

console.log('Summary:');
console.log(`  Documented NJ storms flagged ELEVATED+: ${stormElevPlus}/${stormTotal}`);
console.log(`  Documented NJ storms flagged HIGH:      ${stormHigh}/${stormTotal}`);
console.log(`  Warm control false alerts:              ${controlFalseAlerts}/${controlHours} hrs`);
