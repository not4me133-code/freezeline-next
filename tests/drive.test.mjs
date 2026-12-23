// Alerts and bridges. Run: node --test
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isIceAlert, sortAlerts, alertWhen } from '../js/alerts.js';
import { matchBridges, simplifyLine } from '../js/geo.js';

test('winter alerts are recognized, including lake effect snow', () => {
  for (const e of ['Lake Effect Snow Warning', 'Winter Weather Advisory', 'Ice Storm Warning', 'Snow Squall Warning', 'Freezing Rain Advisory', 'Blizzard Warning']) assert.ok(isIceAlert(e), e);
  for (const e of ['Lakeshore Flood Advisory', 'Heavy Freezing Spray Warning', 'Wind Advisory', 'Tornado Warning', '']) assert.ok(!isIceAlert(e), e);
});

test('a warning is shown before an advisory', () => {
  const s = sortAlerts([{ event: 'Winter Weather Advisory', starts: '2026-12-23T00:00:00Z' }, { event: 'Lake Effect Snow Warning', starts: '2026-12-25T00:00:00Z' }]);
  assert.equal(s[0].event, 'Lake Effect Snow Warning');
});

test('alerts say when they start, then when they end', () => {
  const a = { starts: '2026-12-24T19:00:00-05:00', ends: '2026-12-26T07:00:00-05:00' };
  assert.equal(alertWhen(a, Date.parse('2026-12-23T17:00:00-05:00'), 'America/New_York'), 'from Thu\u00a07\u00a0PM');
  assert.equal(alertWhen(a, Date.parse('2026-12-25T12:00:00-05:00'), 'America/New_York'), 'until Sat\u00a07\u00a0AM');
});

// A road running due east at 43 N. 0.001 deg of longitude is about 81 m there.
const road = [{ coords: [[43, -78], [43, -77.99]] }, { coords: [[43, -77.99], [43, -77.98]] }];
test('a bridge on the route counts, in the right stretch', () => {
  assert.deepEqual([...matchBridges(road, [[[43, -77.985], [43, -77.984]]])], [[1, 1]]);
});
test('an overpass crossing above the road does not count', () => {
  assert.equal(matchBridges(road, [[[42.9998, -77.985], [43.0002, -77.985]]]).size, 0);
  assert.equal(matchBridges(road, [[[42.99995, -77.985], [43.00005, -77.985]]]).size, 0); // short one, both ends close to the road
});
test('two pieces and the twin deck of one bridge count once', () => {
  assert.deepEqual([...matchBridges(road, [[[43, -77.985], [43, -77.984]], [[43, -77.984], [43, -77.983]], [[43.0001, -77.983], [43.0001, -77.985]]])], [[1, 1]]);
});
test('simplifying keeps the ends and the real bends', () => {
  assert.deepEqual(simplifyLine([[43, -78], [43, -77.995], [43, -77.99], [43.01, -77.99]]), [[43, -78], [43, -77.99], [43.01, -77.99]]);
});
