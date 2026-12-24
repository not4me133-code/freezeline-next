// Drives the freeze line's loading with a fake map, a fake weather service and a virtual clock: no browser, no network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { covers, holdFor } from '../js/freeze.js';
import { invert } from '../js/air.js';

let visit = 0; // every world is a new visit: its own copy of the module
function world({ storage = true, zoom = 7 } = {}) {
  let now = Date.parse('2026-12-24T18:10:00Z'); let q = []; let id = 1; const reqs = []; const store = new Map(); const on = {};
  let v = { w: -82, s: 41, e: -77, n: 44 }; let mode = 'ok';
  Date.now = () => now;
  globalThis.setTimeout = (f, ms = 0) => { q.push({ id, at: now + Math.max(0, ms), f }); return id++; };
  globalThis.clearTimeout = (i) => { q = q.filter((x) => x.id !== i); };
  globalThis.requestAnimationFrame = (f) => setTimeout(() => f(now), 16);
  Object.defineProperty(globalThis, 'performance', { value: { now: () => now }, configurable: true, writable: true });
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k) => store.get(k) ?? null, setItem: (k, x) => { if (!storage) throw new Error('full'); store.set(k, String(x)); } } });
  globalThis.document = { hidden: false, addEventListener: (e, f) => (on[`doc:${e}`] ??= []).push(f), createElement: () => ({ classList: { toggle() {} }, setAttribute() {} }) };
  globalThis.maplibregl = { Marker: class { setLngLat() { return this; } addTo() { return this; } remove() {} } };
  AbortSignal.timeout = () => new AbortController().signal;
  globalThis.fetch = (url, { signal }) => new Promise((ok, no) => {
    const [la, lo] = ['latitude', 'longitude'].map((k) => new RegExp(`${k}=([^&]*)`).exec(url)[1].split(',').map(Number));
    const r = { at: now, n: la.length, w: lo[0], e: lo.at(-1), aborted: false }; reqs.push(r); const m = mode;
    signal.addEventListener('abort', () => { r.aborted = true; no(Object.assign(new Error('aborted'), { name: 'AbortError' })); });
    setTimeout(() => {
      if (m === 'offline') return no(new TypeError('Failed to fetch'));
      if (m === 'busy') return ok({ ok: false, status: 429 });
      if (m === 'full') return ok({ ok: false, status: 429, json: async () => ({ reason: 'Daily API request limit exceeded.' }) });
      const t0 = Math.floor(now / 36e5) * 3600 - 14 * 3600; const time = Array.from({ length: 76 }, (_, i) => t0 + i * 3600); const f = (x) => time.map(() => x);
      return ok({ ok: true, json: async () => la.map((a) => ({ hourly: { time, temperature_2m: f((42.5 - a) * 3), dew_point_2m: f(-4), wind_speed_10m: f(8), cloud_cover: f(50), shortwave_radiation: f(0), precipitation: f(0) } })) });
    }, m === 'offline' ? 50 : 1500);
  });
  const map = {
    on: (e, f) => (on[e] ??= []).push(f), getContainer: () => ({ clientWidth: 1000, clientHeight: 1000 }), getZoom: () => zoom, isMoving: () => false,
    getCenter: () => ({ lng: (v.w + v.e) / 2, lat: (v.s + v.n) / 2 }), unproject: ([x, y]) => ({ lng: v.w + ((v.e - v.w) * x) / 1000, lat: v.n - ((v.n - v.s) * y) / 1000 }), triggerRepaint() {},
  };
  const flush = async () => { for (let i = 0; i < 12; i++) await Promise.resolve(); };
  const said = [];
  return {
    map, reqs, store, said,
    async run(ms) { const end = now + ms; for (;;) { await flush(); q.sort((a, b) => a.at - b.at || a.id - b.id); if (!q.length || q[0].at > end) break; const x = q.shift(); now = x.at; x.f(); } now = end; await flush(); },
    look(x) { v = x; (on.moveend || []).forEach((f) => f({})); }, get view() { return v; }, set mode(m) { mode = m; }, now: () => now, setNow: (t) => { now = t; },
    async line() { const { createFreezeLine } = await import(`../js/freeze.js?visit=${++visit}`); const f = createFreezeLine(map, { onStatus: (s) => said.push(s) }); f.setOn(true); f.setTime(now / 1000, false); return f; },
  };
}
const HERE = { w: -82, s: 41, e: -77, n: 44 }; const FAR = { w: -105, s: 38, e: -100, n: 41 };

test('a failed load is tried again, even if you touch the map meanwhile', async () => {
  const w = world(); w.mode = 'busy'; const f = await w.line(); await w.run(5e3); assert.equal(w.said.at(-1), 'error');
  w.mode = 'ok'; w.look({ ...HERE, w: -81.9, e: -76.9 }); await w.run(60e3);
  assert.ok(f.grid, 'the line came back'); assert.equal(w.said.at(-1), 'ready');
});
test('panning away and back while loading keeps the right area', async () => {
  const w = world(); const f = await w.line(); await w.run(5e3); assert.ok(covers(f.grid, HERE));
  w.look(FAR); await w.run(1000); assert.equal(w.reqs.length, 2); w.look(HERE); await w.run(10e3);
  assert.ok(covers(f.grid, HERE)); assert.ok(w.reqs[1].aborted); assert.equal(w.said.at(-1), 'ready');
});
test('a small pan during the first load does not pay twice', async () => {
  const w = world(); const f = await w.line(); await w.run(1000); w.look({ ...HERE, w: -81.8, e: -76.8 }); await w.run(5e3);
  assert.equal(w.reqs.length, 1); assert.ok(f.grid);
});
test('far north and across the date line, small pans reuse the grid', async () => {
  for (const v of [{ w: -148.1, s: 64.7, e: -147.5, n: 64.9 }, { w: -200, s: -20, e: 20, n: 75 }, { w: -140, s: 10, e: -20, n: 82 }]) {
    const w = world(); w.look(v); await w.line(); await w.run(65e3);
    for (let k = 1; k < 5; k++) { w.look({ ...v, w: v.w + k * 0.01, e: v.e + k * 0.01 }); await w.run(65e3); }
    assert.equal(w.reqs.length, 1, JSON.stringify(v));
  }
});
test("when the day's free weather is used up, it asks only twice an hour", async () => {
  const w = world(); w.mode = 'full'; const f = await w.line(); await w.run(5e3); assert.equal(w.said.at(-1), 'limit');
  await w.run(125 * 60e3); assert.ok(w.reqs.length <= 5, String(w.reqs.length)); w.mode = 'ok'; await w.run(31 * 60e3); assert.ok(f.grid);
});
test('being offline costs nothing from the free allowance', async () => {
  const w = world(); w.mode = 'offline'; const f = await w.line(); await w.run(12 * 60e3); assert.ok(w.reqs.length > 5);
  w.mode = 'ok'; await w.run(60e3); assert.ok(f.grid);
});
test('the allowance holds even when storage is blocked', async () => {
  const w = world({ storage: false }); await w.line(); await w.run(5e3);
  for (let k = 0; k < 20; k++) { w.look({ w: -120 + k * 3, s: 41, e: -115 + k * 3, n: 44 }); await w.run(2500); }
  assert.ok(w.reqs.reduce((a, r) => a + r.n, 0) <= 420);
});
test('broken saved data or a clock set ahead never blocks the line', async () => {
  for (const bad of ['{}', '[null]', '[{}]', 'nope']) { const w = world(); w.store.set('fl:grids', bad); w.store.set('fl:spent', bad); const f = await w.line(); await w.run(5e3); assert.ok(f.grid, bad); }
  const now = 1e12; assert.equal(holdFor(180, now, [[now + 864e5, 420], [now + 864e5, 4000]]), 0);
});
test('zoomed out on the globe it asks for North America, or for where you turned it', async () => {
  const w = world({ zoom: 3 }); w.look({ w: -180, s: -40, e: -10, n: 85 }); const f = await w.line(); await w.run(5e3);
  assert.ok(covers(f.grid, { w: -138, s: 21, e: -56, n: 59 })); assert.ok(w.reqs[0].n <= 240);
  assert.ok(f.here); w.look({ w: -20, s: 20, e: 60, n: 75 }); await w.run(1000); assert.ok(!f.here); assert.equal(w.said.at(-1), 'loading'); // and it says so
  await w.run(70e3); assert.ok(f.here); assert.equal(w.said.at(-1), 'ready'); assert.ok(covers(f.grid, { w: 0, s: 40, e: 40, n: 60 }));
});
test('the rim of air can undo the map\'s matrix', () => {
  const m = [1.2, 0.1, 0, 0, -0.2, 1.7, 0.3, 0.2, 0.05, 0.4, -1.01, -1, 0, 0.3, 2.4, 3]; const i = invert(m);
  for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) { let x = 0; for (let k = 0; k < 4; k++) x += m[k * 4 + r] * i[c * 4 + k]; assert.ok(Math.abs(x - +(r === c)) < 1e-5); }
  assert.equal(invert(new Array(16).fill(0)), null);
});
