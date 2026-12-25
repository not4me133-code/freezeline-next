import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
const store = new Map();
globalThis.localStorage = new Proxy({
  getItem: (k) => store.get(k) ?? null, setItem: (k, v) => { store.set(k, String(v)); }, removeItem: (k) => { store.delete(k); },
  key: (i) => [...store.keys()][i] ?? null, get length() { return store.size; },
}, { ownKeys: () => [...store.keys()], getOwnPropertyDescriptor: () => ({ enumerable: true, configurable: true }) });
const { routes, roadName, roadNumbers, otherWays, pointsForOthers } = await import('../js/live.js');
const { sharedWith, ownStretch, wayNames, haversineMi, gridKey, milesOff } = await import('../js/geo.js');
const { googleMaps, stopOn, stopHome } = await import('../js/handoff.js');
const REAL = JSON.parse(readFileSync(new URL('./fixtures/buffalo-rochester.json', import.meta.url))); // a real answer, saved Dec 24, 2026
const [BUF, ROC] = [{ lat: 42.8864, lon: -78.8784 }, { lat: 43.1566, lon: -77.6109 }];
const real = async () => { store.clear(); globalThis.fetch = async () => ({ ok: true, status: 200, json: async () => REAL }); return routes(BUF, ROC); };

test('road names read like the signs', () => {
  assert.equal(roadName(['I 90 East', 'New York State Thruway']), 'New York State Thruway (I-90)');
  assert.equal(roadName(['US 20']), 'US 20');
  assert.equal(roadName(['401', 'Macdonald-Cartier Freeway']), 'Macdonald-Cartier Freeway (Hwy 401)');
  assert.equal(roadName(['Main Street']), 'Main Street');
  assert.equal(roadName(undefined), '');
});
test('a stretch missing its number gets it from the rest of the road, unless the road has two', () => {
  const one = roadNumbers([['401', 'Macdonald-Cartier Freeway'], ['Macdonald-Cartier Freeway']]);
  assert.equal(roadName(['Macdonald-Cartier Freeway'], one), 'Macdonald-Cartier Freeway (Hwy 401)');
  const two = roadNumbers([['I 90 East', 'New York State Thruway'], ['I 87 North', 'New York State Thruway']]);
  assert.equal(roadName(['New York State Thruway'], two), 'New York State Thruway');
});
test('a real answer gives the fastest way first and others that are really different', async () => {
  const r = await real();
  assert.equal(r.length, 3);
  assert.ok(r[0].minutes <= r[1].minutes && r[1].minutes <= r[2].minutes);
  const [a, b] = [r[0].segments, r[1].segments];
  assert.deepEqual(wayNames(a, b, sharedWith(a, b), sharedWith(b, a)), ['I-90', 'US 20']);
  assert.ok(r[0].fast > 0.8 && r[1].fast < 0.5); // the Thruway is a big highway, US 20 isn't
  for (const x of r) assert.ok(Math.abs(x.segments.reduce((m, s) => m + s.miles, 0) - x.miles) < x.miles * 0.02);
});
test('the same road is recognised, and a parallel road is not', () => {
  const line = (lat, n = 6) => ({ coords: Array.from({ length: n }, (_, i) => [lat, -78 + i / 100]), miles: 3, mid: [lat, -77.97], road: 'X' });
  assert.deepEqual(sharedWith([line(43)], [line(43.0001)]), [0]); // 11 m apart: two sides of one road
  assert.deepEqual(sharedWith([line(43)], [line(43.002)]), [-1]); // 220 m apart
  assert.deepEqual(ownStretch([1, 2, 3, 4].map((miles) => ({ miles })), [0, -1, -1, 0]), { from: 1, to: 2, miles: 5 });
  assert.equal(ownStretch([{ miles: 1 }], [0]), null);
});
test('no second way for a short trip, a copy of the same road, or a big detour', async () => {
  const [a, b] = await real();
  assert.equal(otherWays([a, b]).length, 1);
  assert.equal(otherWays([{ ...a, miles: 5 }, b]).length, 0);
  assert.equal(otherWays([a, { ...a, minutes: a.minutes + 1 }]).length, 0);
  assert.equal(otherWays([a, { ...b, minutes: a.minutes * 1.5 + 11 }]).length, 0);
});
test('a road both ways use has one forecast, and asks for no extra weather', async () => {
  const [a, b] = await real();
  const pts = a.segments.filter((_, i) => i % 4 === 0).map((s) => gridKey(s.mid).split(',').map(Number));
  const nearest = (p, all) => all.reduce((m, q, i) => (haversineMi(p, q) < haversineMi(p, all[m]) ? i : m), 0);
  a.segments.forEach((s) => { s.point = nearest(s.mid, pts); });
  const all = pointsForOthers(a.segments, [b], pts);
  assert.deepEqual(all.slice(0, pts.length), pts);
  assert.ok(all.length - pts.length <= 12);
  const shared = sharedWith(b.segments, a.segments); let same = 0;
  b.segments.forEach((s, i) => { assert.ok(all[s.point]); if (shared[i] >= 0) { same++; assert.equal(s.point, a.segments[shared[i]].point); } });
  assert.ok(same > 5);
});
test('when the first route service is down, the backup answers', async () => {
  store.clear(); const asked = []; const line = [[-78.8, 42.9], [-78.7, 42.95], [-78.6, 43]];
  globalThis.fetch = async (u) => {
    asked.push(new URL(u).host);
    if (/valhalla/.test(u)) return { ok: false, status: 502, json: async () => ({}) };
    return { ok: true, status: 200, json: async () => ({ routes: [{ distance: 20000, duration: 1200, geometry: { coordinates: line }, legs: [{ steps: [{ name: 'Main Street', geometry: { coordinates: line } }] }] }] }) };
  };
  const r = await routes({ lat: 42.9, lon: -78.8 }, { lat: 43, lon: -78.6 });
  assert.equal(r.length, 1); assert.equal(r[0].segments[0].road, 'Main Street');
  assert.ok(asked[0].startsWith('valhalla') && asked.at(-1) === 'router.project-osrm.org');
  await routes({ lat: 42.9, lon: -78.8 }, { lat: 43, lon: -78.6 });
  assert.equal(asked.filter((h) => h === 'router.project-osrm.org').length, 1); // the second time it's remembered
});
test('Google Maps opens the road you picked', async () => {
  const [a, b] = await real();
  b.own = ownStretch(b.segments, sharedWith(b.segments, a.segments));
  const stop = stopOn(b); const q = new URL(googleMaps(BUF, ROC, stop)).searchParams;
  assert.equal(q.get('api'), '1'); assert.equal(q.get('origin'), '42.88640,-78.87840'); assert.equal(q.get('destination'), '43.15660,-77.61090');
  assert.equal(q.get('waypoints'), stop.map((x) => x.toFixed(5)).join(','));
  const gap = Math.min(...a.segments.flatMap((s) => s.coords).map((p) => haversineMi(p, stop)));
  assert.ok(gap > 1, `the stop is only on the picked road, ${gap} mi from the other`);
  assert.equal(stopOn(a), null); // only one way: no stop needed
  assert.equal(new URL(googleMaps({ ...BUF, near: true }, ROC)).searchParams.has('origin'), false); // starts where the phone is
});
test('on the way home the stop is on the side of the highway that runs home', async () => {
  const [a, b] = await real();
  a.own = ownStretch(a.segments, sharedWith(a.segments, b.segments)); b.own = ownStretch(b.segments, sharedWith(b.segments, a.segments));
  const M = 1 / 69; // the other side of the road: about 60 m to the north, driven the other way
  const home = [b, a].map((r) => ({ segments: [...r.segments].reverse().map((s) => { const coords = [...s.coords].reverse().map(([y, x]) => [y + 0.037 * M, x]); return { ...s, coords, mid: coords[coords.length >> 1] }; }) }));
  for (const [mine, other, way] of [[a, b, home[1]], [b, a, home[0]]]) {
    const p = stopHome(home, mine, other);
    assert.ok(milesOff(p, way.segments) < 0.001, 'on the road home');
    assert.ok(milesOff(p, mine.segments) < 0.1 && milesOff(p, other.segments) > 1, 'along the road you picked, clear of the other');
  }
  assert.equal(stopHome([home[0]], a, b), null); // the way home doesn't offer your road: let Google choose
});
test('the way you picked is found again from one point on it', async () => {
  const [a, b] = await real(); b.own = ownStretch(b.segments, sharedWith(b.segments, a.segments));
  const p = stopOn(b).map((x) => +x.toFixed(3)); // as rounded as a shared link
  assert.ok(milesOff(p, b.segments) < 0.1); assert.ok(milesOff(p, a.segments) > 1);
});

test('the other way counts only when it really has less ice', async () => {
  const { lessIcy } = await import('../js/risk.js');
  const way = (low, watch, likely, unknownMi = 0) => ({ m: [low, watch, likely], unknownMi, level: likely ? 2 : watch ? 1 : unknownMi ? -1 : 0 });
  const icy = way(50, 5, 17);
  assert.equal(lessIcy(way(70, 0, 0), way(75, 0, 0)), false, 'low risk already: nothing to suggest');
  assert.equal(lessIcy(icy, way(40, 0, 32)), false, 'more ice');
  assert.equal(lessIcy(icy, way(50, 0, 17)), false, 'the same ice');
  assert.equal(lessIcy(icy, way(50, 0, 16.5)), false, 'half a mile is no reason');
  assert.equal(lessIcy(icy, way(60, 0, 11)), true, 'fewer icy miles');
  assert.equal(lessIcy(icy, way(30, 40, 0)), true, 'nothing worse than slick spots');
  assert.equal(lessIcy(way(60, 12, 0), way(60, 0, 1)), false, 'slick spots here, likely ice there');
  assert.equal(lessIcy(icy, way(60, 0, 0, 10)), false, 'part of it has no forecast');
  assert.equal(lessIcy(way(0, 0, 0, 70), way(75, 0, 0)), false, 'no forecast for your road');
});
