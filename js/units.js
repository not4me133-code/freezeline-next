// Fahrenheit and miles, or Celsius and kilometers. Everything inside the app is kept in °C and miles;
// every number a person reads goes through here, so one switch changes them all.
const KM = 1.609344;
const US_ZONES = /^(America\/(New_York|Detroit|Chicago|Denver|Boise|Phoenix|Los_Angeles|Anchorage|Juneau|Sitka|Metlakatla|Yakutat|Nome|Adak|Menominee|Puerto_Rico|St_Thomas|Virgin|Indianapolis|Fort_Wayne|Louisville|Shiprock|Indiana\/.+|Kentucky\/.+|North_Dakota\/.+)|Pacific\/(Honolulu|Guam|Pago_Pago|Saipan)|US\/.+)$/;

/** What to start with: °F and miles on a phone set to a US time zone, °C and km anywhere else. No location needed. */
export function homeUnits(zone, lang = '') {
  if (zone && !/^(UTC|GMT|Etc\/)/.test(zone)) return US_ZONES.test(zone) ? 'us' : 'metric';
  return /-US$/i.test(lang) || !lang ? 'us' : 'metric';
}

let now = 'us';
export const units = () => now;
export function setUnits(u) { now = u === 'metric' ? 'metric' : 'us'; }
export function loadUnits() {
  let saved = null; try { saved = localStorage.getItem('fl:units'); } catch {}
  let zone = ''; try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch {}
  setUnits(saved || homeUnits(zone, globalThis.navigator?.language));
}

const whole = (x) => `${Math.round(x) || 0}`; // never "-0"
const metric = () => now === 'metric';
/** A road or air temperature kept in °C: "29°F" or "-2°C". */
export const temp = (c) => (c == null ? '–' : metric() ? `${whole(c)}°C` : `${whole(c * 1.8 + 32)}°F`);
/** A sensor's reading, which arrives in °F. */
export const tempF = (f) => temp((f - 32) / 1.8);
export const degrees = (f) => tempF(f).slice(0, -1);
export const freezing = () => temp(0);
/** A distance kept in miles, in the reader's unit: a bare number, or with its unit. */
export const toUnit = (miles) => (metric() ? miles * KM : miles);
export const dist = (miles) => { const x = toUnit(miles); return x >= 9.95 ? x.toFixed(0) : x.toFixed(1); };
export const distUnit = () => (metric() ? 'km' : 'mi');
export const distWord = (miles) => (metric() ? 'km' : dist(miles) === '1.0' ? 'mile' : 'miles');
export const distName = () => (metric() ? 'kilometer' : 'mile');
/** Minutes behind the wheel: "44 min", "2 hr", "1 hr 20 min". */
export function drive(minutes) {
  const m = Math.max(1, Math.round(minutes)); const h = Math.floor(m / 60);
  return h ? `${h} hr${m % 60 ? ` ${m % 60} min` : ''}` : `${m} min`;
}
