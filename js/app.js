import { scoreHour, surfaceAt, LIKELY, HIGH, ELEVATED, UNKNOWN, lessIcy } from './risk.js';
import { suggest, searchAddress, locate, routes, forecast, reverse, detectBridges, fetchNwsAlerts } from './live.js';
import { isBridgeName, sharedWith, ownStretch, wayNames, milesOff } from './geo.js';
import { units, setUnits, loadUnits, temp, tempF, degrees, freezing, toUnit, dist, distUnit, distWord, drive } from './units.js';
import { googleMaps, stopOn, stopHome } from './handoff.js';
import { alertWhen } from './alerts.js';
import { createMap, mixHex as mix } from './map.js';
import { createRide } from './ride.js';
import { sunHeight } from './sun.js';
import { roadSensors, plausible } from './sensors.js';

const $ = (s) => document.querySelector(s);
const PALETTE = { light: ['#1e8e3e', '#e8710a', '#d93025'], dark: ['#34a853', '#f29436', '#f2564a'] };
const UNKNOWN_COLOR = { light: '#8b9097', dark: '#7c828a' };
const theme = () => document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
let COLORS = PALETTE[theme()];
const lvlColor = (l) => (l < 0 ? UNKNOWN_COLOR[theme()] : COLORS[l]);
const lvlCls = (l) => (l < 0 ? 't-na' : `t${l}`);
const WORDS = ['Low ice risk', 'Watch for ice', 'Ice likely'];
const LEVEL_WORDS = ['Low', 'Watch for ice', 'Ice likely'];
const lvlWord = (l) => (l < 0 ? 'No forecast data' : WORDS[l]);
const lvlShort = (l) => (l < 0 ? 'No data' : LEVEL_WORDS[l]);
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;
// Motion: things arrive with a quick, confident ease-out. With reduced motion they only fade.
const EASE = 'cubic-bezier(.16, 1, .3, 1)';
function enter(el, { y = 6, scale = 1, dur = 280, delay = 0, from = 0 } = {}) {
  if (!el?.animate) return;
  el.getAnimations().forEach((x) => x.cancel());
  const start = reduceMotion ? { opacity: from } : { opacity: from, transform: `translateY(${y}px) scale(${scale})` };
  el.animate([start, { opacity: 1, transform: 'none' }], { duration: reduceMotion ? 180 : dur, delay, easing: EASE, fill: 'backwards' });
}
const desktop = matchMedia('(min-width: 900px)');
loadUnits();

const state = {
  view: 'commute', // 'commute' | 'plow'
  live: null,
  hour: 0,
  leg: 0, // 0 = there, 1 = the drive back
  out: 0, // hour you leave
  backHr: null, // hour you drive back, once added
  road: null,
};

/* ---------- formatting (hours are local ISO strings like 2022-12-23T09:00) ---------- */
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const hourOf = (iso) => +iso.slice(11, 13);
const clock = (iso) => { const h = hourOf(iso); return `${h % 12 || 12} ${h < 12 ? 'AM' : 'PM'}`; };
const tick = (iso) => { const h = hourOf(iso); return h === 12 ? 'Noon' : clock(iso); };
function day(iso) {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return `${DAYS[new Date(Date.UTC(y, m - 1, d)).getUTCDay()]} ${MONTHS[m - 1]} ${d}`;
}
const lower1 = (t) => t.charAt(0).toLowerCase() + t.slice(1);
const upper1 = (t) => t.charAt(0).toUpperCase() + t.slice(1);
const icon = (id) => `<svg class="ico"><use href="#${id}"/></svg>`;

/* ---------- data helpers ---------- */
const ds = () => state.live;
// Plain words for each risk reason (keyed by risk.js "short"), for the road rows and map popups.
const PLAIN = {
  'Freezing rain': 'Freezing rain',
  'Flash freeze': 'Wet road freezing fast',
  'Snow on frozen road': 'Snow on a frozen road',
  'Wet frozen road': 'Rain on a frozen road',
  'Wet, near freezing': 'Wet and near freezing',
  'Snow, near freezing': 'Snow, road near freezing',
  'Wet, above freezing': 'Wet but above freezing',
  'Icy patches': 'Cold enough for icy patches',
  Refreeze: 'Melted snow refreezing',
  'Leftover snow or ice': 'Snow or ice from earlier',
  'Frost likely': 'Frost on the road',
  'Frozen but dry': 'Cold but dry',
  'Damp and cold': 'Cold and damp',
  'Above freezing': 'Above freezing',
  'No data': 'No forecast',
};
const say = (r) => PLAIN[r.short] || r.short;
// The learned chance of ice, to the nearest 5%. In the final test, hours given about 35% had ice 34% of the time.
// Freezing rain is always red, whatever the network says, so it gets words instead of a number.
const pct = (r) => (r.chance == null || (r.level === HIGH && r.chance < LIKELY) ? null : r.chance < 0.05 ? 'Under 5%' : `${r.level === 0 ? 5 * Math.floor(r.chance * 20) : Math.min(r.level === 1 ? 35 : 95, Math.round(r.chance * 20) * 5)}%`);
// What this stretch's own forecast says around the time you reach it.
const SNOWY = new Set([71, 73, 75, 77, 85, 86]); const ICY = new Set([56, 57, 66, 67]);
const kindOf = (code) => (ICY.has(code) ? 'Freezing rain' : SNOWY.has(code) ? 'Snow' : 'Rain');
function roadFacts(d, seg, i, lvl) {
  const P = d.points[seg.point]; const last = d.hours.length - 1;
  const at = Math.min(i + (seg.off || 0), last);
  const lv = (h) => scoreHour(P, h).level;
  const surf = (h) => surfaceAt(P, h);
  let wet = -1; let back = 24; // last hour with rain or snow, up to a day back; snow can still be lying there after three
  for (let h = at; h >= Math.max(0, at - 71); h--) if ((P.precip[h] || 0) >= 0.1 && (h >= at - 24 || (lvl && SNOWY.has(P.code[h])))) { wet = h; if (h < at - 24) back = 71; break; }
  let wetStart = wet;
  while (wetStart > 0 && wetStart > at - back && (P.precip[wetStart - 1] || 0) >= 0.1) wetStart--;
  const runs = []; // what fell, oldest first: rain, then freezing rain, then snow are separate
  for (let h = wetStart; wet >= 0 && h <= wet; h++) {
    const k = kindOf(P.code[h]); const r = runs.at(-1);
    if (r && r.kind === k) r.end = h; else runs.push({ start: h, end: h, kind: k, onFrozen: surf(h) <= 0 });
  }
  let froze = -1; // when the road dropped below freezing, if it did in the last day
  for (let h = at; h > Math.max(0, at - 24); h--) if (surf(h) <= 0 && surf(h - 1) > 0) { froze = h; break; }
  let clears = -1;
  if (lvl) for (let h = at + 1; h <= last; h++) { const x = lv(h); if (x >= 0 && x < lvl) { clears = h; break; } }
  return { at, wet, kind: wet < 0 ? null : kindOf(P.code[wet]), runs: runs.slice(-2), froze, clears, after: clears >= 0 ? lv(clears) : null, surface: surf(at), short: scoreHour(P, at).short, chance: pct(scoreHour(P, at)) };
}
const hr = (d, h) => clock(d.hours[h]);
// A time on any day but today says which day: "Thu 9 PM". So does today, once you're looking at tomorrow:
// next to "Leave Fri 6 AM", a bare "7 PM" would read as Friday.
const when = (d, h) => {
  const date = (x) => d.hours[x]?.slice(0, 10); const today = date(d.windowStart);
  return date(h) === today && (date(state.hour) || today) === today ? hr(d, h) : `${day(d.hours[h]).slice(0, 3)} ${hr(d, h)}`;
};
// The tapped road's own timeline: what happened, in order, with your pass at its real time.
function detailHTML(d, seg, i, lvl) {
  if (lvl < 0) return '<p class="rd-line">No forecast data for this hour. Check your 511 road report.</p>';
  const f = roadFacts(d, seg, i, lvl);
  if (!lvl) return `<p class="rd-line">You pass at ${when(d, f.at)} · road <b>${temp(f.surface)}</b>, ${f.surface > 0 ? 'above freezing' : f.short === 'Damp and cold' ? 'cold and damp' : 'cold but dry'}${f.chance ? `. Chance of ice: <b>${lower1(f.chance)}</b>` : ''}</p>`;
  const dayOf = (h) => d.hours[h].slice(0, 10);
  const tag = (h, label) => (dayOf(h) === dayOf(f.at) ? label : `${day(d.hours[h]).split(' ')[0]} ${label}`); // "Fri 11 PM"
  const ev = []; // [hour, order when tied, class, text]
  if (f.froze >= 0 && f.froze <= f.at) ev.push([f.froze, 0, '', 'Road drops below freezing']);
  for (const r of f.runs) {
    const what = r.kind === 'Freezing rain' ? 'Freezing rain coats the road' : r.onFrozen ? `${r.kind} on the frozen road` : `${r.kind} wets the road`;
    const text = r.end === f.at ? `${r.kind} starts` : r.end - r.start < 2 ? what : `${what} until ${tag(r.end, hr(d, r.end))}`; // short spells: just when
    ev.push([r.start, 1, '', text]);
  }
  const falling = f.wet === f.at ? `, ${{ Snow: 'snowing', Rain: 'raining', 'Freezing rain': 'freezing rain' }[f.kind]}` : '';
  ev.push([f.at, 2, `you t${lvl}`, `You pass, road ${temp(f.surface)}${falling || (f.chance ? '' : lvl === HIGH ? ', icy' : ', slick spots')}`]);
  if (f.clears >= 0) ev.push([f.clears, 3, 'end', f.after === 0 ? 'Drops to low risk' : 'Ice eases, still watch for ice']);
  else ev.push([Infinity, 3, 'end', lvl === HIGH ? 'Still icy when the forecast ends' : 'Still slick when the forecast ends']);
  ev.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const labels = ev.map(([h]) => (h === Infinity ? 'Later' : tag(h, hr(d, h))));
  const wide = labels.some((l) => /^[A-Z][a-z]{2} /.test(l)); // a weekday needs a wider time column
  return `<ol class="rd-plan${wide ? ' wide' : ''}">${ev.map(([, , cls, text], k) => `<li class="${cls}"><span class="rd-time">${labels[k]}</span><span class="rd-dot"></span><span>${text}</span></li>`).join('')}</ol>`;
}
// Drivers see each stretch at the hour they reach it; plow crews see the road at clock hour h (no travel offset).
// Past the end of the forecast there is no answer, so say "no data" instead of repeating the last hour.
const scoreAt = (d, seg, h) => scoreHour(d.points[seg.point], h);
const score = (d, seg, h) => (state.view === 'plow' ? scoreAt(d, seg, h) : scoreAt(d, seg, h + (seg.off || 0)));
function addArrivalOffsets(route) {
  for (const s of route.segments) s.off = Math.floor(((s.startMi / route.miles) * route.minutes) / 60);
  return route;
}

// The drive home: the same roads the other way, each scored at the hour you'd reach it going back.
const backs = new WeakMap();
function backOf(r) {
  if (backs.has(r)) return backs.get(r);
  let at = 0;
  const segments = [...r.segments].reverse().map((s) => { const x = { ...s, coords: [...s.coords].reverse(), startMi: at }; at += s.miles; return x; });
  const back = addArrivalOffsets({ ...r, from: r.to, to: r.from, segments });
  backs.set(r, back);
  return back;
}
const legOf = (r) => (state.leg && state.view === 'commute' ? backOf(r) : r); // a route in the direction being looked at
const rt = (d) => legOf(d.route);
// Two ways to go: d.pair holds which two of d.routes are compared, fastest first; d.pick is the one you're on.
const otherWay = (d) => (d.pair ? d.pair.find((k) => k !== d.pick) : -1);
const driveHours = (d) => Math.max(1, Math.ceil(d.route.minutes / 60));
// The worst risk anywhere on a drive that leaves at hour h.
function worst(d, r, h) {
  let lv = 0; let gap = false; // one stretch without a forecast means we can't call the drive low
  for (const s of r.segments) { const l = scoreAt(d, s, h + (s.off || 0)).level; if (l < 0) gap = true; else lv = Math.max(lv, l); }
  return !lv && gap ? UNKNOWN : lv;
}

function roadRuns(segments) {
  const runs = [];
  segments.forEach((s, i) => {
    const last = runs[runs.length - 1];
    if (last && last.name === s.road) last.idx.push(i);
    else runs.push({ name: s.road, idx: [i] });
  });
  return runs;
}

function corridors(d) {
  const byRoad = new Map();
  for (const s of d.route.segments) {
    if (!byRoad.has(s.road)) byRoad.set(s.road, { id: s.road, name: s.road, bridge: false, bridges: 0, segments: [] });
    const k = byRoad.get(s.road);
    if (isBridgeName(s.road)) k.bridge = true;
    k.bridges += s.bridges || 0;
    k.segments.push(s);
  }
  return [...byRoad.values()].filter((k) => k.bridge || k.bridges || k.segments.reduce((a, s) => a + s.miles, 0) >= 0.3);
}
const activeSegments = (d) => (state.view === 'commute' ? rt(d).segments : corridors(d).flatMap((k) => k.segments));

/* ---------- map ---------- */
if (!window.maplibregl) {
  $('#verdict').dataset.dead = '1'; $('#v-title').textContent = 'The map didn’t load'; $('#v-sub').textContent = 'Check your connection, then reload the page.';
  sheet0('error'); throw new Error('MapLibre did not load');
}
function sheet0(mode) { $('#sheet').dataset.mode = mode; }
const mapView = createMap('map', {
  theme: theme(),
  still: reduceMotion,
  onFreeze: (s) => lineStatus(s),
  onSegmentClick: (seg) => selectRoad(seg.road),
  onOtherClick: () => pickWay(otherWay(state.live)),
  onSensorClick: (k) => { const s = state.live.route.sensors[k]; return `<b>Road sensor: ${tempF(s.f)}</b><br>${sensorLine(s)}`; },
  tooltip: (seg) => {
    const r = score(ds(), seg, state.hour);
    return `<b>${seg.road}</b><br><span class="${lvlCls(r.level)}">${lvlWord(r.level)}${pct(r) ? `, ${lower1(pct(r))} chance` : ''}</span>${r.surface == null ? '' : ` · road ${temp(r.surface)}`}<br>${say(r)}`;
  },
});
window.__freezeline = { map: mapView.map, state }; // for debugging in the console
mapView.freeze.setInset(() => (state.live ? padding() : { top: 0, left: 0, right: 0, bottom: desktop.matches ? 0 : Math.round($('#sheet').getBoundingClientRect().height) }));
let mapTouched = false; // once you've moved the map yourself, it stays where you put it, and a button brings the drive back
function setTouched(on) { mapTouched = on; $('#recenter').hidden = !on || !state.live; }
for (const e of ['dragstart', 'zoomstart']) mapView.map.on(e, (ev) => { if (ev.originalEvent) setTouched(true); });
let drawnSegs = []; // the road you're on
let otherSegs = []; // the other way to go, if there is one
const bothSegs = () => [...drawnSegs, ...otherSegs];
// The other way is only worth mentioning when your road might ice over and it has less ice. If you already switched to the slower one, the way back stays.
const offersOther = (d, h = state.hour) => !!d?.pair && state.view === 'commute'
  && (d.pick !== d.pair[0] || (worst(d, rt(d), h) > 0 && lessIcy(driveSummary(d, h), driveSummary(d, h, legOf(d.routes[otherWay(d)])))));
const everOffers = (d) => { for (let h = d.windowStart; h <= d.windowEnd; h++) if (offersOther(d, h)) return true; return false; };
const colorsAt = (h) => { const d = ds(); return bothSegs().map((s) => lvlColor(score(d, s, h).level)); };

// A new route (or switching drivers / plow crews) draws itself in and the camera glides to it.
// Re-drawing the same route (theme switch, refresh) stays put.
let drawnKey = '';
let onGlobe = false;
function draw({ swap = false } = {}) { // swap: the same drive by its other road, so the map stays still and shows its colors at once
  const d = ds();
  drawnSegs = d ? activeSegments(d) : [];
  otherSegs = d?.pair && state.view === 'commute' ? legOf(d.routes[otherWay(d)]).segments : [];
  mapView.showOther(offersOther(d), 0);
  mapView.setRoute(drawnSegs, state.view === 'commute', otherSegs, d ? [rt(d).from, rt(d).to] : []);
  cancelAnimationFrame(tweenRaf); shown = null;
  const key = drawnSegs.length ? `${state.view}|${drawnSegs[0].coords[0]}|${drawnSegs.at(-1).coords.at(-1)}|${drawnSegs.length}` : '';
  const isNew = key && key !== drawnKey && !swap;
  const first = !drawnKey;
  const dive = first && onGlobe && !reduceMotion; onGlobe = false; // from the home screen's globe down to the road
  drawnKey = key;
  waveId++; waving = false;
  if (isNew && !reduceMotion && state.view === 'commute') iceWave(dive ? 2600 : first ? 1400 : 1100);
  if (!swap && !(quietDraw && !isNew)) fit(undefined, isNew && (!first || dive), dive ? 160 : 0); // a dive waits for the new panel to be drawn
  if (isNew && !reduceMotion) mapView.reveal(dive ? 2700 : first ? 1400 : 1100);
  if (isNew) { growBars(); rowsEnter = true; if (!reduceMotion) settle(dive ? 4300 : first ? 3000 : 2700); }
}
// The entrance is only decoration. If the phone is too slow to play it, show the finished chart and route anyway.
function settle(ms) {
  const id = waveId;
  setTimeout(() => {
    if (id !== waveId) return;
    for (const a of $('#bars').getAnimations({ subtree: true })) a.finish();
    mapView.settle();
    if (waving && ds()) { waving = false; shown = colorsAt(state.hour); mapView.paint(shown, state.road); }
  }, ms);
}
// A new drive draws itself in plain gray, the way the road looks through a windshield. Then the ice shows along it.
let waveId = 0; let waving = false;
function iceWave(delay) {
  const id = waveId; waving = true;
  const segs = bothSegs(); const gray = UNKNOWN_COLOR[theme()];
  mapView.paint(segs.map(() => gray), null);
  const t0 = performance.now() + delay;
  const frame = (now) => {
    if (id !== waveId || !ds()) return; // another drive or direction took over
    if (!waving) return; // they started scrubbing: show the real colors now
    const x = Math.max(0, Math.min(1, (now - t0) / 900)); const k = x * segs.length;
    const target = segs.map((s) => lvlColor(score(ds(), s, state.hour).level));
    shown = target.map((c, n) => mix(gray, c, Math.max(0, Math.min(1, k - n))));
    mapView.paint(shown, state.road);
    if (x < 1) requestAnimationFrame(frame); else { waving = false; paintTo(target); }
  };
  requestAnimationFrame(frame);
}
// New route: the bars grow up, left to right.
function growBars() {
  if (reduceMotion) return;
  [...$('#bars').children].forEach((el, k) => el.animate([{ transform: 'scaleY(0)' }, { transform: 'none' }], { duration: 520, delay: 160 + k * 14, easing: EASE, fill: 'backwards' }));
}
let rowsEnter = false;
function animateRows() {
  if (!rowsEnter) return;
  rowsEnter = false;
  [...$('#rows').children].slice(0, 10).forEach((li, k) => enter(li, { y: 10, dur: 360, delay: 160 + k * 40 }));
}

function padding() {
  const top = $('.top').getBoundingClientRect().bottom + 16;
  if (desktop.matches) return { top: 72, left: 464, right: 84, bottom: 72 };
  // Use the height the sheet is heading to, not its height mid-animation.
  const target = parseFloat(getComputedStyle(document.documentElement).getPropertyValue(sheet.dataset.state === 'full' ? '--sheet-peek' : '--sheet-h')); // fully open hides the map: frame it for when the panel comes back down
  const sheetH = sheet.dataset.mode !== 'empty' && target > 0 ? target : innerHeight - $('#sheet').getBoundingClientRect().top;
  return { top: top + 14, left: 48, right: 48, bottom: sheetH + 34 }; // room for the town names at both ends
}

function fit(onlyRoad, animate = false, wait = 0) {
  const pick = onlyRoad ? drawnSegs.filter((s) => s.road === onlyRoad) : otherSegs.length && everOffers(ds()) ? bothSegs() : drawnSegs; // leave room for the other way only if some hour brings it up
  setTouched(!!onlyRoad);
  setTimeout(() => mapView.fit(pick, padding(), animate && !reduceMotion), wait);
}

/* ---------- render ---------- */
function render() {
  const d = ds();
  if (!d) return;
  const i = state.hour;
  const iso = d.hours[i];
  $('#hour').setAttribute('aria-valuetext', `${clock(iso)}, ${day(iso)}`);
  $('#hour').setAttribute('aria-label', state.view === 'commute' ? 'Departure time' : 'Time');
  renderWhen(d);

  if (!waving) paintTo(colorsAt(i));
  placePlayhead(i, true); mapView.freeze.setTime(d.times[i]);
  $('#as').hidden = $('#plow').hidden = false; $(state.view === 'commute' ? '#as' : '#plow').hidden = true;
  syncMaps(d);
  if (state.view === 'commute') renderDrive(d, i); else renderPlow(d, i);
  animateRows(); sensorsNow();
  syncSheetHeight();
}

// When you leave and when you get there. One button turns the drive around.
const shortWhen = (iso) => `${day(iso).slice(0, 3)} ${clock(iso)}`;
function renderWhen(d) {
  const drive = state.view === 'commute';
  if (state.leg) state.backHr = state.hour; else state.out = state.hour;
  if (!state.leg && state.backHr != null) state.backHr = Math.min(d.windowEnd, Math.max(state.backHr, state.out + driveHours(d)));
  $('#leave-label').textContent = !drive ? 'Time' : state.leg ? 'Back' : 'Leave';
  $('#when').textContent = shortWhen(d.hours[state.hour]);
  const there = drive ? arriveText(d, state.hour) : '';
  $('#arrive').textContent = /\d/.test(there) ? `, arrive ${there}` : '';
  $('#back').hidden = !drive; $('#back').textContent = state.leg ? 'Drive there' : 'Drive back';
}
function pickLeg(leg) {
  const d = ds();
  if (!d || leg === state.leg) return;
  state.leg = leg; state.road = null;
  // First time: assume a few hours there, then you slide it to the real time.
  if (leg && state.backHr == null) state.backHr = Math.min(d.windowEnd, state.out + driveHours(d) + 3);
  state.hour = leg ? state.backHr : state.out;
  buildBars(); draw(); render(); renderSensors();
}
$('#back').addEventListener('click', () => pickLeg(state.leg ? 0 : 1));

// The other way to go: one line under the slider, with its own ice at this hour and what it costs in time.
function renderOther(d, i, mine) {
  const box = $('#other'); const on = offersOther(d);
  mapView.showOther(on);
  // Under your finger the row neither appears nor gives up its place, or the slider would jump away. It catches up when you let go.
  if (scrubId == null) box.hidden = !on;
  box.classList.toggle('held', !on);
  if (!on || box.hidden) return;
  const r = d.routes[otherWay(d)]; const s = driveSummary(d, i, legOf(r)); const extra = Math.round(r.minutes - d.route.minutes);
  const time = extra > 1 ? `${drive(extra)} longer` : extra < -1 ? `${drive(-extra)} shorter` : 'about the same time';
  const html = [`${lessIce(d, mine, s, extra) ? 'Less ice on' : 'Or take'} ${esc(r.name)}`, `<b class="${lvlCls(s.level)}">${s.brief}</b>, ${time}`];
  html.forEach((x, k) => { if (box.children[k].innerHTML !== x) box.children[k].innerHTML = x; });
}
// A drive as one thin bar, start to finish, each stretch in its own ice color.
function stripOf(segs, scores, total) {
  let x = 0;
  return `linear-gradient(90deg, ${segs.map((s, k) => { const a = x; x += (s.miles / total) * 100; return `var(${['--l-na', '--l0-soft', '--l1', '--l2'][scores[k].level + 1]}) ${a.toFixed(2)}% ${x.toFixed(2)}%`; }).join(', ')})`;
}
// Is the other way clearly less icy when you'd leave now? Only when ice is likely here: a few slick spots aren't worth a detour.
function lessIce(d, mine, s, extra) {
  if (mine.level !== HIGH || s.unknownMi > 0) return false;
  const saved = mine.m[HIGH] - s.m[HIGH];
  if (saved < 1) return false;
  return s.level !== HIGH || (saved >= mine.m[HIGH] * 0.2 && saved >= extra / 4); // still icy: it has to save real miles for the time it costs
}
// A forecast can't see plows. Say so when you pick the smaller road, and keep saying it above that road's list.
const SALT = 'Small roads often get salt last';
const smaller = (d) => !!d.pair && d.routes[otherWay(d)].fast - d.route.fast > 0.25;
function pickWay(k) {
  const d = ds();
  if (!d?.pair || k === d.pick || !d.pair.includes(k) || rideView.on) return;
  state.road = null; state.ranked = null;
  d.pick = k; d.route = d.routes[k];
  keepWay(d, true);
  buildBars(); draw({ swap: true }); render(); renderSensors(); renderNwsAlert();
  if (!d.route.asked) alongTheWay(d);
  if (smaller(d)) toast(`${SALT}.`);
}
// Google Maps gets the direction and the road on screen.
function syncMaps(d) {
  const back = !!state.leg && state.view === 'commute'; const { a, b } = d.ends;
  $('#gmaps').href = back ? googleMaps(b, a, d.route.home) : googleMaps(a, b, d.pair && stopOn(d.route));
  if (!back || !d.pair || d.home) return;
  d.home = routes(b, a).then((home) => { // once per drive, when you first look at the way home
    const [x, y] = d.pair.map((k) => d.routes[k]);
    x.home = stopHome(home, x, y); y.home = stopHome(home, y, x);
    if (state.live === d) syncMaps(d);
  }).catch(() => setTimeout(() => { d.home = null; }, 20000)); // no answer: Google picks the road, and we ask again later
}

// The answer, in the color of its risk.
function setVerdict(level, title, sub) {
  $('#v-title').className = `verdict-title${level < 0 ? '' : ` ${lvlCls(level)}`}`;
  if ($('#v-title').innerHTML !== title) { $('#v-title').innerHTML = title; enter($('#v-title'), { y: 5, from: .15 }); }
  if ($('#v-sub').innerHTML !== sub) { $('#v-sub').innerHTML = sub; enter($('#v-sub'), { y: 4, from: .15, delay: 40 }); }
}

// One line of advice under the answer. A time in it can be tapped, and the drive moves to that hour.
let tipShown = '';
const goTo = (d, h) => (h === state.hour ? `<b class="nowrap">${when(d, h)}</b>` : `<button type="button" class="link" data-hour="${h}" aria-label="Show ${when(d, h)}">${when(d, h)}</button>`);
function setTip(html = '') {
  $('#tip').hidden = !html;
  if (html === tipShown) return;
  tipShown = html; $('#tip').innerHTML = html; enter($('#tip'), { y: 4, from: .15 });
}

// Jumping to another hour: the road fades to its new colors instead of snapping.
let shown = null; let tweenRaf = 0;
function paintTo(target) {
  cancelAnimationFrame(tweenRaf);
  if (reduceMotion || !shown || shown.length !== target.length) { shown = target; mapView.paint(target, state.road); return; }
  const from = shown; const t0 = performance.now();
  const frame = (now) => {
    const x = Math.min(1, (now - t0) / 340); const e = 1 - Math.pow(1 - x, 3);
    shown = from.map((c, i) => mix(c, target[i], e));
    mapView.paint(shown, state.road);
    if (x < 1) tweenRaf = requestAnimationFrame(frame);
  };
  tweenRaf = requestAnimationFrame(frame);
}
function placePlayhead(t, glide) {
  const d = ds();
  const n = d.windowEnd - d.windowStart + 1;
  const ph = $('#playhead');
  ph.classList.toggle('glide', !!glide);
  ph.style.left = `${((t - d.windowStart + 0.5) / n) * 100}%`;
  $('#bars .on')?.classList.remove('on'); $('#bars').children[Math.round(t) - d.windowStart]?.classList.add('on');
}
function clockAt(t) {
  const d = ds();
  const h = Math.floor(t); const iso = d.hours[h];
  const hr = hourOf(iso); const min = Math.floor(((t - h) * 60) / 5) * 5;
  return `${hr % 12 || 12}:${String(min).padStart(2, '0')} ${hr < 12 ? 'AM' : 'PM'} · ${day(iso)}`;
}

// The answer for one departure hour: worst level, how many miles have it, and on which road ("Ice likely on 3.4 miles").
// Each piece of road is scored at the time you reach it.
function driveSummary(d, i, r = rt(d)) {
  const segs = r.segments;
  const scores = segs.map((s) => score(d, s, i));
  const m = [0, 0, 0];
  let unknownMi = 0;
  segs.forEach((s, k) => { if (scores[k].level < 0) unknownMi += s.miles; else m[scores[k].level] += s.miles; });
  const total = m[0] + m[1] + m[2] + unknownMi;
  const whole = (x) => x >= total - 0.05;
  const miles = (x) => `<span class="num">${dist(x)}</span> ${distWord(x)}`;
  const level = m[HIGH] > 0 ? HIGH : m[ELEVATED] > 0 ? ELEVATED : unknownMi > 0 ? UNKNOWN : 0;
  const n = level > 0 ? m[level] : level === UNKNOWN ? unknownMi : 0;
  const title = level === HIGH ? (whole(n) ? 'Ice likely the whole way' : `Ice likely on ${miles(n)}`)
    : level === ELEVATED ? (whole(n) ? 'Watch for ice the whole way' : `Watch for ice on ${miles(n)}`)
      : level === UNKNOWN ? (whole(n) ? 'No forecast data' : `No forecast for ${miles(n)}`)
        : 'Low ice risk the whole way';
  // Where: the road with the most miles at that level.
  // Long drives: the route number you see on signs ("NY 812"). Short drives: the street name.
  const roadLabel = (nm) => { const ref = nm.match(/\(([^)]*)\)\s*$/)?.[1]; const base = nm.replace(/\s*\([^)]*\)\s*$/, ''); return (total > 50 && ref) || base || nm; };
  const byRoad = new Map();
  if (level !== 0 && !whole(n)) segs.forEach((s, k) => { if (scores[k].level === level) byRoad.set(roadLabel(s.road), (byRoad.get(roadLabel(s.road)) || 0) + s.miles); });
  const roads = [...byRoad].sort((x, y) => y[1] - x[1]);
  const where = roads.length ? `${roads.length > 1 ? 'Mostly on' : 'On'} <b>${roads[0][0]}</b>` : '';
  const brief = level === 0 ? 'Low ice risk' : level === UNKNOWN ? 'No forecast' : `${level === HIGH ? 'Ice likely on' : 'Watch for ice on'} ${dist(n)} ${distUnit()}`;
  return { segs, scores, m, unknownMi, total, level, title, brief, where };
}

function arriveText(d, i) {
  const t = i + rt(d).minutes / 60; const h = Math.floor(t);
  if (h >= d.hours.length) return 'after this forecast ends';
  const [time, dayName] = clockAt(t).split(' · ');
  return d.hours[h].slice(0, 10) === d.hours[i].slice(0, 10) ? time : `${dayName.slice(0, 3)} ${time}`;
}
// The nearest hour to i, in either direction, that passes the test. Earlier wins a tie: you can still make it.
function nearest(i, a, b, ok) {
  for (let k = 1; k <= Math.max(i - a, b - i); k++) { if (i - k >= a && ok(i - k)) return i - k; if (i + k <= b && ok(i + k)) return i + k; }
  return -1;
}
function renderDrive(d, i) {
  const mine = driveSummary(d, i); const { segs, scores, unknownMi, total, level, title, where } = mine;

  const [a, b] = [state.leg ? Math.min(d.windowEnd, state.out + driveHours(d)) : d.windowStart, d.windowEnd]; // no leaving before you've arrived
  const at = (h) => worst(d, rt(d), h);
  const sub = `${d.pair ? `<b>${esc(rt(d).name || d.route.name)}</b>` : where || `<span class="num">${dist(total)}</span> ${distUnit()}`} · ${drive(d.route.minutes)}`;
  if (level === 0) {
    // Low now but not for long: say when that changes, in the headline.
    let risk = -1; let high = -1;
    for (let h = i + 1; h <= b && high < 0; h++) { const lv = at(h); if (lv > 0 && risk < 0) risk = h; if (lv === HIGH) high = h; }
    setVerdict(0, risk < 0 ? title : `Low risk until ${when(d, risk)}`, sub);
    setTip(risk < 0 ? `Stays low through ${when(d, b)}` : high < 0 ? 'Then watch for slick spots' : risk < high ? `Ice likely from ${goTo(d, high)}` : 'Then ice is likely');
  } else {
    setVerdict(level, title, sub);
    setTip(level === UNKNOWN ? 'This is past the forecast. Check again later' : advice());
  }
  // What helps most: leaving before the ice starts, a time with low risk the whole way, or just less ice. One short line: the slider below must not jump.
  function advice() {
    if (level === ELEVATED) {
      for (let h = i + 1; h <= b; h++) if (at(h) === HIGH) return `Ice likely from ${goTo(d, h)}`;
      if (unknownMi > 0) return `No forecast for <span class="num">${dist(unknownMi)}</span> ${distUnit()}. Check your 511 report`;
    }
    const low = nearest(i, a, b, (h) => at(h) === 0);
    if (low >= 0) return `Low ice risk if you leave ${goTo(d, low)}`;
    if (level === ELEVATED) return `No low-risk time through ${when(d, b)}`;
    const less = nearest(i, a, b, (h) => at(h) === ELEVATED);
    return less >= 0 ? `Less ice if you leave ${goTo(d, less)}` : 'Ice likely every hour. Stay home if you can';
  }

  renderOther(d, i, mine);
  renderRoads(d, i, segs, scores);
}

// Roads with a problem come first, in driving order. The rest fold into one line.
function renderRoads(d, i, segs, scores) {
  const runs = roadRuns(segs);
  const calm = (run) => run.idx.every((k) => scores[k].level === 0) && run.name !== state.road;
  const quiet = runs.filter(calm); const loud = runs.filter((x) => !calm(x));
  const fold = quiet.length > 1;
  const list = !fold ? runs : state.showLow ? [...loud, ...quiet] : loud;
  $('#list-title').innerHTML = `${loud.length ? 'Where to watch' : 'Roads on this drive'}${smaller(d) ? `<small>${SALT}</small>` : ''}`;
  let opened = false;
  const more = fold ? `<li><button type="button" class="row fold" id="fold" aria-expanded="${!!state.showLow}"><span class="row-name">${loud.length ? `${quiet.length} other roads` : `All ${quiet.length} roads`}: low ice risk</span><span class="row-end">${state.showLow ? 'Hide' : 'Show'}</span></button></li>` : '';
  const at = state.showLow ? loud.length : list.length;
  const html = list.map((run) => {
    const rs = run.idx.map((k) => scores[k]);
    const hasKnown = rs.some((r) => r.level >= 0);
    const lvl = hasKnown ? Math.max(...rs.map((r) => r.level)) : UNKNOWN;
    const at = run.idx.filter((k) => scores[k].level === lvl).reduce((x, k) => ((scores[k].chance ?? 0) > (scores[x].chance ?? 0) ? k : x)); // the worst stretch speaks for the road
    const r = scores[at];
    const miles = run.idx.reduce((x, k) => x + segs[k].miles, 0);
    const hit = run.idx.filter((k) => scores[k].level === lvl).reduce((x, k) => x + segs[k].miles, 0);
    const span = `${dist(lvl !== 0 ? hit : miles)} ${distUnit()}`; // icy or missing roads: just those miles
    const sub = `${lvl < 0 ? 'No forecast data' : say(r)} · ${span}`;
    // The tapped road (first stretch with that name) explains itself.
    let why = '';
    if (state.road === run.name && !opened) {
      opened = true;
      why = `<div class="row-more">${detailHTML(d, segs[at], i, lvl)}</div>`;
    }
    return rowHTML(run.name, lvl, sub, `<span class="${lvlCls(lvl)}">${lvl >= 0 && pct(r) ? `${pct(r)}<small>chance</small>` : lvlShort(lvl)}</span>`, { more: why });
  });
  html.splice(at, 0, more);
  $('#rows').innerHTML = html.join('');
}

// "Bridge" is a road that is one (the Buffalo Skyway); other roads say how many bridges they cross.
const hasBridge = (k) => (k.bridge || k.bridges ? 1 : 0);
const bridgeTag = (k) => (k.bridge ? '<span class="tag">Bridge</span>' : k.bridges ? `<span class="tag">${k.bridges} bridge${k.bridges > 1 ? 's' : ''}</span>` : '');
const bridgeWhy = (k) => (k.bridge ? '. It’s a bridge, and bridges freeze first' : k.bridges ? `. It has ${k.bridges === 1 ? 'a bridge' : `${k.bridges} bridges`}, and bridges freeze first` : '');
function rankCorridors(d) {
  const [a, b] = [d.windowStart, d.windowEnd];
  return corridors(d).map((k) => {
    let first = -1;
    for (let h = a; h <= b; h++) if (k.segments.some((s) => scoreAt(d, s, h).level === HIGH)) { first = h; break; }
    const len = k.segments.reduce((x, s) => x + s.miles, 0);
    const share = first < 0 ? 0 : k.segments.filter((s) => scoreAt(d, s, first).level === HIGH).reduce((x, s) => x + s.miles, 0) / len;
    const why = first < 0 ? null : k.segments.map((s) => scoreAt(d, s, first)).find((r) => r.level === HIGH).reason;
    const missing = k.segments.every((s) => {
      for (let h = a; h <= b; h++) if (scoreAt(d, s, h).level >= 0) return false;
      return true;
    });
    return { k, first, share, why, missing };
  }).sort((x, y) => (x.first < 0) - (y.first < 0) || x.first - y.first || hasBridge(y.k) - hasBridge(x.k) || y.share - x.share);
}

// How much of the road freezes in that first hour, in miles.
const icesAt = (r) => { const len = r.k.segments.reduce((x, s) => x + s.miles, 0); return r.share > 0.98 ? `all ${dist(len)} ${distUnit()}` : `first ${dist(len * r.share)} of ${dist(len)} ${distUnit()}`; };
function renderPlow(d, i) {
  $('#other').hidden = true;
  const ranked = state.ranked || (state.ranked = rankCorridors(d));
  const icing = ranked.filter((r) => r.first >= 0);
  const top = icing[0];
  const anyMissing = ranked.some((r) => r.missing);
  if (top) {
    const pre = Math.max(d.windowStart, top.first - 2);
    if (top.first <= d.windowStart) {
      setVerdict(HIGH, `Treat ${top.k.name} now`,
        `Ice risk is already active${bridgeWhy(top.k)}`);
      setTip();
    } else if (pre <= d.windowStart) {
      setVerdict(HIGH, `Treat ${top.k.name} first`,
        `Ice likely there around <b>${when(d, top.first)}</b>${bridgeWhy(top.k)}`);
      setTip('Pre-treat it now');
    } else {
      setVerdict(HIGH, `Treat ${top.k.name} first`,
        `Ice likely there around <b>${when(d, top.first)}</b>${bridgeWhy(top.k)}`);
      setTip(`Pre-treat it by ${goTo(d, pre)}`);
    }
  } else if (anyMissing) {
    setVerdict(UNKNOWN, 'Forecast data incomplete', 'Some roads have no forecast data. Check your 511 road report.');
    setTip('Some roads can’t be ranked without a full forecast.');
  } else {
    setVerdict(0, 'No roads likely to ice over', 'Forecasts update every hour. Check back tonight.');
    setTip();
  }
  $('#list-title').innerHTML = `Treatment order · ${icing.length} of ${ranked.length} roads likely to ice over${d.route.bridgesFailed ? '<small>Couldn’t check for bridges right now</small>' : ''}`;
  $('#rows').innerHTML = ranked.map((r, n) => {
    const levels = r.k.segments.map((s) => scoreAt(d, s, i).level);
    const now = levels.some((l) => l >= 0) ? Math.max(...levels) : UNKNOWN;
    const preHr = r.first - 2;
    const sub = r.first < 0 ? (r.missing ? 'No forecast data' : 'Ice not likely in this forecast')
      : preHr <= d.windowStart ? `Treat now · ${icesAt(r)}`
        : `Treat by ${when(d, preHr)} · ${icesAt(r)}`;
    const name = `<span class="order">${n + 1}</span>${r.k.name}${bridgeTag(r.k)}`;
    return rowHTML(name, now, sub, r.first < 0 ? '–' : `Ice ${when(d, r.first)}`, { key: r.k.segments[0].road, dot: true });
  }).join('');
}

function rowHTML(name, lvl, sub, end, { key, more = '', dot = false } = {}) {
  const roadKey = key || name;
  return `<li><button type="button" class="row${dot ? ' dotted' : ''}" data-road="${encodeURIComponent(roadKey)}" aria-current="${state.road === roadKey}">
    ${dot ? `<span class="dot" style="background:${lvlColor(lvl)}" aria-hidden="true"></span>` : ''}<span><span class="row-name">${name.replace(/\([^()<]*\)/, '<span class="nowrap">$&</span>')}</span><span class="row-sub">${sub}</span></span>
    <span class="row-end">${end}</span></button>${more}</li>`;
}

// The time slider: a bar for every hour you could leave. Taller is more ice, in the color of the worst you'd meet.
// Slick spots count for a third, so an hour that only needs care never stands taller than an icy one next to it.
function buildBars() {
  const d = ds();
  $('#acts').hidden = state.view !== 'commute';
  const n = d.windowEnd - d.windowStart + 1;
  const hoursOf = (segs) => Array.from({ length: n }, (_, k) => {
    let lv = UNKNOWN; let icy = 0; let gap = false;
    for (const s of segs) { const l = score(d, s, d.windowStart + k).level; if (l < 0) gap = true; lv = Math.max(lv, l); icy += l === HIGH ? s.miles : l === ELEVATED ? s.miles / 3 : 0; }
    return { lv: !lv && gap ? UNKNOWN : lv, icy };
  });
  const segs = activeSegments(d); const hours = hoursOf(segs);
  const other = d.pair && state.view === 'commute' && everOffers(d) ? hoursOf(legOf(d.routes[otherWay(d)]).segments) : []; // both ways on one scale, so switching shows the difference
  const top = Math.max(segs.reduce((x, s) => x + s.miles, 0) * 0.12, ...[...hours, ...other].map((x) => x.icy)); // a mile or two of ice on a long drive stays a low bar
  const box = $('#bars');
  if (box.children.length !== n) box.innerHTML = '<i></i>'.repeat(n);
  const free = state.leg && state.view === 'commute' ? state.out + driveHours(d) - d.windowStart : 0; // no driving back before you've arrived
  hours.forEach(({ lv, icy }, k) => { const el = box.children[k]; el.dataset.lv = lv; el.classList.toggle('gone', k < free); el.style.height = lv > 0 ? `${Math.round(Math.max(16, (100 * icy) / top))}%` : ''; });
  const span = d.windowEnd - d.windowStart;
  const ticks = [];
  for (let h = d.windowStart; h <= d.windowEnd; h++) {
    if (hourOf(d.hours[h]) % 6 === 0 && h - d.windowStart > 1 && d.windowEnd - h > 1) {
      ticks.push(`<span${hourOf(d.hours[h]) ? '' : ' class="mid"'} style="left:${((h - d.windowStart + (hourOf(d.hours[h]) ? 0.5 : 0)) / (span + 1)) * 100}%">${hourOf(d.hours[h]) ? tick(d.hours[h]) : day(d.hours[h]).slice(0, 3)}</span>`);
    }
  }
  $('#ticks').innerHTML = ticks.join('');
  const slider = $('#hour');
  slider.min = d.windowStart; slider.max = d.windowEnd; slider.value = state.hour;
}

function note() {
  showFresh();
  $('#pill-text').innerHTML = state.live ? `<b>${esc(state.live.route.from)}</b> to <b>${esc(state.live.route.to)}</b>` : 'Where are you driving?';
}

/* ---------- interactions ---------- */
function selectRoad(name) {
  state.road = state.road === name ? null : name;
  render();
  fit(state.road || undefined, true);
}

function setHour(h) {
  waving = false;
  const d = ds();
  // You can't drive back before you've arrived.
  const from = state.leg && state.view === 'commute' ? Math.min(d.windowEnd, state.out + driveHours(d)) : d.windowStart;
  state.hour = Math.min(d.windowEnd, Math.max(from, h));
  $('#hour').value = state.hour;
  render();
}

$('#hour').addEventListener('input', (e) => setHour(+e.target.value));
$('#rows').addEventListener('click', (e) => {
  const btn = e.target.closest('.row');
  if (btn?.id === 'fold') { state.showLow = !state.showLow; render(); $('#fold').focus({ preventScroll: true }); return; }
  if (btn) selectRoad(decodeURIComponent(btn.dataset.road));
});
// The freeze line can be switched off, and the choice sticks.
function setLine(on) { mapView.freeze.setOn(on); setPressed('[data-line]', (b) => (b.dataset.line === '1') === on); }
document.querySelectorAll('[data-line]').forEach((b) => b.addEventListener('click', () => {
  const on = b.dataset.line === '1'; if (on === mapView.freeze.on) return;
  setLine(on);
  try { localStorage.setItem('fl:line', on ? '1' : '0'); } catch {}
  if (on && !mapView.freeze.grid && lineSaid === 'error') toast("The freeze line isn't loading right now. It will show when it does.");
}));
const lineWanted = () => { try { return localStorage.getItem('fl:line') !== '0'; } catch { return true; } };
setLine(lineWanted());
$('#recenter').addEventListener('click', () => { state.road = null; render(); fit(undefined, true); if (!desktop.matches) $('#grip').focus({ preventScroll: true }); });

// Bottom sheet: tap or drag the grip.
const sheet = $('#sheet');
// Phone sheet positions, like map apps: 'mini' (just the answer, big map), 'peek' (answer, time and buttons), 'full'.
const sheetMini = () => Math.round(28 + $('#verdict').getBoundingClientRect().height + 14); // the grip and the answer
// Full sheet stops just under the search bar, so it never covers them (short or wide screens too).
const sheetFull = () => Math.round(Math.min(innerHeight * 0.88, innerHeight - $('.top').getBoundingClientRect().bottom - 10));
function setSheet(s) {
  const pos = s === true ? 'full' : s === false ? 'peek' : s;
  sheet.dataset.state = pos;
  $('#grip').setAttribute('aria-expanded', String(pos === 'full'));
  $('#grip').setAttribute('aria-label', pos === 'full' ? 'Show less' : 'Show more');
  if (pos !== 'full') sheet.scrollTop = 0;
  syncSheetHeight();
}
// Middle position is exactly as tall as the answer, the time and the buttons (no wasted space). Map buttons ride on top of the sheet.
function syncSheetHeight() {
  if (desktop.matches) { document.documentElement.style.setProperty('--sheet-h', '0px'); return; }
  const top = sheet.getBoundingClientRect().top - sheet.scrollTop;
  // If the buttons don't fit under the limit, stop above them: never cut through the middle of a row.
  const max = innerHeight * 0.66; const need = (id) => $(id).getBoundingClientRect().bottom - top + 16;
  const fits = ['#acts', '#other', '#ticks', '#tip'].filter((id) => $(id).getClientRects().length).map(need).find((h) => h <= max) ?? max;
  const mini = sheetMini(); let peek = Math.round(Math.max(mini + 40, fits));
  if (scrubId != null) peek = Math.max(peek, parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sheet-peek')) || 0); // under your finger the panel never shrinks
  const root = document.documentElement.style;
  if (Math.abs(parseFloat(root.getPropertyValue('--sheet-peek') || 0) - peek) > 2) root.setProperty('--sheet-peek', `${peek}px`);
  const pos = sheet.dataset.state;
  const h = pos === 'mini' ? mini : pos === 'full' ? sheetFull() : peek;
  root.setProperty('--sheet-mini', `${mini}px`); root.setProperty('--sheet-h', `${h}px`);
}
// Keyboard users tabbing into the list get the full sheet, so focus is never hidden.
sheet.addEventListener('focusin', (e) => { if (!desktop.matches && sheet.dataset.state !== 'full' && e.target.closest('.list-head, .rows, .more, .fine')) setSheet(true); });

// Phone bottom sheet: drag it with a finger and it follows, then snaps open or closed.
// Collapsed: drag anywhere that isn't a control. Open: drag the grip or the top bar (the rest scrolls).
let drag = null;
sheet.addEventListener('pointerdown', (e) => {
  if (desktop.matches || sheet.dataset.mode === 'empty') return;
  const handle = e.target.closest('.grip');
  if (e.target.closest('button:not(.grip), input, a, .time')) return;
  if (sheet.dataset.state === 'full' && !handle) return;
  drag = { y: e.clientY, h: sheet.getBoundingClientRect().height, dy: 0, id: e.pointerId, grip: !!e.target.closest('.grip') };
  sheet.setPointerCapture(e.pointerId);
});
sheet.addEventListener('pointermove', (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  drag.dy = e.clientY - drag.y;
  if (Math.abs(drag.dy) < 6) return;
  sheet.classList.add('dragging');
  sheet.style.height = `${Math.max(sheetMini() * 0.85, Math.min(sheetFull(), drag.h - drag.dy))}px`;
});
function endDrag() {
  if (!drag) return;
  const { dy, grip, h } = drag;
  drag = null;
  sheet.classList.remove('dragging');
  sheet.style.height = '';
  const order = ['mini', 'peek', 'full'];
  const at = Math.max(0, order.indexOf(sheet.dataset.state));
  if (Math.abs(dy) < 6) { if (grip) setSheet(at === 2 ? 'peek' : order[at + 1]); return; } // tapping the grip steps up; from full it goes back to the middle
  // Snap to the position nearest where the finger let go; a clear flick always moves at least one step.
  const endH = h - dy;
  const heights = [sheetMini(), parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sheet-peek')) || 300, sheetFull()];
  let k = heights.reduce((best, hh, i) => (Math.abs(hh - endH) < Math.abs(heights[best] - endH) ? i : best), at);
  if (dy < -40 && k <= at) k = Math.min(2, at + 1);
  if (dy > 40 && k >= at) k = Math.max(0, at - 1);
  setSheet(order[k]);
  fit(undefined, true);
}
sheet.addEventListener('pointerup', endDrag);
sheet.addEventListener('pointercancel', endDrag);

// The time slider: put a finger (or mouse) anywhere on it and slide.
const timeBox = $('#time');
let scrubId = null;
function scrubTo(e) {
  const d = ds();
  if (!d) return;
  const r = timeBox.getBoundingClientRect(); const n = d.windowEnd - d.windowStart + 1;
  const k = Math.min(n - 1, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * n)));
  if (d.windowStart + k !== state.hour) setHour(d.windowStart + k);
}
timeBox.addEventListener('pointerdown', (e) => {
  if (!ds()) return;
  e.preventDefault();
  scrubId = e.pointerId;
  timeBox.setPointerCapture(e.pointerId);
  scrubTo(e);
});
timeBox.addEventListener('pointermove', (e) => { if (e.pointerId === scrubId) scrubTo(e); });
for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) timeBox.addEventListener(t, () => { if (scrubId == null) return; scrubId = null; const d = ds(); if (d) renderOther(d, state.hour, driveSummary(d, state.hour)); syncSheetHeight(); });

function setPressed(sel, on) { document.querySelectorAll(sel).forEach((b) => b.setAttribute('aria-pressed', String(on(b)))); }
document.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', (e) => {
  state.view = b.dataset.view; state.road = null;
  if (state.leg) { state.leg = 0; state.hour = state.out; }
  refresh();
  setSheet(state.view === 'plow' ? 'full' : 'peek'); sheet.scrollTop = 0; // the plow view is its list
  if (e.detail === 0) $(state.view === 'plow' ? '#as .link' : '#hour').focus({ preventScroll: true });
}));
$('#tip').addEventListener('click', (e) => {
  const to = e.target.closest('[data-hour]'); if (!to) return;
  setHour(+to.dataset.hour);
  if (e.detail === 0) $('#hour').focus({ preventScroll: true }); // the button is gone now: keep the keyboard's place
});
$('#other').addEventListener('click', (e) => { pickWay(otherWay(state.live)); if (e.detail === 0 && $('#other').hidden) $('#hour').focus({ preventScroll: true }); });
$('#empty-search').addEventListener('click', openTrip);
function openLive(shared) {
  state.road = null; state.ranked = null; state.leg = 0; state.backHr = null; state.showLow = false; state.alertsOpen = false; state.allSensors = false; stopLine(); setLine(lineWanted());
  state.out = state.hour;
  if (shared) applyTimes(shared);
  fillTrip(state.live.ends);
  refresh();
}

// Search form: Google Maps-style pickers. Nothing is guessed: you choose a real place from the list.
function openTrip() {
  $('#pill').hidden = true; $('#trip').hidden = false; $('#pill').setAttribute('aria-expanded', 'true');
  enter($('#trip'), { y: -8, scale: .98, dur: 300 });
  $('#status').textContent = '';
  $('#to').focus(); // a drive that's already set is selected, so typing replaces it
  // If location was already allowed, quietly use it to rank nearby places first. Never prompts here.
  navigator.permissions?.query({ name: 'geolocation' }).then((p) => { if (p.state === 'granted') myLocation().catch(() => {}); }).catch(() => {});
}
// The form always starts from the drive on screen, so changing one end doesn't mean typing both.
function fillTrip(ends) {
  if (!ends) return;
  for (const [field, p] of [['from', ends.a], ['to', ends.b]]) {
    picked[field] = { ...p }; $(`#${field}`).value = p.near ? town(p) : p.label; $(`#${field}`).classList.add('picked');
  }
}
$('#swap').addEventListener('click', () => {
  closeLists();
  const [a, b] = [$('#from'), $('#to')];
  [picked.from, picked.to] = [picked.to, picked.from]; [a.value, b.value] = [b.value, a.value];
  if (picked.to?.here && !b.value) b.value = 'Your location';
  for (const f of ['from', 'to']) $(`#${f}`).classList.toggle('picked', !!picked[f]);
  if (!reduceMotion) $('#swap').firstElementChild.animate([{ transform: 'rotate(0)' }, { transform: 'rotate(180deg)' }], { duration: 320, easing: EASE });
});
function closeTrip() {
  closeLists();
  const wasOpen = !$('#trip').hidden;
  $('#trip').hidden = true; $('#pill').hidden = false; $('#pill').setAttribute('aria-expanded', 'false');
  if (wasOpen) enter($('#pill'), { y: 0, scale: .97, dur: 240 });
}
$('#pill').addEventListener('click', openTrip);
// The whole field is the tap target, not just the text line inside it.
document.querySelectorAll('.field').forEach((f) => f.addEventListener('click', (e) => { if (!e.target.closest('input, .suggest')) f.querySelector('input').focus(); }));
$('#trip-close').addEventListener('click', closeTrip);
addEventListener('keydown', (e) => {
  if (e.key !== 'Escape' || $('#trip').hidden) return;
  if (document.querySelector('.suggest:not([hidden])')) closeLists(); else closeTrip();
});

let lastFix = null; // the user's last known position, used to rank nearby places first
function myLocation() {
  return new Promise((resolve, reject) => {
    if (!navigator.geolocation) return reject(new Error('This device can’t share its location. Search for a starting place instead.'));
    navigator.geolocation.getCurrentPosition(
      (p) => { lastFix = { lat: p.coords.latitude, lon: p.coords.longitude }; resolve(lastFix); },
      () => reject(new Error('Location is turned off. Search for a starting place instead.')),
      { timeout: 8000, maximumAge: 300000 },
    );
  });
}

const picked = { from: null, to: null }; // { lat, lon, label } or { here: true }
const options = { from: [], to: [] };
const active = { from: -1, to: -1 };
const timers = {};
const aborts = {};

function near(field) {
  const other = picked[field === 'from' ? 'to' : 'from'];
  if (other && !other.here && other.lat != null) return other;
  if (lastFix) return lastFix;
  if (state.live) { const c = mapView.map.getCenter(); return { lat: c.lat, lon: c.lng }; }
  return null; // no idea where the user is: search the whole US
}
function closeLists() {
  for (const f of ['from', 'to']) { $(`#${f}-list`).hidden = true; $(`#${f}`).setAttribute('aria-expanded', 'false'); $(`#${f}`).removeAttribute('aria-activedescendant'); active[f] = -1; }
}
function showList(field, items, message) {
  const list = $(`#${field}-list`);
  options[field] = items;
  active[field] = -1;
  list.innerHTML = items.map((p, k) => `<li role="option" id="${field}-opt-${k}" aria-selected="false" class="${p.here ? 'here' : ''}">
      ${icon(p.here ? 'i-locate' : p.search ? 'i-search' : 'i-pin')}<span><b>${esc(p.title)}</b>${p.subtitle ? `<small>${esc(p.subtitle)}</small>` : ''}</span></li>`).join('')
    + (message ? `<li class="empty" aria-disabled="true">${message}</li>` : '');
  const open = items.length > 0 || !!message;
  const appearing = open && list.hidden;
  list.hidden = !open;
  if (appearing) enter(list, { y: -4, dur: 200 });
  $(`#${field}`).setAttribute('aria-expanded', String(open));
}
const esc = (t) => String(t).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
const HERE = { here: true, title: 'Your location', subtitle: 'Use this device’s location' };

function choose(field, k) {
  const p = options[field][k];
  if (!p) return;
  if (p.search) { runAddressSearch(field); return; }
  const pick = p.here ? { here: true, label: 'Your location' } : p.key ? { key: p.key, text: p.text, label: p.label } : { lat: p.lat, lon: p.lon, label: p.label };
  picked[field] = pick;
  if (p.here) myLocation().catch(() => {}); // asks for location now, when the user chose it
  // Look up the picked place's coordinates now, so "Check" doesn't wait (it retries then if this fails).
  if (pick.key) locate(pick).then((c) => Object.assign(pick, c)).catch(() => {});
  const input = $(`#${field}`);
  input.value = p.here ? 'Your location' : p.label;
  input.classList.add('picked');
  closeLists();
  $('#status').textContent = '';
  const next = field === 'from' && !picked.to ? '#to' : field === 'to' && !picked.from && !$('#from').value.trim() ? '#from' : null;
  if (next) requestAnimationFrame(() => $(next).focus());
}

async function runAddressSearch(field) {
  const q = $(`#${field}`).value.trim();
  if (q.length < 3) return;
  clearTimeout(timers[field]); // a pending as-you-type lookup must not replace these results
  aborts[field]?.abort();
  aborts[field] = new AbortController();
  showList(field, [], 'Searching addresses and places…');
  try {
    const items = await searchAddress(q, near(field), aborts[field].signal);
    showList(field, items, items.length ? '' : 'No matches. Try adding the town or state.');
  } catch (err) {
    if (err.name !== 'AbortError') showList(field, [], err.message);
  }
}

async function lookup(field) {
  const q = $(`#${field}`).value.trim();
  aborts[field]?.abort();
  if (q.length < 3) { showList(field, field === 'from' ? [HERE] : [], q ? 'Keep typing…' : ''); return; }
  aborts[field] = new AbortController();
  try {
    const { items, fallback } = await suggest(q, near(field), aborts[field].signal);
    const here = field === 'from' ? [HERE] : [];
    if (fallback) {
      // Backup search shows towns only, so offer a full search for streets and places (runs only when chosen).
      const more = { search: true, title: `Search addresses and places for “${q}”`, subtitle: 'Streets, schools, businesses' };
      showList(field, [...here, ...items, more]);
    } else showList(field, [...here, ...items], items.length ? '' : 'No matches. Try adding the town or state.');
  } catch (err) {
    if (err.name !== 'AbortError') showList(field, [], err.message);
  }
}

for (const field of ['from', 'to']) {
  const input = $(`#${field}`);
  input.addEventListener('input', () => {
    picked[field] = null;
    input.classList.remove('picked');
    clearTimeout(timers[field]);
    timers[field] = setTimeout(() => lookup(field), 250);
  });
  input.addEventListener('focus', () => {
    if (picked[field]) { input.select(); return; }
    if (field === 'from' && !input.value.trim()) showList('from', [HERE]);
    else if (input.value.trim().length >= 3) lookup(field);
  });
  input.addEventListener('keydown', (e) => {
    const open = !$(`#${field}-list`).hidden;
    const n = options[field].length;
    if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && open && n) {
      e.preventDefault();
      active[field] = (active[field] + (e.key === 'ArrowDown' ? 1 : -1) + n) % n;
      [...$(`#${field}-list`).querySelectorAll('[role=option]')].forEach((li, k) => li.setAttribute('aria-selected', String(k === active[field])));
      input.setAttribute('aria-activedescendant', `${field}-opt-${active[field]}`);
      $(`#${field}-opt-${active[field]}`).scrollIntoView({ block: 'nearest' });
      return;
    }
    if (e.key !== 'Enter') return;
    e.preventDefault();
    if (open && active[field] >= 0) choose(field, active[field]); // pick the highlighted place
    else if (picked[field]) $('#trip').requestSubmit(); // both places set: check for ice
    else if (open && options[field].some((p) => p.key || p.lat != null)) choose(field, options[field].findIndex((p) => p.key || p.lat != null)); // top match
    else if (input.value.trim().length >= 3) lookup(field);
  });
  // pointerdown so the choice lands before the input loses focus
  $(`#${field}-list`).addEventListener('pointerdown', (e) => {
    const li = e.target.closest('[role=option]');
    if (!li) return;
    e.preventDefault();
    choose(field, +li.id.split('-').pop());
  });
}
document.addEventListener('pointerdown', (e) => { if (!e.target.closest('.field')) closeLists(); });

/* ---------- live trips: load, keep fresh, remember ---------- */
// Weather models update about hourly, so a forecast older than 30 minutes (or from an earlier hour)
// is fetched again: every minute we check, and again whenever you come back to the app.
const STALE_MS = 30 * 60 * 1000;
const place = (p) => ({ lat: +p.lat, lon: +p.lon, label: p.label, ...(p.near ? { near: true } : {}) });
const windowOf = (w) => ({ tz: w.tz, hours: w.hours, times: w.times, points: w.points, windowStart: w.nowIndex, windowEnd: Math.min(w.hours.length - 1, w.nowIndex + 35) });
function renderNwsAlert() {
  const el = $('#nws-alert');
  if (!el) return;
  const list = state.live?.route.alerts || [];
  if (!list.length) { if (!el.hidden) { el.hidden = true; syncSheetHeight(); } return; }
  const line = (a) => `<b>${esc(a.event)}</b> ${esc(alertWhen(a, Date.now(), state.live.tz) || '')}`;
  const rest = list.slice(1);
  const open = !!state.alertsOpen && rest.length > 0;
  el.innerHTML = `<svg class="ico" aria-hidden="true"><use href="#i-alert"/></svg><span>${line(list[0])}${open ? rest.map((a) => `<span class="nws-row">${line(a)}</span>`).join('') : ''}</span>${rest.length ? `<button type="button" class="nws-more" aria-expanded="${open}">${open ? 'Less' : `${rest.length} more`}</button>` : ''}`;
  const late = el.hidden; el.hidden = false;
  syncSheetHeight();
  if (late && !mapTouched && !desktop.matches && !rideView.on && drawnSegs.length) fit(state.road || undefined, true); // the panel just got taller: keep the whole drive above it
}

$('#nws-alert').addEventListener('click', (e) => { if (!e.target.closest('.nws-more')) return; state.alertsOpen = !state.alertsOpen; renderNwsAlert(); $('.nws-more').focus({ preventScroll: true }); });

// Bridges come from a free server that is sometimes down. Say so in the plow list, and keep trying.
const BRIDGE_RETRY_MS = 3 * 60 * 1000;
async function findBridges(live) {
  const r = live.route;
  r.bridgesTried = Date.now(); r.bridgesBusy = true;
  const before = !!r.bridgesFailed;
  try {
    const found = await detectBridges(r.segments);
    found.forEach((n, i) => { r.segments[i].bridges = n; });
    r.bridgesFailed = false;
    if (!found.size && !before) return;
  } catch { r.bridgesFailed = true; if (before) return; } finally { r.bridgesBusy = false; }
  if (state.live !== live || live.route !== r) return;
  state.ranked = null;
  if (state.view === 'plow') { draw(); render(); }
}
// What road sensors along this drive are reading right now, next to what the forecast said for the same spot.
const mileOf = (d, s) => (state.leg ? d.route.miles - s.mile : s.mile); // on the way back the miles count from the other end
const sensorLine = (s) => [s.say, `${distUnit() === 'km' ? 'km' : 'mile'} ${Math.round(toUnit(mileOf(state.live, s)))}`, ago(s.at)].filter(Boolean).join(' · ');
async function findSensors(live) {
  const r = live.route; let list = [];
  try { list = await roadSensors(r.segments); } catch { if (r.sensors) return; }
  if (state.live !== live) return;
  r.sensors = list.filter((s) => plausible(s, live.points[r.segments[s.seg].point].air[live.windowStart]));
  if (live.route === r) renderSensors();
}
function findAlerts(live) {
  const r = live.route;
  fetchNwsAlerts(r.segments).then((alerts) => { r.alerts = alerts; if (state.live === live && live.route === r) renderNwsAlert(); }).catch(() => {});
}
// Everything we look up along the road you picked. Each is optional: the forecast never waits for it.
function alongTheWay(live) { live.route.asked = true; findBridges(live); findSensors(live); findAlerts(live); }
// They are readings from now, so they leave the map when you look at another hour.
let sensorsShown = null;
function sensorsNow() {
  const d = state.live; const list = d && state.view === 'commute' && state.hour === d.windowStart ? d.route.sensors || null : null;
  if (list === sensorsShown) return;
  sensorsShown = list; mapView.setSensors(list || []);
}
function renderSensors() {
  const d = state.live; const list = (state.view === 'commute' && d?.route.sensors) || [];
  sensorsNow();
  $('#sensors').hidden = !list.length;
  if (!list.length) return;
  const cold = list.filter((s) => s.f <= 32).length; const ice = list.filter((s) => s.key === 'ice').length;
  $('#sensors-sum').textContent = `${list.length === 1 ? '1 sensor' : `${list.length} sensors`} in the pavement on this drive. ${ice ? `${ice} report${ice === 1 ? 's' : ''} ice or snow now.` : cold ? `${cold} read${cold === 1 ? 's' : ''} below freezing now.` : 'All read above freezing now.'}`;
  const seen = state.allSensors ? list : [...list].sort((a, b) => (b.key === 'ice') - (a.key === 'ice') || a.f - b.f).slice(0, 4).sort((a, b) => a.mile - b.mile);
  const rows = state.leg ? [...seen].reverse() : seen;
  $('#sensor-list').innerHTML = rows.map((s) => {
    const seg = d.route.segments[s.seg]; const guess = surfaceAt(d.points[seg.point], d.windowStart);
    return `<li><span class="plate ${s.key === 'ice' ? 'ice' : s.f <= 32.5 && s.key === 'wet' ? 'cold' : ''}">${degrees(s.f)}</span><span><span class="row-name">${esc(shortRoad(seg.road))}</span><span class="row-sub">${sensorLine(s)}</span></span><span class="sensor-guess">${guess == null ? '' : `We said<b>${temp(guess)}</b>`}</span></li>`;
  }).join('') + (list.length > 4 ? `<li><button type="button" class="text-btn" id="sensors-more">${state.allSensors ? 'Show fewer' : `Show all ${list.length}`}</button></li>` : '');
}
$('#sensors').addEventListener('click', (e) => { if (!e.target.closest('#sensors-more')) return; state.allSensors = !state.allSensors; renderSensors(); $('#sensors-more').focus({ preventScroll: true }); });
async function loadTrip(a, b, onStep, { remember = true, via = null } = {}) {
  onStep?.('Finding the route…');
  const found = await routes(a, b);
  onStep?.('Checking the hourly forecast along the way…');
  const w = await forecast(found[0].segments, { others: found.slice(1) });
  const ways = found.map((r) => addArrivalOffsets({
    from: town(a), to: town(b), miles: r.miles, minutes: r.minutes, fast: r.fast,
    segments: r.segments.map((s) => ({ ...s, road: s.road.replace(/[<>"]/g, '') })), // names come from a public map: never let one be markup
  }));
  const live = { ...windowOf(w), ends: { a: place(a), b: place(b) }, routes: ways, route: ways[0], pick: 0, pair: null, fetched: w.fetched, failed: w.old };
  pairUp(live, via);
  state.live = live;
  state.hour = w.nowIndex;
  // Remembered on this device only, so a reload shows your drive with fresh weather.
  live.yours = remember;
  if (remember) {
    if (location.hash.includes('a=')) history.replaceState(null, '', location.pathname + location.search); // your own drive replaces a shared one
  }
  keepWay(live); alongTheWay(live);
}
// Which two ways to compare: the fastest, and whichever other one has the least ice over these hours (the quicker one if it's close).
// via: a point on the road someone picked before. If a way passes it, that way is the one you're on.
function pairUp(d, via) {
  if (d.routes.length < 2) return;
  let k = 0;
  if (via) { const gaps = d.routes.map((r) => milesOff(via, r.segments)); const best = gaps.indexOf(Math.min(...gaps)); if (best && gaps[best] < 0.5) k = best; }
  let other = k;
  if (!other) {
    const ice = d.routes.map((r) => { let x = 0; for (let h = d.windowStart; h <= d.windowEnd; h++) for (const s of r.segments) { const lv = scoreAt(d, s, h + s.off).level; x += lv === HIGH ? s.miles : lv === ELEVATED ? s.miles * 0.35 : 0; } return x; });
    other = 1; for (let n = 2; n < ice.length; n++) if (ice[n] < ice[other] * 0.85) other = n;
  }
  const [x, y] = [d.routes[0], d.routes[other]];
  const [sx, sy] = [sharedWith(x.segments, y.segments), sharedWith(y.segments, x.segments)];
  [x.name, y.name] = wayNames(x.segments, y.segments, sx, sy);
  x.own = ownStretch(x.segments, sx); y.own = ownStretch(y.segments, sy);
  if (!x.own || !y.own) return;
  d.pair = [0, other]; d.pick = k; d.route = d.routes[k];
}
// The way you picked goes along with the drive: on reload, in saved drives and in a shared link. It's kept as one point on that road.
function keepWay(d, chosen = false) {
  const { a, b } = d.ends; const p = d.pick ? stopOn(d.route) : null;
  d.ends = { a, b, ...(p ? { via: p.map((x) => +x.toFixed(4)) } : {}) };
  if (!d.yours) return;
  try {
    localStorage.setItem('fl:trip', JSON.stringify(d.ends));
    if (!chosen) return;
    const list = savedDrives(); const at = list.findIndex((t) => driveKey(t) === driveKey(d.ends));
    if (at >= 0) { list[at] = d.ends; localStorage.setItem('fl:saved', JSON.stringify(list)); }
  } catch {}
}
let updating = false;
const isStale = (L) => Date.now() - L.fetched > STALE_MS || new Date().getHours() !== new Date(L.fetched).getHours();
async function updateLive(force) {
  const L = state.live;
  if (!L || updating || rideView.on) return;
  updating = true; showFresh();
  try {
    const w = await forecast(L.routes[0].segments, { force, others: L.routes.slice(1) });
    const backIso = state.backHr == null ? null : L.hours[state.backHr]; const outIso = L.hours[state.out];
    const atNow = state.hour === L.windowStart;
    const iso = L.hours[state.hour];
    Object.assign(L, windowOf(w), { fetched: w.fetched, failed: w.old });
    L.routes.forEach((r) => backs.delete(r));
    findSensors(L); findAlerts(L); mapView.freeze.reload();
    const find = (t) => { const k = L.hours.indexOf(t); return k >= L.windowStart && k <= L.windowEnd ? k : L.windowStart; };
    state.out = find(outIso); if (backIso) state.backHr = find(backIso);
    // Stay on the hour you were looking at (or on "now" if that's where you were).
    const at = L.hours.indexOf(iso);
    state.hour = atNow || at < L.windowStart || at > L.windowEnd ? L.windowStart : at;
    refresh({ quiet: true });
  } catch { L.failed = true; findAlerts(L); } finally { updating = false; showFresh(); }
}
function ago(ms) {
  const m = Math.floor((Date.now() - ms) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.floor(m / 60)} hr ago`;
}
function showFresh() {
  const el = $('#fresh');
  const L = state.live;
  el.hidden = !L;
  if (el.hidden) { $('#stale').hidden = true; return; }
  el.lastElementChild.textContent = updating ? 'Updating…' : L.failed ? `From ${ago(L.fetched)} · Retry` : `Updated ${ago(L.fetched)}`;
  el.setAttribute('aria-label', updating ? 'Updating the forecast' : `Forecast updated ${ago(L.fetched)}. Update now`);
  const old = $('#stale'); const was = old.hidden; // an old forecast has to be said up top, not at the bottom
  old.hidden = !L.failed || updating;
  old.innerHTML = `This forecast is from ${ago(L.fetched)}. <b>Try again</b>`;
  if (was !== old.hidden) syncSheetHeight();
}
for (const id of ['#fresh', '#stale']) $(id).addEventListener('click', () => updateLive(true));
setInterval(() => {
  const L = state.live;
  const r = L?.route;
  if (r?.bridgesFailed && !r.bridgesBusy && !document.hidden && Date.now() - r.bridgesTried > BRIDGE_RETRY_MS) findBridges(L);
}, 60 * 1000);
setInterval(() => { if (state.live && !document.hidden && isStale(state.live)) updateLive(); else { showFresh(); if (state.live?.route.sensors && !document.hidden && !$('#sensors').contains(document.activeElement)) renderSensors(); } }, 60 * 1000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && state.live && isStale(state.live)) updateLive(); });

$('#trip').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = e.target.querySelector('.primary');
  const status = $('#status');
  status.classList.remove('err');
  // No guessing: a typed place must be chosen from the list. An empty "From" means your location.
  if (!picked.from && !$('#from').value.trim()) picked.from = { here: true, label: 'Your location' };
  for (const [field, what] of [['from', 'starting point'], ['to', 'destination']]) {
    if (picked[field]) continue;
    status.classList.add('err');
    status.textContent = $(`#${field}`).value.trim() ? `Pick your ${what} from the list.` : `Search for your ${what}.`;
    $(`#${field}`).focus();
    if ($(`#${field}`).value.trim().length >= 3) lookup(field);
    return;
  }
  btn.disabled = true;
  $('#trip').classList.add('busy');
  try {
    // Places picked from search get their coordinates here if the early lookup hasn't finished.
    const pin = async (x) => (x.key && x.lat == null ? Object.assign(x, await locate(x)) : x);
    const spot = async (x) => {
      if (!x.here) return pin(x);
      status.textContent = 'Finding your location…';
      const p = await myLocation();
      return { ...p, label: await reverse(p).catch(() => 'Your location'), near: true };
    };
    const a = await spot(picked.from); const b = await spot(picked.to); // either end can be where you are, after a swap
    await loadTrip(a, b, (msg) => { status.textContent = msg; });
    status.textContent = '';
    closeTrip();
    openLive();
  } catch (err) {
    status.classList.add('err');
    status.textContent = err.message;
  } finally {
    btn.disabled = false;
    $('#trip').classList.remove('busy');
  }
});

/* ---------- saved drives (on this device only) ---------- */
const MAX_SAVED = 6;
function savedDrives() { try { const x = JSON.parse(localStorage.getItem('fl:saved')); return Array.isArray(x) ? x : []; } catch { return []; } }
// The short name for a place. For "Your location" that's the town, never the street (older saved drives had both).
const town = (p) => { const parts = String(p.label || '').split(',').map((x) => x.trim()).filter(Boolean); return (p.near ? parts.at(-1) : parts[0]) || 'Your location'; };
const driveKey = (t) => [t.a, t.b].map((p) => `${(+p.lat).toFixed(3)},${(+p.lon).toFixed(3)}`).join('>');
function syncSaved() {
  const list = savedDrives();
  $('#saved').hidden = !list.length;
  $('#saved-list').innerHTML = list.map((t, k) => `<li><button type="button" class="saved-go" data-k="${k}">${icon('i-star-on')}<span>${esc(town(t.a))} to ${esc(town(t.b))}</span></button><button type="button" class="icon-btn" data-drop="${k}" aria-label="Remove ${esc(town(t.a))} to ${esc(town(t.b))}">${icon('i-close')}</button></li>`).join('');
  $('#saved-empty').innerHTML = list.map((t, k) => `<li><button type="button" class="saved-go" data-k="${k}">${icon('i-star-on')}<span>${esc(town(t.a))} to ${esc(town(t.b))}</span></button></li>`).join('');
  const ends = state.live?.ends;
  const on = !!ends && list.some((t) => driveKey(t) === driveKey(ends));
  $('#more').hidden = !ends;
  $('#save').setAttribute('aria-pressed', String(on));
  $('#save').innerHTML = `${icon(on ? 'i-star-on' : 'i-star')}${on ? 'Saved' : 'Save'}`;
}
$('#save').addEventListener('click', () => {
  const ends = state.live?.ends; if (!ends) return;
  const list = savedDrives(); const rest = list.filter((t) => driveKey(t) !== driveKey(ends));
  const adding = rest.length === list.length;
  try { localStorage.setItem('fl:saved', JSON.stringify(adding ? [ends, ...rest].slice(0, MAX_SAVED) : rest)); } catch {}
  syncSaved();
  toast(adding ? 'Saved on this device. Find it under search.' : 'Removed from saved drives.');
});
for (const id of ['#saved-list', '#saved-empty']) $(id).addEventListener('click', async (e) => {
  const drop = e.target.closest('[data-drop]');
  if (drop) { const list = savedDrives(); list.splice(+drop.dataset.drop, 1); try { localStorage.setItem('fl:saved', JSON.stringify(list)); } catch {} syncSaved(); return; }
  const t = savedDrives()[+(e.target.closest('.saved-go')?.dataset.k ?? -1)];
  if (!t || $('#trip').classList.contains('busy')) return;
  if (id === '#saved-empty') openTrip(); // progress and errors show in the search card
  const status = $('#status'); status.classList.remove('err');
  $('#trip').classList.add('busy');
  try {
    await loadTrip(t.a, t.b, (m) => { status.textContent = m; }, { via: t.via });
    status.textContent = ''; closeTrip(); openLive();
  } catch (err) { status.classList.add('err'); status.textContent = err.message; } finally { $('#trip').classList.remove('busy'); }
});
let toastTimer = 0;
function toast(text) {
  const el = $('#toast');
  el.textContent = text; el.hidden = false; enter(el, { y: 8 });
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.hidden = true; }, Math.max(3200, text.length * 75)); // long enough to read
}

/* ---------- share: a link that opens this drive with a fresh forecast ---------- */
// The places go after the # so they are never sent to the site's server, only to whoever gets the link.
// "Your location" is rounded to about a mile, so a link never gives away a front door.
function shareLink() {
  const { a, b } = state.live.ends; const d = state.live;
  const pt = (p) => { const n = p.near ? 2 : 4; return [(+p.lat).toFixed(n), (+p.lon).toFixed(n), town(p)].join(','); };
  const q = new URLSearchParams({ a: pt(a), b: pt(b), t: d.hours[state.out] });
  if (state.backHr != null) q.set('r', d.hours[state.backHr]);
  if (d.ends.via) q.set('v', d.ends.via.map((x) => x.toFixed(3)).join(','));
  return `${location.origin}${location.pathname}#${q}`;
}
function shareText() {
  const d = state.live; const r = d.route;
  const say1 = (h, name) => { const lv = worst(d, name === 'back' ? backOf(r) : r, h); return `${shortWhen(d.hours[h])}: ${lvlWord(lv).toLowerCase()}`; };
  return `${r.from} to ${r.to}${d.pick ? ` on ${r.name}` : ''}, ${say1(state.out)}${state.backHr == null ? '' : `. Back ${say1(state.backHr, 'back')}`}`;
}
$('#share').addEventListener('click', () => {
  if (!state.live?.ends) return;
  $('#share-text').textContent = shareText();
  $('#share-note').textContent = state.live.ends.a.near || state.live.ends.b.near
    ? 'The link shows both places. Your location is rounded to about a mile.' : 'Anyone with the link can see both places.';
  $('#share-go').textContent = navigator.share ? 'Send link' : 'Copy link';
  $('#share-box').showModal();
});
$('#share-go').addEventListener('click', async () => {
  const url = shareLink(); const text = shareText();
  try {
    if (navigator.share) await navigator.share({ title: 'FreezeLine', text, url });
    else { await navigator.clipboard.writeText(`${text}\n${url}`); toast('Link copied.'); }
    $('#share-box').close();
  } catch (e) {
    if (e.name === 'AbortError') return; // they closed the share menu
    $('#share-note').textContent = 'Couldn’t copy it. Press and hold to copy: '; const s = document.createElement('span'); s.className = 'share-url'; s.textContent = url; $('#share-note').append(s);
  }
});
// Reads a shared link. Anything malformed is ignored, never guessed.
function sharedDrive() {
  const q = new URLSearchParams(location.hash.slice(1));
  const pt = (v) => { const m = /^(-?\d{1,2}(?:\.\d+)?),(-?\d{1,3}(?:\.\d+)?),(.{1,80})$/.exec(v || ''); return m && Math.abs(m[1]) <= 90 && Math.abs(m[2]) <= 180 ? { lat: +m[1], lon: +m[2], label: m[3] } : null; };
  const a = pt(q.get('a')); const b = pt(q.get('b'));
  const v = /^(-?\d{1,2}(?:\.\d+)?),(-?\d{1,3}(?:\.\d+)?)$/.exec(q.get('v') || '');
  return a && b ? { a, b, t: q.get('t'), r: q.get('r'), via: v && [+v[1], +v[2]] } : null;
}
function applyTimes(s) {
  const d = state.live; const find = (t) => { const k = d.hours.indexOf(t); return k >= d.windowStart && k <= d.windowEnd ? k : -1; };
  const out = find(s.t); const back = find(s.r);
  if (out >= 0) state.hour = state.out = out;
  if (back > state.out) state.backHr = back;
  if (s.t && out < 0) toast('That time has passed, so this shows leaving now.');
}

/* ---------- drive it: your own drive in 3D, each road as it will be when you reach it ---------- */
const rideUI = $('#ride-ui');
const rideView = createRide({ mapView, canvas: $('#sky'), still: reduceMotion });
function ride() {
  waving = false;
  const d = ds();
  if (!d || !drawnSegs.length || sheet.dataset.mode || state.view !== 'commute' || rideView.on) return; // nothing to drive until the route is on the map
  closeTrip(); state.road = null; render();
  mapView.paint(shown = colorsAt(state.hour), null);
  const r = rt(d); const i0 = state.hour; const segs = drawnSegs; const scores = segs.map((s) => score(d, s, i0));
  const end = d.hours.length - 1; const hourAt = (f) => Math.min(end, i0 + (r.minutes / 60) * f);
  // The bar under the numbers is the whole drive: slide along it to any spot.
  $('#ride-bar').style.background = stripOf(segs, scores, r.miles);
  $('#ride-a').innerHTML = `<b>${clockAt(i0).split(' · ')[0]}</b> ${esc(r.from)}`;
  $('#ride-b').innerHTML = `<b>${arriveText(d, i0)}</b> ${esc(r.to)}`;
  document.body.classList.add('ride'); rideUI.hidden = false;
  document.documentElement.style.setProperty('--ride-h', `${Math.round($('.ride-card').offsetHeight)}px`);
  enter($('.ride-card'), { y: 40, dur: 520, delay: 120 });
  for (const el of document.querySelectorAll('.top, .fabs, .sheet')) el.inert = true;
  $('#ride-play').focus({ preventScroll: true });
  let wasIcy = false;
  rideView.open({
    segs, levels: scores.map((v) => v.level), cover: () => $('.ride-card').offsetHeight + 20,
    sky: (f, k) => {
      const t = hourAt(f); const h = Math.floor(t); const P = d.points[segs[k].point];
      mapView.freeze.setTime(d.times[h] + (t - h) * 3600, false);
      return { code: P.code[h] ?? 0, precip: P.precip[h] ?? 0, sun: sunHeight(d.times[h] + (t - h) * 3600, segs[k].mid[0], segs[k].mid[1]) };
    },
    onPlay: (on) => { $('#ride-play').innerHTML = icon(on ? 'i-pause' : 'i-play'); $('#ride-play').setAttribute('aria-label', on ? 'Pause' : 'Play'); },
    onFrame: (f, k, dark, playing) => {
      const sc = scores[k]; const s = segs[k];
      rideUI.classList.toggle('night', dark > 0.5);
      const set = (id, v) => { const n = $(id); if (n.textContent !== v) n.textContent = v; };
      const there = f >= 0.999;
      set('#ride-temp', temp(sc.surface)); set('#ride-road', there ? r.to : shortRoad(s.road, 15)); set('#ride-say', say(sc));
      set('#ride-clock', clockAt(hourAt(f)).split(' · ')[0]); set('#ride-mi', `${dist(f * r.miles)} ${distUnit()}`);
      rideUI.dataset.lv = sc.level;
      $('#ride-thumb').style.left = `${(f * 100).toFixed(2)}%`;
      const range = $('#ride-range');
      if (Math.abs(range.value / 1000 - f) > 0.0005) range.value = Math.round(f * 1000);
      range.setAttribute('aria-valuetext', `${dist(f * r.miles)} ${distWord(f * r.miles)} in, ${shortRoad(s.road)}, ${lvlWord(sc.level)}`);
      if (playing && sc.level === HIGH && !wasIcy) navigator.vibrate?.(35); // a small bump as you reach ice, on phones that can
      wasIcy = sc.level === HIGH;
    },
    onClose: () => {
      document.body.classList.remove('ride'); rideUI.hidden = true; rideUI.classList.remove('night');
      for (const el of document.querySelectorAll('.top, .fabs, .sheet')) el.inert = false;
      mapView.setTone(theme() === 'dark' ? 1 : 0);
      setSheet('peek'); render();
      setTimeout(() => mapView.fit(bothSegs(), padding(), !reduceMotion, 1500), 0);
      $('#ride').focus({ preventScroll: true });
    },
  });
}
// Long names give way to the number on the signs: "New York State Thruway (I-90)" is "I-90".
function shortRoad(nm, max = 20) { const ref = nm.match(/\(([^)/]*)[^)]*\)\s*$/)?.[1]?.trim(); const base = nm.replace(/\s*\([^)]*\)\s*$/, ''); return base.length > max && ref ? ref : base; }
$('#ride').addEventListener('click', ride);
$('#ride-stop').addEventListener('click', () => rideView.close());
$('#ride-play').addEventListener('click', () => rideView.toggle());
$('#ride-range').addEventListener('input', (e) => rideView.seek(e.target.value / 1000));
addEventListener('keydown', (e) => { if (e.key === 'Escape') rideView.close(); });

$('#settings').addEventListener('toggle', () => { if ($('#settings').open) $('#settings').scrollIntoView({ block: 'nearest', behavior: reduceMotion ? 'auto' : 'smooth' }); });
$('#about-link').addEventListener('click', (e) => { e.preventDefault(); $('#about').showModal(); $('#about').scrollTop = 0; });
$('#privacy-link').addEventListener('click', (e) => { e.preventDefault(); $('#about').showModal(); $('#safety').scrollIntoView({ block: 'start' }); });
const drivesKept = () => { try { return Object.keys(localStorage).filter((k) => /^fl:(trip|saved|grids|wx|route|bridges)/.test(k)); } catch { return []; } };
function syncForget() {
  const has = drivesKept().length > 0;
  $('#forget').disabled = !has;
  $('#forget').textContent = has ? 'Forget my drives' : 'No drives saved on this device';
}
$('#about').addEventListener('toggle', syncForget);
$('#forget').addEventListener('click', () => { drivesKept().forEach((k) => localStorage.removeItem(k)); syncForget(); syncSaved(); });

/* ---------- no drive yet: a map of the country, or of where you are if you already allowed location ---------- */
function startEmpty() {
  const map = mapView.map;
  // North America in the part of the screen the panel leaves free. The globe turns to face you, once; the line loads while it does.
  const wide = desktop.matches; const zoom = wide ? 3.5 : 2.45; const perDeg = (512 * 2 ** zoom) / 360;
  const home = wide ? { center: [-97 - 200 / perDeg, 34], zoom, pitch: 30 }
    : { center: [-97, 42 - (($('#sheet').getBoundingClientRect().height || 360) / 2) / perDeg], zoom, pitch: 0 };
  onGlobe = true; mapView.useGlobe();
  map.jumpTo(reduceMotion ? home : { ...home, center: [home.center[0] - 40, home.center[1] - 10], zoom: zoom - 0.7 });
  if (!reduceMotion) map.easeTo({ ...home, duration: 2600, easing: (x) => 1 - Math.pow(1 - x, 4) });
  startLine();
}

// The live freeze line over the whole map: plays the next 36 hours once, then it's yours to slide.
const LINE_HOURS = 36; let lineRaf = 0; let lineBusy = false;
const lineBase = () => Math.floor(Date.now() / 3600000) * 3600;
function showLineAt(h, glide = true) {
  const t = lineBase() + h * 3600; mapView.freeze.setTime(t, glide);
  const dt = new Date(t * 1000); const name = new Intl.DateTimeFormat('en-US', { weekday: 'short', hour: 'numeric' }).format(dt).replace(',', '');
  $('#line-when').textContent = h < 0.5 ? 'Right now' : name;
  $('#line-range').value = h; $('#line-range').setAttribute('aria-valuetext', h < 0.5 ? 'Right now' : name);
}
// The player only works once there is a line to play.
let lineSaid;
function lineStatus(s = lineSaid) {
  lineSaid = s;
  const box = $('.line-box'); const have = !!mapView?.freeze.grid; const here = have && mapView.freeze.here;
  box.dataset.ready = String(have);
  const full = 'The free weather service is at its limit for your internet connection. Trying again later.';
  const say = here ? `Blue is where roads are below ${freezing()}`
    : s === 'limit' ? full : have ? (s === 'error' ? 'No line for this part of the map yet. Trying again soon.' : 'Loading the line for this part of the map…')
      : s === 'error' ? "The live freeze line isn't loading. Trying again soon." : 'Loading the live freeze line…';
  if ($('#line-note').textContent !== say) $('#line-note').textContent = say; // read aloud only when it changes
  $('#line-play').disabled = $('#line-range').disabled = !have;
}
function stopLine() { cancelAnimationFrame(lineRaf); lineBusy = false; $('#line-play').innerHTML = icon('i-play'); $('#line-play').setAttribute('aria-label', 'Play the next 36 hours'); }
function playLine() {
  let h = +$('#line-range').value; if (h >= LINE_HOURS - 0.1) h = 0;
  let last = performance.now(); lineBusy = true; $('#line-play').innerHTML = icon('i-pause'); $('#line-play').setAttribute('aria-label', 'Pause');
  const step = (now) => { h = Math.min(LINE_HOURS, h + (now - last) / 420); last = now; showLineAt(h, false); if (h >= LINE_HOURS) { stopLine(); return; } lineRaf = requestAnimationFrame(step); };
  lineRaf = requestAnimationFrame(step);
}
function startLine() {
  setLine(true); showLineAt(0, false); // the home screen is the line, even if it's off for drives
  lineStatus();
  if (reduceMotion) return;
  const wait = setInterval(() => { if (state.live) { clearInterval(wait); return; } if (mapView.freeze.grid) { clearInterval(wait); setTimeout(() => { if (!state.live && !lineBusy && +$('#line-range').value === 0) playLine(); }, 900); } }, 300);
}
$('#line-play').addEventListener('click', () => (lineBusy ? stopLine() : playLine()));
$('#line-range').addEventListener('keydown', (e) => { // arrows move a whole hour
  const by = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key]; if (!by) return;
  e.preventDefault(); stopLine(); showLineAt(Math.max(0, Math.min(LINE_HOURS, Math.round(+$('#line-range').value) + by)));
});
$('#line-range').addEventListener('input', (e) => { stopLine(); showLineAt(+e.target.value); });

let quietDraw = false;
function refresh({ quiet = false } = {}) {
  quietDraw = quiet;
  const d = ds();
  note();
  renderNwsAlert();
  $('#empty').hidden = !!d;
  syncSaved(); renderSensors();
  if (!d) { sheet.dataset.mode = 'empty'; setSheet(false); drawnSegs = []; otherSegs = []; drawnKey = ''; mapView.setRoute([], false); return; }
  delete sheet.dataset.mode;
  state.ranked = null;
  state.hour = Math.min(d.windowEnd, Math.max(d.windowStart, state.hour));
  buildBars();
  draw();
  render();
}
addEventListener('resize', () => { if (rideView.on) return; syncSheetHeight(); fit(state.road || undefined); });

/* ---------- °F and miles, or °C and km ---------- */
function syncUnits() {
  document.querySelectorAll('[data-units]').forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.units === units())));
  document.querySelectorAll('[data-freezing]').forEach((el) => { el.textContent = freezing(); });
  document.querySelectorAll('[data-gap]').forEach((el) => { el.textContent = units() === 'metric' ? `${(el.dataset.gap / 1.8).toFixed(1)}°C` : `${(+el.dataset.gap).toFixed(1)}°F`; }); // a difference between two temperatures
}
document.querySelectorAll('[data-units]').forEach((b) => b.addEventListener('click', () => {
  if (b.dataset.units === units()) return;
  setUnits(b.dataset.units); try { localStorage.setItem('fl:units', units()); } catch {}
  syncUnits(); mapView.freeze.retag(); lineStatus();
  if (ds()) { sensorsShown = null; renderSensors(); render(); }
}));
syncUnits();

/* ---------- light / dark (light by default; dark only when the user picks it) ---------- */
function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  COLORS = PALETTE[t];
  document.querySelector('meta[name=theme-color]').content = t === 'dark' ? '#202124' : '#ffffff';
  setPressed('[data-tone]', (b) => b.dataset.tone === t);
  mapView.setTheme(t);
  if (ds()) { buildBars(); render(); }
}
document.querySelectorAll('[data-tone]').forEach((b) => b.addEventListener('click', () => {
  if (b.dataset.tone === theme()) return;
  try { localStorage.setItem('fl:theme', b.dataset.tone); } catch {}
  applyTheme(b.dataset.tone);
}));
applyTheme(theme());
const syncZoom = () => mapView.showZoom(desktop.matches);
// The side panel sits just below the search area, whatever its height (closed bar, open form, suggestions).
new ResizeObserver(() => {
  document.documentElement.style.setProperty('--top-h', `${Math.round($('.top').getBoundingClientRect().bottom)}px`);
}).observe($('.top'));
desktop.addEventListener('change', syncZoom);

/* ---------- boot ---------- */
async function boot() {
  const q = new URLSearchParams(location.search);
  if (q.get('theme') === 'dark' || q.get('theme') === 'light') applyTheme(q.get('theme'));
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem('fl:trip')); } catch {}
  const shared = sharedDrive();
  const drive = shared || (saved?.a && saved?.b ? saved : null);
  syncZoom();
  if (!drive) { mapView.useGlobe(); await mapView.ready; refresh(); startEmpty(); return; }
  // A drive someone sent you, or your last one, with the forecast as it is now. A sent drive never replaces your own.
  // The forecast loads while the map does, not after it.
  sheet.dataset.mode = 'loading';
  $('#pill-text').innerHTML = `<b>${esc(town(drive.a))}</b> to <b>${esc(town(drive.b))}</b>`;
  const [w, e] = [+drive.a.lon, +drive.b.lon]; const [n, so] = [+drive.a.lat, +drive.b.lat];
  setVerdict(UNKNOWN, 'Getting the latest forecast…', shared ? 'For the drive you were sent' : 'For your last drive');
  syncSheetHeight();
  try { mapView.map.fitBounds([[Math.min(w, e), Math.min(n, so)], [Math.max(w, e), Math.max(n, so)]], { padding: padding(), maxZoom: 13, animate: false }); } catch {}
  try {
    await Promise.all([loadTrip(drive.a, drive.b, null, { remember: !shared, via: drive.via }), mapView.ready]);
    openLive(shared);
  } catch (err) { refresh(); startEmpty(); toast(err.message); }
}
addEventListener('hashchange', () => { if (sharedDrive()) location.reload(); });
boot().catch((e) => setVerdict(UNKNOWN, 'Couldn’t load the map', e.message));
// Works without a signal: the app and your last forecast open offline.
if ('serviceWorker' in navigator && !/^(localhost|127\.)/.test(location.hostname)) addEventListener('load', () => navigator.serviceWorker.register('sw.js').catch(() => {}));
