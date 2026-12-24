import test from 'node:test';
import assert from 'node:assert/strict';
import { sunHeight } from '../js/sun.js';
const at = (iso) => Date.parse(iso) / 1000;
test('the sun is on the horizon at the published sunrise and sunset', () => {
  // Buffalo, Dec 21, 2026: sunrise 7:43 AM, sunset 4:44 PM Eastern (within a degree, before refraction)
  assert.ok(Math.abs(sunHeight(at('2026-12-21T12:43:00Z'), 42.89, -78.88) + 0.83) < 1);
  assert.ok(Math.abs(sunHeight(at('2026-12-21T21:44:00Z'), 42.89, -78.88) + 0.83) < 1);
});
test('winter noon is low, midnight is far below', () => {
  const noon = sunHeight(at('2026-12-21T17:13:00Z'), 42.89, -78.88);
  assert.ok(noon > 22.5 && noon < 25, String(noon));
  assert.ok(sunHeight(at('2026-12-22T05:13:00Z'), 42.89, -78.88) < -60);
});
