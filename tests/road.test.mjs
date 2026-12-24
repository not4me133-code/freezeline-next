import { test } from 'node:test';
import assert from 'node:assert/strict';
import { roadTemps, iceChance } from '../js/road.js';
import { scoreHour, surfaceAt, HIGH, ELEVATED, LOW, LIKELY, WATCH } from '../js/risk.js';
import { tidy, sensorState, alongRoute, plausible } from '../js/sensors.js';
import { planGrid, covers, refine, holdFor, pack, unpack } from '../js/freeze.js';

// 60 hours of the same weather, with a day and a night in the sun.
const day = (o = {}) => { const n = 60; const f = (v) => Array.from({ length: n }, (_, i) => (typeof v === 'function' ? v(i) : v)); return { temperature_2m: f(o.air ?? 0), dew_point_2m: f(o.dew ?? -4), wind_speed_10m: f(o.wind ?? 10), cloud_cover: f(o.cloud ?? 60), shortwave_radiation: f(o.sun ?? 0), precipitation: f(o.wet ?? 0), weather_code: f(o.code ?? 3) }; };
const at = (o, i = 59) => { const h = day(o); const road = roadTemps(h); const ice = iceChance(h, road); return { road: road[i], ice: ice[i] }; };

test('a summer day has no ice and a road warmer than the air in the sun', () => {
  const s = at({ air: 28, dew: 15, sun: 800, cloud: 5 }); assert.ok(s.road > 28, `road ${s.road}`); assert.ok(s.ice < 0.02, `ice ${s.ice}`);
  assert.ok(at({ air: 12, dew: 8, wet: 1, code: 61 }).ice < 0.05, 'rain on a 12 C day');
});
test('steady snow at -6 C is likely ice, a dry -6 C day is much less', () => {
  const snow = at({ air: -6, dew: -7, wet: 0.6, code: 73, cloud: 100 }).ice; const dry = at({ air: -6, dew: -16 }).ice;
  assert.ok(snow > LIKELY, `snow ${snow}`); assert.ok(dry < snow / 2, `dry ${dry}`);
});
test('colder air means a colder road, and chances stay between 0 and 1', () => {
  let last = -99;
  for (const air of [-20, -10, -4, 0, 4, 10, 20]) { const s = at({ air, dew: air - 4 }); assert.ok(s.road > last); last = s.road; assert.ok(s.ice >= 0 && s.ice <= 1); }
});
test('no answer without enough history, or with a hole in the data', () => {
  const h = day({}); const road = roadTemps(h); assert.equal(road[3], null); assert.equal(iceChance(h, road)[10], null);
  h.wind_speed_10m[59] = null; assert.equal(roadTemps(h)[59], null);
});
test('levels follow the chance, and freezing rain is always high', () => {
  const P = (ice, code = 3, road = -1) => ({ air: [1, 1], soil: [0, 0], dew: [-3, -3], precip: [0, 0], code: [3, code], road: [road, road], ice: [ice, ice] });
  assert.equal(scoreHour(P(LIKELY), 1).level, HIGH); assert.equal(scoreHour(P(WATCH), 1).level, ELEVATED); assert.equal(scoreHour(P(WATCH - 0.01), 1).level, LOW);
  assert.equal(scoreHour(P(0.02, 66), 1).level, HIGH);
  assert.equal(surfaceAt(P(0.2), 1), -1);
});

test('road sensors: old, missing and broken readings are dropped', () => {
  const now = Date.parse('2026-12-24T18:30:00Z'); const x = { station: 'A', name: 'I-90', lat: 41.5, lon: -81.6, utc_valid: '2026-12-24T18:25:00Z', tmpf: 35, tsf0: 33, scond0: 'Wet' };
  assert.equal(tidy(x, now).key, 'wet');
  for (const bad of [{ tsf0: null }, { tsf0: 14.018006 }, { tsf0: 5 }, { tsf0: 200 }, { utc_valid: '2026-12-24T12:00:00Z' }, { tsf0: 45, scond0: 'Ice Warning' }]) assert.equal(tidy({ ...x, ...bad }, now), null, JSON.stringify(bad));
  assert.equal(sensorState('Snow Warning', 28).say, 'Ice or snow'); assert.equal(plausible({ f: 14 }, 3), false); assert.equal(plausible({ f: 30 }, 0), true);
});
test('road sensors: only the ones on the drive, in driving order', () => {
  const seg = (lat, lon, startMi) => ({ mid: [lat, lon + 0.1], miles: 10, startMi, coords: [[lat, lon], [lat, lon + 0.1], [lat, lon + 0.2]] });
  const list = [{ id: 'far', lat: 43, lon: -80 }, { id: 'b', lat: 42, lon: -79.7 }, { id: 'a', lat: 42.005, lon: -79.99 }];
  assert.deepEqual(alongRoute(list, [seg(42, -80, 0), seg(42, -79.8, 10)]).map((s) => s.id), ['a', 'b']);
});

test('freeze line grid covers the view and stays inside the free weather limit', () => {
  for (const v of [{ w: -125, s: 25, e: -66, n: 49 }, { w: -82, s: 41, e: -77, n: 44 }, { w: -78.9, s: 42.85, e: -78.8, n: 42.9 }]) {
    const g = planGrid(v); assert.ok(covers(g, v)); assert.ok(g.cols * g.rows <= 240, `${g.cols}x${g.rows}`);
  }
  assert.equal(holdFor(240, 1000, []), 0); assert.ok(holdFor(240, 1000, [[900, 240]]) > 59000); assert.equal(holdFor(240, 70000, [[900, 240]]), 0);
  const hour = Array.from({ length: 10 }, (_, i) => [i * 120000, 240]); // 2,400 points this hour: wait, and leave the rest for the drive
  assert.ok(holdFor(240, 1300000, hour) > 2e6); assert.equal(holdFor(240, 3700000, hour), 0);
  assert.deepEqual(unpack(pack([[1.25, null, -30], [0, 4, 5.5]]), 3), [[1.25, null, -30], [0, 4, 5.5]]);
});
test('the smooth surface still passes through the forecast points', () => {
  const src = [0, 4, -2, 6, 1, 3, 5, -1, 2]; const f = refine(src, 3, 3, 4); assert.equal(f.cols, 9);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) assert.ok(Math.abs(f.data[r * 4 * f.cols + c * 4] - src[r * 3 + c]) < 1e-5);
});
