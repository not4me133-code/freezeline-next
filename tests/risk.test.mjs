// Run: node --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { scoreHour, HIGH, ELEVATED, LOW, UNKNOWN, milesByLevel } from '../js/risk.js';

const point = (o) => ({ air: [], soil: [], dew: [], precip: [], code: [], ...o });

test('freezing drizzle is always high risk', () => {
  const p = point({ air: [1], soil: [2], dew: [0], precip: [0.3], code: [57] });
  assert.equal(scoreHour(p, 0).level, HIGH);
});

test('flash freeze: rain above 0C, then air drops below 0C', () => {
  const p = point({ air: [3, 2, -2], soil: [3, 3, 1], dew: [2, 1, -3], precip: [1, 0.5, 0], code: [61, 61, 3] });
  const r = scoreHour(p, 2);
  assert.equal(r.level, HIGH);
  assert.equal(r.short, 'Flash freeze');
});

test('dry and cold is low risk, never called safe', () => {
  const p = point({ air: [-10], soil: [-6], dew: [-20], precip: [0], code: [0] });
  const r = scoreHour(p, 0);
  assert.equal(r.level, LOW);
  assert.doesNotMatch(r.reason, /safe/i);
});

test('wet roads near freezing are elevated', () => {
  const p = point({ air: [1.5], soil: [1.5], dew: [1], precip: [0.4], code: [61] });
  assert.equal(scoreHour(p, 0).level, ELEVATED);
});

test('Buffalo Dec 23 2022 replay turns high at the real flash freeze', () => {
  const d = JSON.parse(readFileSync(new URL('../data/buffalo-2022.json', import.meta.url)));
  const s = d.meta.startIndex; // Dec 23, midnight
  const highShare = (h) => d.commute.segments.filter((g) => scoreHour(d.points[g.point], h).level === HIGH).length / d.commute.segments.length;
  assert.equal(highShare(s + 6), 0, 'no high risk at 6 AM');
  assert.equal(highShare(s + 10), 1, 'whole route high at 10 AM');
});

// n hours of the same weather; tweak single hours after.
const hours = (n, o) => ({ air: Array(n).fill(o.air), soil: Array(n).fill(o.soil), dew: Array(n).fill(o.dew), precip: Array(n).fill(0), code: Array(n).fill(o.code ?? 0) });

test('snow that stopped hours ago is still on a frozen road', () => {
  const p = hours(30, { air: -7, soil: -2, dew: -9, code: 3 }); // 20F, clear, dry air
  for (let k = 0; k < 6; k++) { p.precip[k] = 2; p.code[k] = 75; } // 6 h of heavy snow, then it stops
  for (const h of [8, 12, 20, 28]) { // 3, 7, 15 and 23 h after the last snow
    const r = scoreHour(p, h);
    assert.equal(r.level, ELEVATED, `${h - 5} h after the snow`);
    assert.equal(r.short, 'Leftover snow or ice');
  }
});

test('melt then refreeze is flagged', () => {
  const p = hours(24, { air: 3, soil: 2, dew: -1 }); // 37F afternoon
  p.precip[2] = 1; // it rained or snowed this morning
  for (let k = 14; k < 24; k++) { p.air[k] = -4; p.soil[k] = -1; p.dew[k] = -8; } // evening drops to 25F
  const r = scoreHour(p, 16);
  assert.equal(r.level, ELEVATED);
  assert.equal(r.short, 'Refreeze');
});

test('more than a day after the last snow, dry cold goes back to low', () => {
  const p = hours(40, { air: -7, soil: -2, dew: -15 });
  p.precip[0] = 2; p.code[0] = 75;
  assert.equal(scoreHour(p, 30).level, LOW);
});

test('names what fell, not the sky at this hour: snow that just stopped is still snow', () => {
  const p = hours(6, { air: -4, soil: -2, dew: -6, precip: 0, code: 3 });
  p.precip[3] = 1.2; p.code[3] = 73; // snow two hours ago, cloudy now
  const r = scoreHour(p, 5);
  assert.equal(r.level, HIGH);
  assert.equal(r.short, 'Snow on frozen road');
});

test('missing air or soil data returns UNKNOWN, never LOW', () => {
  const r1 = scoreHour(point({ air: [null], soil: [-2], dew: [-4], precip: [0], code: [0] }), 0);
  const r2 = scoreHour(point({ air: [-2], soil: [null], dew: [-4], precip: [0], code: [0] }), 0);
  assert.equal(r1.level, UNKNOWN);
  assert.equal(r2.level, UNKNOWN);
  assert.deepEqual(milesByLevel([{ miles: 3 }, { miles: 2 }], [r1, { level: HIGH }]), [0, 0, 2]);
});
