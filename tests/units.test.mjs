import test from 'node:test';
import assert from 'node:assert/strict';
import { homeUnits, setUnits, temp, tempF, degrees, freezing, dist, distUnit, distWord, drive } from '../js/units.js';

test('it starts in the units people there use', () => {
  for (const z of ['America/New_York', 'America/Chicago', 'America/Los_Angeles', 'America/Indiana/Knox', 'Pacific/Honolulu', 'US/Eastern']) assert.equal(homeUnits(z), 'us', z);
  for (const z of ['America/Toronto', 'America/Vancouver', 'America/Halifax', 'Europe/Berlin', 'Asia/Tokyo']) assert.equal(homeUnits(z), 'metric', z);
  assert.equal(homeUnits('UTC', 'en-US'), 'us'); assert.equal(homeUnits('UTC', 'en-CA'), 'metric'); assert.equal(homeUnits('', ''), 'us');
});
test('temperatures and distances in both units', () => {
  setUnits('us');
  assert.equal(temp(0), '32°F'); assert.equal(temp(-1.7), '29°F'); assert.equal(tempF(29.4), '29°F'); assert.equal(degrees(29.4), '29°'); assert.equal(temp(null), '–');
  assert.equal(dist(9.96), '10'); assert.equal(dist(4.04), '4.0'); assert.equal(distUnit(), 'mi'); assert.equal(distWord(1), 'mile'); assert.equal(distWord(2), 'miles');
  setUnits('metric');
  assert.equal(freezing(), '0°C'); assert.equal(temp(-0.2), '0°C'); assert.equal(temp(-1.7), '-2°C'); assert.equal(tempF(32), '0°C'); assert.equal(degrees(14), '-10°');
  assert.equal(dist(100), '161'); assert.equal(dist(1), '1.6'); assert.equal(distUnit(), 'km'); assert.equal(distWord(1), 'km');
  setUnits('nonsense'); assert.equal(distUnit(), 'mi');
});
test('drive times', () => {
  assert.equal(drive(0.2), '1 min'); assert.equal(drive(44), '44 min'); assert.equal(drive(120), '2 hr'); assert.equal(drive(80.2), '1 hr 20 min'); assert.equal(drive(59.7), '1 hr');
});
