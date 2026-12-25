// Black-ice risk rules. Plain, explainable, and conservative.
// Sources: FHWA Anti-Icing Manual (FHWA-RD-95-202): pavement temperature lags air temperature;
// Vaisala "Transportation and Moisture": frost/black ice forms when the surface drops below the dew point;
// Alaska DOT/AUTC: -2 to +2 C is the frost and black-ice window.
// Two ways to a level, best first:
// 1. Learned: road.js gives each hour a road temperature (p.road) and a chance of ice (p.ice), both trained on state
//    highway sensors. The chance sets the level; the rules below say why in plain words.
// 2. Rules only, when the forecast is missing what road.js needs: surface = min(air at 2 m, ground at 0 cm).
// Freezing rain or drizzle is always High, whatever the chance says.

export const UNKNOWN = -1;
export const LOW = 0;
export const ELEVATED = 1;
export const HIGH = 2;
export const LEVEL_NAMES = ['Low', 'Elevated', 'High'];

const FREEZING_PRECIP = new Set([56, 57, 66, 67]); // freezing drizzle / freezing rain (WMO codes)
const SNOW = new Set([71, 73, 75, 77, 85, 86]);
export const LIKELY = 0.4; // chance of ice that counts as High; about half of those hours had ice in the final test
export const WATCH = 0.15; // and as Elevated
const WET = 0.1; // mm in an hour counts as moisture on the road

const sumBack = (arr, i, hours) => {
  let s = 0;
  for (let k = Math.max(0, i - hours + 1); k <= i; k++) s += arr[k] || 0;
  return s;
};

/** Best estimate of the road surface (°C) at hour i: learned if we have it, else the colder of air and ground. */
export function surfaceAt(p, i) {
  if (p.road?.[i] != null && (!p.ice || p.ice[i] != null)) return p.road[i]; // same source as the score
  return p.air[i] == null || p.soil[i] == null ? null : Math.min(p.air[i], p.soil[i]);
}

/**
 * Score one weather point at hour index i.
 * p: { air[], soil[], dew[], precip[], code[], road[]?, ice[]? } hourly arrays in Celsius / mm / WMO codes / 0..1.
 * Returns { level, reason, short, surface, chance }. chance is null when only the rules could be used.
 */
export function scoreHour(p, i) {
  const chance = p.ice?.[i] ?? null;
  if (chance == null) return { ...ruleHour(p, i), chance: null };
  const surface = p.road[i];
  const level = FREEZING_PRECIP.has(p.code[i]) || chance >= LIKELY ? HIGH : chance >= WATCH ? ELEVATED : LOW;
  return { level, ...why(p, i, surface, level), surface, chance };
}

// The reason behind a learned level: what the forecast shows at that spot, most telling first.
function why(p, i, surface, level) {
  const air = p.air[i];
  if (level === LOW) {
    if (surface > 0) return sumBack(p.precip, i, 3) >= WET ? { reason: 'Wet, but the road stays above freezing', short: 'Wet, above freezing' } : { reason: 'Above freezing', short: 'Above freezing' };
    return sumBack(p.precip, i, 3) >= WET ? { reason: 'Damp and just below freezing, ice not likely', short: 'Damp and cold' } : { reason: 'Below freezing but likely dry', short: 'Frozen but dry' };
  }
  if (FREEZING_PRECIP.has(p.code[i])) return { reason: 'Freezing rain or drizzle is falling', short: 'Freezing rain' };
  const froze = (() => { for (let k = Math.max(1, i - 6); k <= i; k++) if (p.road[k] != null && p.road[k - 1] > 0 && p.road[k] <= 0) return k; return -1; })();
  if (sumBack(p.precip, i, 3) >= WET) {
    let k = i; while (k > i - 2 && (p.precip[k] || 0) < WET) k--;
    const snow = SNOW.has(p.code[k]);
    if (surface > 0) return snow ? { reason: 'Snow is landing on a road just above freezing', short: 'Snow, near freezing' } : { reason: 'Wet roads near freezing', short: 'Wet, near freezing' };
    if (!snow && froze >= 0) return { reason: 'Flash freeze: a wet road dropped below freezing', short: 'Flash freeze' };
    return snow ? { reason: 'Fresh snow on frozen pavement', short: 'Snow on frozen road' } : { reason: 'Fresh rain on frozen pavement', short: 'Wet frozen road' };
  }
  const wet24 = sumBack(p.precip, i, 24) >= WET;
  if (surface <= 0 && wet24 && froze >= 0) return { reason: 'Refreeze: melt from earlier freezing again', short: 'Refreeze' };
  let snow72 = 0; for (let k = Math.max(0, i - 71); k <= i; k++) if (SNOW.has(p.code[k])) snow72 += p.precip[k] || 0;
  if (snow72 >= WET || (surface <= 0 && wet24)) return { reason: 'Snow or ice from earlier may still be on the road', short: 'Leftover snow or ice' };
  if (wet24) return { reason: 'Wet roads near freezing', short: 'Wet, near freezing' };
  if (surface <= 0.5 && air != null && p.dew[i] != null && p.dew[i] >= surface - 2) return { reason: 'Frost likely: damp air over frozen pavement', short: 'Frost likely' };
  return { reason: 'Cold enough for patches of ice', short: 'Icy patches' };
}

/** The rules alone, for forecasts without what the networks need. */
export function ruleHour(p, i) {
  const air = p.air[i];
  const soil = p.soil[i];
  if (air == null || soil == null) return { level: UNKNOWN, reason: 'No forecast for this hour', short: 'No data', surface: null };
  const surface = Math.min(air, soil);
  const code = p.code[i];
  const wet3 = sumBack(p.precip, i, 3) >= WET;
  const wet12 = sumBack(p.precip, i, 12) >= WET;

  if (FREEZING_PRECIP.has(code)) return { level: HIGH, reason: 'Freezing rain or drizzle is falling', short: 'Freezing rain', surface };

  // Flash freeze: air was above 0 C with moisture in the last 6 h, and is now at or below 0 C.
  if (air <= 0) {
    for (let k = Math.max(0, i - 6); k < i; k++) {
      if (p.air[k] > 0 && (p.precip[k] || 0) >= WET) return { level: HIGH, reason: 'Flash freeze: wet roads, then the air dropped below freezing', short: 'Flash freeze', surface };
    }
  }
  if (surface <= 0 && wet3) {
    // Name what actually fell (the last wet hour in the window), not the weather at this hour:
    // snow that stopped an hour ago is still snow on the road.
    let k = i; while (k > i - 2 && (p.precip[k] || 0) < WET) k--;
    const snow = SNOW.has(p.code[k]);
    return { level: HIGH, reason: snow ? 'Fresh snow on frozen pavement' : 'Fresh rain on frozen pavement', short: snow ? 'Snow on frozen road' : 'Wet frozen road', surface };
  }
  if (surface >= -2 && surface <= 2 && wet12) return { level: ELEVATED, reason: 'Wet roads near freezing', short: 'Wet, near freezing', surface };
  // Leftovers: snow or rain from the last 24 h doesn't vanish when it stops. On a frozen road it stays as
  // packed snow or ice, and melt water refreezes when the air drops back below 0 C.
  if (surface <= 0 && sumBack(p.precip, i, 24) >= WET) {
    let refreeze = false;
    if (air <= 0) for (let k = Math.max(0, i - 6); k < i; k++) if (p.air[k] > 0) { refreeze = true; break; }
    return refreeze
      ? { level: ELEVATED, reason: 'Refreeze: melt from earlier freezing again', short: 'Refreeze', surface }
      : { level: ELEVATED, reason: 'Snow or ice from earlier may still be on the road', short: 'Leftover snow or ice', surface };
  }
  if (surface <= 0 && p.dew[i] != null && p.dew[i] >= surface - 1) return { level: ELEVATED, reason: 'Frost likely: damp air over frozen pavement', short: 'Frost likely', surface };
  if (surface <= 0) return { level: LOW, reason: 'Below freezing but dry', short: 'Frozen but dry', surface };
  return { level: LOW, reason: 'Above freezing', short: 'Above freezing', surface };
}

/** Score every segment for one hour. Returns array aligned with segments. */
export function scoreSegments(segments, points, i) {
  return segments.map((s) => scoreHour(points[s.point], i));
}

/** Miles at each level for a scored route. */
export function milesByLevel(segments, scores) {
  const m = [0, 0, 0];
  segments.forEach((s, k) => { if (scores[k].level >= 0) m[scores[k].level] += s.miles; });
  return m;
}

/** First hour index (>= from) at which any segment reaches HIGH, or -1. */
export function firstHigh(segments, points, from, to) {
  for (let i = from; i <= to; i++) {
    if (segments.some((s) => scoreHour(points[s.point], i).level === HIGH)) return i;
  }
  return -1;
}

export const cToF = (c) => (c == null ? null : c * 9 / 5 + 32);

// Two ways to go at one hour, each as its worst level, miles at every level and miles without a forecast.
// Is the other one really less icy? A lower worst level, or at least a mile less of it. If its forecast has more holes, we can't say so.
export function lessIcy(mine, other) {
  if (mine.level <= 0 || other.level < 0 || other.unknownMi > mine.unknownMi) return false;
  return other.level < mine.level || (other.level === mine.level && mine.m[mine.level] - other.m[mine.level] >= 1);
}
