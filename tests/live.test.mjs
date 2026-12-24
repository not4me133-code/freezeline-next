import test from 'node:test';
import assert from 'node:assert/strict';
const store = new Map();
globalThis.localStorage = new Proxy({
  getItem: (k) => store.get(k) ?? null, setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); },
  key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; },
}, { ownKeys: () => [...store.keys()], getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }) });
const { routes, forecast, reverse } = await import('../js/live.js');
const { scoreHour, UNKNOWN } = await import('../js/risk.js');
const HOUR = 3600;
const weather = () => { const t0 = Math.floor(Date.now() / 1000 / HOUR) * HOUR - 30 * HOUR; const time = Array.from({ length: 120 }, (_, i) => t0 + i * HOUR); const fill = (v) => time.map(() => v); return { timezone: 'America/New_York', hourly: { time, temperature_2m: fill(-5), soil_temperature_0cm: fill(-4), dew_point_2m: fill(-6), precipitation: fill(0.5), weather_code: fill(73) } }; };
const answer = (body, status = 200) => async () => ({ ok: status < 400, status, json: async () => body });
const segs = () => [{ mid: [42.9, -78.8], miles: 3, coords: [] }];

test('with no signal, the last forecast is used and keeps its real age', async () => {
  globalThis.fetch = answer(weather());
  await forecast(segs());
  const key = [...store.keys()].find((k) => k.startsWith('fl:wx:'));
  const row = JSON.parse(store.get(key)); row.ts -= 3 * HOUR * 1000; store.set(key, JSON.stringify(row));
  globalThis.fetch = async () => { throw new TypeError('Failed to fetch'); };
  const w = await forecast(segs());
  assert.equal(w.old, true); assert.equal(w.fetched, row.ts); assert.equal(w.hours.length, 120);
  await assert.rejects(forecast(segs(), { force: true }), /Check your connection/); // tapping Update still says it failed
});
test('at the free weather limit it says so in plain words, once, without asking again', async () => {
  for (const [reason, words] of [['Daily API request limit exceeded. Please try again tomorrow.', /today’s limit/], ['Hourly API request limit exceeded.', /this hour’s limit/], ['Minutely API request limit exceeded.', /in a minute/]]) {
    let asked = 0; globalThis.fetch = async () => { asked++; return { ok: false, status: 429, json: async () => ({ error: true, reason }) }; };
    const long = Array.from({ length: 40 }, (_, i) => ({ mid: [35 + i / 10, -90], miles: 10, coords: [] }));
    await assert.rejects(forecast(long), words); assert.equal(asked, 1);
  }
});
test('hours past the end of the forecast are unknown, never low', async () => {
  globalThis.fetch = answer(weather());
  const w = await forecast(segs());
  assert.equal(scoreHour(w.points[0], 119).level, 2);
  assert.equal(scoreHour(w.points[0], 120).level, UNKNOWN);
});
test('route errors are in plain words', async () => {
  await assert.rejects(routes({ lat: 42.9, lon: -78.8 }, { lat: 42.9, lon: -78.8 }), /same place/);
  globalThis.fetch = answer({ code: 'NoRoute' }, 400);
  await assert.rejects(routes({ lat: 42.9, lon: -78.8 }, { lat: 21.3, lon: -157.8 }), /no road between/);
});
test('your location is named by town, never by street', async () => {
  globalThis.fetch = answer({ name: '12 Example Street', address: { house_number: '12', road: 'Example Street', city: 'Buffalo' } });
  assert.equal(await reverse({ lat: 42.9, lon: -78.8 }), 'Buffalo');
});
test('old routes are cleared out so storage never fills up', async () => {
  for (let i = 0; i < 20; i++) { store.set(`fl:route:v3:${i}`, 'x'); store.set(`fl:route:v4:${i}`, '[]'); }
  store.set('fl:route:v2:old', 'x'); store.set('fl:saved', '[]');
  const line = [[-78.8, 42.9], [-78.7, 42.95], [-78.6, 43]];
  globalThis.fetch = answer({ routes: [{ distance: 20000, duration: 1200, geometry: { coordinates: line }, legs: [{ steps: [{ name: 'Main Street', geometry: { coordinates: line } }] }] }] });
  await routes({ lat: 42.9, lon: -78.8 }, { lat: 43, lon: -78.6 });
  assert.equal([...store.keys()].filter((k) => k.startsWith('fl:route:')).length, 5);
  assert.equal(store.get('fl:saved'), '[]');
});
