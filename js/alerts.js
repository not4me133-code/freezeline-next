// Which National Weather Service alerts matter for icy roads, and how to say when they apply (no DOM use).
const ICE_ALERT = /\b(ice storm|ice|freezing rain|freezing drizzle|freezing fog|winter storm|winter weather|blizzard|snow|sleet|freeze|frost|wind chill|extreme cold|cold weather)\b/i;
const NOT_ROADS = /\b(spray|avalanche|marine|gale)\b/i;
export const isIceAlert = (event) => ICE_ALERT.test(event || '') && !NOT_ROADS.test(event || '');

// Most serious first (warning, then watch, then advisory), then the one that starts soonest.
const RANK = [/warning/i, /watch/i, /advisory/i];
const rank = (a) => { const k = RANK.findIndex((r) => r.test(a.event)); return k < 0 ? RANK.length : k; };
export const sortAlerts = (list) => [...list].sort((x, y) => rank(x) - rank(y) || Date.parse(x.starts || 0) - Date.parse(y.starts || 0));

// "from Thu 7 PM" before it starts, "until Sat 7 AM" once it has.
export function alertWhen(a, now = Date.now(), timeZone = undefined) {
  const at = (iso) => {
    const f = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, weekday: 'short', hour: 'numeric' }).formatToParts(new Date(iso)).map((p) => [p.type, p.value]));
    return `${f.weekday}\u00a0${f.hour}\u00a0${f.dayPeriod}`; // keeps "Thu 7 PM" on one line
  };
  if (a.starts && Date.parse(a.starts) > now) return `from ${at(a.starts)}`;
  return a.ends ? `until ${at(a.ends)}` : '';
}
