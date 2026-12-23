import { scoreHour, HIGH, ELEVATED, UNKNOWN, cToF } from './risk.js';
import { suggest, searchAddress, locate, route, forecast, reverse, detectBridges, fetchNwsAlerts } from './live.js';
import { isBridgeName } from './geo.js';
import { alertWhen } from './alerts.js';
import { createMap } from './map.js';

const $ = (s) => document.querySelector(s);
const PALETTE = { light: ['#1e8e3e', '#e8710a', '#d93025'], dark: ['#34a853', '#f29436', '#f2564a'] };
const UNKNOWN_COLOR = { light: '#8b9097', dark: '#7c828a' };
const theme = () => document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light';
let COLORS = PALETTE[theme()];
const lvlColor = (l) => (l < 0 ? UNKNOWN_COLOR[theme()] : COLORS[l]);
const lvlCls = (l) => (l < 0 ? 't-na' : `t${l}`);
const WORDS = ['Low ice risk', 'Watch for ice', 'Ice likely'];
const LEVEL_WORDS = ['Low', 'Watch for ice', 'Ice likely'];
const ICONS = ['i-car', 'i-snow', 'i-alert'];
const lvlWord = (l) => (l < 0 ? 'No forecast data' : WORDS[l]);
const lvlShort = (l) => (l < 0 ? 'No data' : LEVEL_WORDS[l]);
const lvlIcon = (l) => (l < 0 ? 'i-history' : ICONS[l]);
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

const state = {
  view: 'commute', // 'commute' | 'plow'
  source: 'replay', // 'replay' | 'live'
  replay: null,
  live: null,
  hour: 0,
  leg: 0, // 0 = there, 1 = the drive back
  out: 0, // hour you leave
  backHr: null, // hour you drive back, once added
  road: null,
  playing: null,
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
const mi = (m) => (m >= 9.95 ? m.toFixed(0) : m.toFixed(1));
const degF = (c) => (c == null ? '–' : `${Math.round(cToF(c))}°F`);
const icon = (id) => `<svg class="ico"><use href="#${id}"/></svg>`;

/* ---------- data helpers ---------- */
const ds = () => (state.source === 'replay' ? state.replay : state.live);
// Plain words for each risk reason (keyed by risk.js "short"), for the road rows and map popups.
const PLAIN = {
  'Freezing rain': 'Freezing rain',
  'Flash freeze': 'Wet road freezing fast',
  'Snow on frozen road': 'Snow on a frozen road',
  'Wet frozen road': 'Rain on a frozen road',
  'Wet, near freezing': 'Wet and near freezing',
  Refreeze: 'Melted snow refreezing',
  'Leftover snow or ice': 'Snow or ice from earlier',
  'Frost likely': 'Frost on the road',
  'Frozen but dry': 'Cold but dry',
  'Above freezing': 'Above freezing',
  'No data': 'No forecast',
};
const say = (r) => PLAIN[r.short] || r.short;
// What this stretch's own forecast says around the time you reach it.
const SNOWY = new Set([71, 73, 75, 77, 85, 86]); const ICY = new Set([56, 57, 66, 67]);
const kindOf = (code) => (ICY.has(code) ? 'Freezing rain' : SNOWY.has(code) ? 'Snow' : 'Rain');
function roadFacts(d, seg, i, lvl) {
  const P = d.points[seg.point]; const last = d.hours.length - 1;
  const at = Math.min(i + (seg.off || 0), last);
  const lv = (h) => scoreHour(P, h).level;
  const surf = (h) => Math.min(P.air[h], P.soil[h]);
  let wet = -1; // last hour with rain or snow, up to a day back
  for (let h = at; h >= Math.max(0, at - 24); h--) if ((P.precip[h] || 0) >= 0.1) { wet = h; break; }
  let wetStart = wet;
  while (wetStart > 0 && wetStart > at - 24 && (P.precip[wetStart - 1] || 0) >= 0.1) wetStart--;
  const runs = []; // what fell, oldest first: rain, then freezing rain, then snow are separate
  for (let h = wetStart; wet >= 0 && h <= wet; h++) {
    const k = kindOf(P.code[h]); const r = runs.at(-1);
    if (r && r.kind === k) r.end = h; else runs.push({ start: h, end: h, kind: k, onFrozen: surf(h) <= 0 });
  }
  let froze = -1; // when the road dropped below 32°F, if it did in the last day
  for (let h = at; h > Math.max(0, at - 24); h--) if (surf(h) <= 0 && surf(h - 1) > 0) { froze = h; break; }
  let clears = -1;
  if (lvl) for (let h = at + 1; h <= last; h++) if (lv(h) < lvl) { clears = h; break; }
  return { at, wet, kind: wet < 0 ? null : kindOf(P.code[wet]), runs: runs.slice(-2), froze, clears, after: clears >= 0 ? lv(clears) : null, surface: surf(at) };
}
const hr = (d, h) => clock(d.hours[h]);
// A time on another day says which day: "Thu 9 PM". Live, that's any day but today; in the replay, any day but the one on screen.
const when = (d, h) => {
  const ref = d.hours[state.source === 'live' ? d.windowStart : state.hour];
  return d.hours[h].slice(0, 10) === ref.slice(0, 10) ? hr(d, h) : `${day(d.hours[h]).slice(0, 3)} ${hr(d, h)}`;
};
// The tapped road's own timeline: what happened, in order, with your pass at its real time.
function detailHTML(d, seg, i, lvl) {
  if (lvl < 0) return '<p class="rd-line">No forecast data for this hour. Check your state 511 report.</p>';
  const f = roadFacts(d, seg, i, lvl);
  if (!lvl) return `<p class="rd-line">You pass at ${when(d, f.at)} · road <b>${degF(f.surface)}</b>, ${f.surface > 0 ? 'above freezing' : 'cold but dry'}</p>`;
  const dayOf = (h) => d.hours[h].slice(0, 10);
  const tag = (h, label) => (dayOf(h) === dayOf(f.at) ? label : `${day(d.hours[h]).split(' ')[0]} ${label}`); // "Fri 11 PM"
  const ev = []; // [hour, order when tied, class, text]
  if (f.froze >= 0 && f.froze <= f.at) ev.push([f.froze, 0, '', 'Road drops below freezing']);
  for (const r of f.runs) {
    const what = r.kind === 'Freezing rain' ? 'Freezing rain coats the road' : r.onFrozen ? `${r.kind} lands on the frozen road` : `${r.kind} wets the road`;
    const text = r.end === f.at ? `${r.kind} starts` : r.end - r.start < 2 ? what : `${what} until ${tag(r.end, hr(d, r.end))}`; // short spells: just when
    ev.push([r.start, 1, '', text]);
  }
  const falling = f.wet === f.at ? `${{ Snow: 'snowing', Rain: 'raining', 'Freezing rain': 'freezing rain' }[f.kind]}, ` : '';
  ev.push([f.at, 2, `you t${lvl}`, `You pass · road ${degF(f.surface)}, ${falling}${lvl === HIGH ? 'icy' : 'slick spots'}`]);
  if (f.clears >= 0) ev.push([f.clears, 3, 'end', f.after === 0 ? 'Ice risk ends' : 'Ice eases, still watch for ice']);
  else ev.push([Infinity, 3, 'end', lvl === HIGH ? 'Still icy when the forecast ends' : 'Still slick when the forecast ends']);
  ev.sort((x, y) => x[0] - y[0] || x[1] - y[1]);
  const labels = ev.map(([h]) => (h === Infinity ? 'Later' : tag(h, hr(d, h))));
  const wide = labels.some((l) => /^[A-Z][a-z]{2} /.test(l)); // a weekday needs a wider time column
  return `<ol class="rd-plan${wide ? ' wide' : ''}">${ev.map(([, , cls, text], k) => `<li class="${cls}"><span class="rd-time">${labels[k]}</span><span class="rd-dot"></span><span>${text}</span></li>`).join('')}</ol>`;
}
// Drivers see each stretch at the hour they reach it; plow crews see the road at clock hour h (no travel offset).
const scoreAt = (d, seg, h) => scoreHour(d.points[seg.point], Math.min(h, d.hours.length - 1));
const score = (d, seg, h) => (state.view === 'plow' ? scoreAt(d, seg, h) : scoreAt(d, seg, h + (seg.off || 0)));
function addArrivalOffsets(route) {
  for (const s of route.segments) s.off = Math.floor(((s.startMi / route.miles) * route.minutes) / 60);
  return route;
}

// The drive home: the same roads the other way, each scored at the hour you'd reach it going back.
function backOf(d) {
  if (d.back) return d.back;
  let at = 0;
  const segments = [...d.route.segments].reverse().map((s) => { const x = { ...s, coords: [...s.coords].reverse(), startMi: at }; at += s.miles; return x; });
  d.back = addArrivalOffsets({ ...d.route, from: d.route.to, to: d.route.from, segments });
  return d.back;
}
const rt = (d) => (state.leg && state.view === 'commute' ? backOf(d) : d.route);
const driveHours = (d) => Math.max(1, Math.ceil(d.route.minutes / 60));
// The worst risk anywhere on a drive that leaves at hour h.
function worst(d, r, h) {
  let lv = UNKNOWN;
  for (const s of r.segments) lv = Math.max(lv, scoreAt(d, s, h + (s.off || 0)).level);
  return lv;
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
  if (d.corridors) return d.corridors;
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
const mapView = createMap('map', {
  theme: theme(),
  onSegmentClick: (seg) => selectRoad(seg.road),
  tooltip: (seg) => {
    const r = score(ds(), seg, state.hour);
    return `<b>${seg.road}</b><br><span class="${lvlCls(r.level)}">${lvlWord(r.level)}</span>${r.surface == null ? '' : ` · road ${degF(r.surface)}`}<br>${say(r)}`;
  },
});
window.__freezeline = { map: mapView.map, state }; // for debugging in the console
let drawnSegs = [];

// A new route (or switching drivers / plow crews) draws itself in and the camera glides to it.
// Re-drawing the same route (theme switch, refresh) stays put.
let drawnKey = '';
function draw() {
  const d = ds();
  drawnSegs = d ? activeSegments(d) : [];
  mapView.setRoute(drawnSegs, state.view === 'commute');
  cancelAnimationFrame(tweenRaf); shown = null;
  const key = drawnSegs.length ? `${state.view}|${drawnSegs[0].coords[0]}|${drawnSegs.at(-1).coords.at(-1)}|${drawnSegs.length}` : '';
  const isNew = key && key !== drawnKey;
  const first = !drawnKey;
  drawnKey = key;
  if (!(quietDraw && !isNew)) fit(undefined, isNew && !first);
  if (isNew && !reduceMotion) mapView.reveal(first ? 1400 : 1100);
  if (isNew) { growBars(); rowsEnter = true; }
}
// New route: the hour bars rise from the baseline, left to right, like the forecast filling in.
function growBars() {
  if (reduceMotion) return;
  if (state.view === 'commute') { $('#grid').animate([{ clipPath: 'inset(0 100% 0 0)' }, { clipPath: 'inset(0 0 0 0)' }], { duration: 900, delay: 120, easing: EASE, fill: 'backwards' }); return; }
  const bars = [...$('#bars').children];
  const gap = Math.min(14, 420 / bars.length);
  bars.forEach((b, k) => b.animate([{ transform: 'scaleY(0)' }, { transform: 'scaleY(1)' }], { duration: 520, delay: 120 + k * gap, easing: EASE, fill: 'backwards' }));
}
let rowsEnter = false;
function animateRows() {
  if (!rowsEnter) return;
  rowsEnter = false;
  [...$('#rows').children].slice(0, 10).forEach((li, k) => enter(li, { y: 10, dur: 360, delay: 160 + k * 40 }));
}

function padding() {
  if (document.body.classList.contains('story')) {
    const live = $('.story-live'); const card = $('.story-card');
    const top = live.offsetTop + live.offsetHeight + 24;
    if (desktop.matches) return { top: 60, left: card.offsetLeft + card.offsetWidth + 60, right: 80, bottom: 60 };
    return { top, left: 40, right: 40, bottom: card.offsetHeight + 28 };
  }
  if (document.body.classList.contains('onb')) {
    const live = $('#ob-live');
    // Measure the layout boxes, not the on-screen ones: the panel may still be sliding in.
    const panel = $('#onboard');
    const top = live.offsetTop + live.offsetHeight + 24;
    if (desktop.matches) return { top: 60, left: panel.offsetLeft + panel.offsetWidth + 60, right: 80, bottom: 60 };
    return { top, left: 40, right: 40, bottom: panel.offsetHeight + 28 };
  }
  const top = (document.body.classList.contains('ride') ? $('#ride-live') : $('.top')).getBoundingClientRect().bottom + 16;
  if (desktop.matches) return { top: 60, left: 450, right: 80, bottom: 60 };
  // Use the height the sheet is heading to, not its height mid-animation.
  const target = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sheet-h'));
  const sheetH = sheet.dataset.mode !== 'empty' && target > 0 ? target : innerHeight - $('#sheet').getBoundingClientRect().top;
  return { top, left: 44, right: 76, bottom: sheetH + 20 }; // clear of the round map buttons
}

function fit(onlyRoad, animate = false) {
  const pick = drawnSegs.filter((s) => !onlyRoad || s.road === onlyRoad);
  setTimeout(() => mapView.fit(pick, padding(), animate && !reduceMotion), 0);
}

/* ---------- render ---------- */
function render() {
  const d = ds();
  if (!d) return;
  const i = state.hour;
  const iso = d.hours[i];
  $('#hour').setAttribute('aria-valuetext', `${clock(iso)}, ${day(iso)}`);
  $('#hour').setAttribute('aria-label', state.view === 'commute' ? 'Departure time' : 'Time');
  renderLegs(d);

  if (!state.playing) { paintTo(drawnSegs.map((s) => lvlColor(score(d, s, i).level))); placePlayhead(i, true); }
  [...$('#bars').children].forEach((b, k) => b.classList.toggle('on', k === i - d.windowStart));
  if (state.view === 'commute') renderDrive(d, i); else renderPlow(d, i);
  animateRows();
  syncSheetHeight();
}

// Leave and drive back: each says its time and its risk. The picked one drives the chart, the map and the answer.
const shortWhen = (iso) => `${day(iso).slice(0, 3)} ${clock(iso)}`;
const whenEl = () => $(state.leg ? '#when-back' : '#when');
function renderLegs(d) {
  const drive = state.view === 'commute';
  if (state.leg) state.backHr = state.hour; else state.out = state.hour;
  if (!state.leg && state.backHr != null) state.backHr = Math.min(d.windowEnd, Math.max(state.backHr, state.out + driveHours(d)));
  $('#legs').dataset.one = String(!drive);
  document.querySelectorAll('.leg').forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.leg === state.leg)));
  $('#leave-label').textContent = drive ? 'Leave' : 'Time';
  $('#when').textContent = shortWhen(d.hours[drive ? state.out : state.hour]);
  $('#when-back').textContent = state.backHr == null ? 'Add a time' : shortWhen(d.hours[state.backHr]);
  const tag = (el, lv) => { el.className = `leg-risk ${lvlCls(lv)}`; el.innerHTML = `<i style="background:${lvlColor(lv)}"></i>${lvlShort(lv)}`; };
  if (drive) tag($('#risk-out'), worst(d, d.route, state.out)); else $('#risk-out').innerHTML = '';
  if (drive && state.backHr != null) tag($('#risk-back'), worst(d, backOf(d), state.backHr)); else { $('#risk-back').className = 'leg-risk'; $('#risk-back').textContent = 'Check the way home'; }
}
function pickLeg(leg) {
  const d = ds();
  if (!d || leg === state.leg) return;
  stop();
  state.leg = leg; state.road = null;
  // First time: assume a few hours there, then you slide it to the real time.
  if (leg && state.backHr == null) state.backHr = Math.min(d.windowEnd, state.out + driveHours(d) + 3);
  state.hour = leg ? state.backHr : state.out;
  buildBars(); draw(); render();
}
document.querySelectorAll('.leg').forEach((b) => b.addEventListener('click', () => pickLeg(+b.dataset.leg)));

// Update the answer in place (not by rebuilding it), so the badge color can fade between levels.
function setVerdict(level, title, sub, iconId = lvlIcon(level)) {
  const badge = $('#badge');
  badge.style.setProperty('--c', lvlColor(level));
  if (badge.dataset.icon !== iconId) { badge.innerHTML = icon(iconId); badge.dataset.icon = iconId; }
  // The badge gives a small pulse when the risk level changes, so the change is noticed.
  if (badge.dataset.level !== String(level)) {
    if (badge.dataset.level !== undefined && !reduceMotion) badge.animate([{ transform: 'scale(.78)' }, { transform: 'scale(1.06)', offset: .6 }, { transform: 'scale(1)' }], { duration: 420, easing: 'ease-out' });
    badge.dataset.level = level;
  }
  if ($('#v-title').innerHTML !== title) { $('#v-title').innerHTML = title; enter($('#v-title'), { y: 5, from: .15 }); }
  if ($('#v-sub').innerHTML !== sub) { $('#v-sub').innerHTML = sub; enter($('#v-sub'), { y: 4, from: .15, delay: 40 }); }
}

// One clear next step, shown apart from the answer. tone: good | warn | bad. jump: hour index to show.
function setReco(tone, text, jump) {
  const box = $('#reco');
  const was = box.hidden ? '' : $('#reco-text').innerHTML;
  box.hidden = !text;
  if (!text) return;
  if (was !== text) queueMicrotask(() => enter(box, { y: 6, scale: .98, from: was ? .3 : 0 }));
  box.className = `reco ${tone === 'good' ? '' : tone}`;
  const ico = tone === 'good' ? 'i-check' : tone === 'warn' ? 'i-history' : 'i-alert';
  $('#reco-ico').innerHTML = `<use href="#${ico}"/>`;
  $('#reco-text').innerHTML = text;
  const btn = $('#reco-btn');
  btn.hidden = jump == null || jump === state.hour;
  if (!btn.hidden) { btn.textContent = 'Show'; btn.setAttribute('aria-label', `Show ${clock(ds().hours[jump])}`); btn.dataset.jump = jump; }
}

/* ---------- smooth playback ---------- */
const rgb = (hex) => [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16));
function mix(a, b, f) {
  if (a === b || f <= 0) return a;
  const x = rgb(a); const y = rgb(b);
  return '#' + x.map((v, k) => Math.round(v + (y[k] - v) * f).toString(16).padStart(2, '0')).join('');
}
// Paint the map at a fractional hour: each piece of road fades from this hour's color to the next.
function paintAt(t) {
  const d = ds();
  const h = Math.floor(t); const f = t - h;
  const next = Math.min(h + 1, d.windowEnd);
  cancelAnimationFrame(tweenRaf);
  shown = drawnSegs.map((s) => mix(lvlColor(score(d, s, h).level), lvlColor(score(d, s, next).level), f * f * (3 - 2 * f)));
  mapView.paint(shown, state.road);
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
}
function clockAt(t) {
  const d = ds();
  const h = Math.floor(t); const iso = d.hours[h];
  const hr = hourOf(iso); const min = Math.floor(((t - h) * 60) / 5) * 5;
  return `${hr % 12 || 12}:${String(min).padStart(2, '0')} ${hr < 12 ? 'AM' : 'PM'} · ${day(iso)}`;
}

// The answer for one departure hour: worst level, how many miles have it, and on which road ("Ice likely on 3.4 miles").
// Each piece of road is scored at the time you reach it. Shared by the panel and the storm story.
function driveSummary(d, i) {
  const segs = rt(d).segments;
  const scores = segs.map((s) => score(d, s, i));
  const m = [0, 0, 0];
  let unknownMi = 0;
  segs.forEach((s, k) => { if (scores[k].level < 0) unknownMi += s.miles; else m[scores[k].level] += s.miles; });
  const total = m[0] + m[1] + m[2] + unknownMi;
  const whole = (x) => x >= total - 0.05;
  const miles = (x) => `<span class="num">${mi(x)}</span> ${mi(x) === '1.0' ? 'mile' : 'miles'}`;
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
  const short = level === 0 ? 'Low risk' : level === UNKNOWN ? 'No data' : `${level === HIGH ? 'Ice' : 'Watch'} ${whole(n) ? 'all ' + mi(total) : mi(n)} mi`;
  return { segs, scores, m, unknownMi, total, level, title, short, where };
}

function renderDrive(d, i) {
  const { segs, scores, unknownMi, total, level, title, where } = driveSummary(d, i);

  const [a, b] = [state.leg ? Math.min(d.windowEnd, state.out + driveHours(d)) : d.windowStart, d.windowEnd]; // no leaving before you've arrived
  const highAt = (h) => segs.some((s) => score(d, s, h).level === HIGH);
  // Low now but not for long: say when that changes, in the headline.
  if (level === 0) {
    let risk = -1; let high = -1;
    for (let h = i + 1; h <= b && high < 0; h++) { const lv = worst(d, rt(d), h); if (lv > 0 && risk < 0) risk = h; if (lv === HIGH) high = h; }
    const ice = high < 0 ? null : driveSummary(d, high);
    setVerdict(0, risk < 0 ? title : `Low risk until ${when(d, risk)}`,
      risk < 0 ? `No ice in this forecast · <span class="num">${mi(total)}</span> mi drive`
        : high < 0 ? 'Then watch for slick spots'
          : `${risk < high ? `Ice likely from <b>${when(d, high)}</b>` : 'Then ice likely'}${ice.where ? `, ${lower1(ice.where)}` : ' the whole way'}`);
    setReco(null, '');
    renderRoads(d, i, segs, scores);
    return;
  }
  const sub = where || `<span class="num">${mi(total)}</span> mi drive`;
  setVerdict(level, title, sub);
  if (level === UNKNOWN) {
    setReco('warn', 'Forecast data is incomplete for this hour. Check your state 511 report.');
  } else if (!highAt(i)) {
    let next = -1;
    for (let h = i + 1; h <= b; h++) if (highAt(h)) { next = h; break; }
    if (next > 0) setReco('warn', `Ice starts around <b>${when(d, next)}</b>. Leave before then.`, next);
    else if (unknownMi > 0) setReco('warn', `No forecast for <span class="num">${mi(unknownMi)}</span> mi at this hour. Check your state 511 report.`);
    else setReco(level === ELEVATED ? 'good' : null, level === ELEVATED ? 'No ice likely in this forecast. Just watch for slick spots.' : '');
  } else {
    let before = -1; let after = -1;
    for (let h = i - 1; h >= a; h--) if (!highAt(h)) { before = h; break; }
    for (let h = i + 1; h <= b; h++) if (!highAt(h)) { after = h; break; }
    if (before >= 0) setReco('good', `Best time to leave: <b>by ${when(d, before)}</b>`, before);
    else if (after >= 0) setReco('good', `Lower risk if you leave <b>after ${when(d, after)}</b>`, after);
    else setReco('bad', 'Ice for this whole forecast. Stay off the road if you can.');
  }

  renderRoads(d, i, segs, scores);
}

// Roads with a problem come first, in driving order. The rest fold into one line.
function renderRoads(d, i, segs, scores) {
  const runs = roadRuns(segs);
  const calm = (run) => run.idx.every((k) => scores[k].level === 0) && run.name !== state.road;
  const quiet = runs.filter(calm); const loud = runs.filter((x) => !calm(x));
  const fold = quiet.length > 1;
  const list = !fold ? runs : state.showLow ? [...loud, ...quiet] : loud;
  $('#list-title').innerHTML = loud.length ? 'Where to watch <small>In driving order. Tap a road to see why</small>' : 'Roads on this drive';
  let opened = false;
  const more = fold ? `<li><button type="button" class="row fold" id="fold" aria-expanded="${!!state.showLow}"><span class="dot" style="background:${lvlColor(0)}" aria-hidden="true"></span><span class="row-name">${loud.length ? `${quiet.length} other roads` : `All ${quiet.length} roads`}: low ice risk</span><span class="row-end">${state.showLow ? 'Hide' : 'Show'}</span></button></li>` : '';
  const at = state.showLow ? loud.length : list.length;
  const html = list.map((run) => {
    const rs = run.idx.map((k) => scores[k]);
    const hasKnown = rs.some((r) => r.level >= 0);
    const lvl = hasKnown ? Math.max(...rs.map((r) => r.level)) : UNKNOWN;
    const at = run.idx.find((k) => scores[k].level === lvl);
    const r = scores[at];
    const miles = run.idx.reduce((x, k) => x + segs[k].miles, 0);
    const hit = run.idx.filter((k) => scores[k].level === lvl).reduce((x, k) => x + segs[k].miles, 0);
    const span = `${mi(lvl !== 0 ? hit : miles)} mi`; // icy or missing roads: just those miles
    const sub = lvl < 0 ? `No forecast data · ${span}` : lvl ? `${say(r)} · ${span}` : `No ice expected · ${span}`;
    // The tapped road (first stretch with that name) explains itself.
    let why = '';
    if (state.road === run.name && !opened) {
      opened = true;
      why = `<div class="row-more">${detailHTML(d, segs[at], i, lvl)}</div>`;
    }
    return rowHTML(run.name, lvl, sub, `<span class="${lvlCls(lvl)}">${lvlShort(lvl)}</span>`, null, why);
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

function renderPlow(d, i) {
  const ranked = state.ranked || (state.ranked = rankCorridors(d));
  const icing = ranked.filter((r) => r.first >= 0);
  const top = icing[0];
  const anyMissing = ranked.some((r) => r.missing);
  if (top) {
    const pre = Math.max(d.windowStart, top.first - 2);
    if (top.first <= d.windowStart) {
      setVerdict(HIGH, `Treat ${top.k.name} now`,
        `Ice risk is already active${bridgeWhy(top.k)}.`, 'i-plow');
      setReco('bad', 'Ice risk started. Dispatch treatment now.', d.windowStart);
    } else if (pre <= d.windowStart) {
      setVerdict(HIGH, `Treat ${top.k.name} first`,
        `Ice likely there around <b>${when(d, top.first)}</b>${bridgeWhy(top.k)}.`, 'i-plow');
      setReco('warn', `Pre-treat window is open now (ice around <b>${when(d, top.first)}</b>).`, d.windowStart);
    } else {
      setVerdict(HIGH, `Treat ${top.k.name} first`,
        `Ice likely there around <b>${when(d, top.first)}</b>${bridgeWhy(top.k)}.`, 'i-plow');
      setReco('warn', `Pre-treat it <b>by ${when(d, pre)}</b>`, pre);
    }
  } else if (anyMissing) {
    setVerdict(UNKNOWN, 'Forecast data incomplete', 'Some roads have no forecast data. Check your state 511 report.', 'i-plow');
    setReco('warn', 'Cannot confirm all roads are clear without complete forecast data.');
  } else {
    setVerdict(0, 'No roads reach ice risk', 'Forecasts update every hour. Check back tonight.', 'i-plow');
    setReco(null, '');
  }
  $('#list-title').innerHTML = `Treatment order · ${icing.length} of ${ranked.length} roads ice over${d.bridgesFailed ? '<small>Couldn’t check for bridges right now</small>' : ''}`;
  $('#rows').innerHTML = ranked.map((r, n) => {
    const levels = r.k.segments.map((s) => scoreAt(d, s, i).level);
    const now = levels.some((l) => l >= 0) ? Math.max(...levels) : UNKNOWN;
    const preHr = r.first - 2;
    const sub = r.first < 0 ? (r.missing ? 'No forecast data' : 'No ice risk in this forecast')
      : preHr <= d.windowStart ? `Treat now · ${Math.round(r.share * 100)}% ices at once`
        : `Treat by ${when(d, preHr)} · ${Math.round(r.share * 100)}% ices at once`;
    const name = `<span class="order">${n + 1}</span>${r.k.name}${bridgeTag(r.k)}`;
    return rowHTML(name, now, sub, r.first < 0 ? '–' : `Ice ${when(d, r.first)}`, r.k.segments[0].road);
  }).join('');
}

function rowHTML(name, lvl, sub, end, key, more = '') {
  const roadKey = key || name;
  return `<li><button type="button" class="row" data-road="${encodeURIComponent(roadKey)}" aria-current="${state.road === roadKey}">
    <span class="dot" style="background:${lvlColor(lvl)}" aria-hidden="true"></span>
    <span><span class="row-name">${name}</span><span class="row-sub">${sub}</span></span>
    <span class="row-end">${end}</span></button>${more}</li>`;
}

// The ice chart. Across: the hour you leave. Down: your drive, start to finish. Color: the ice you'd meet there.
const GRID_ALPHA = { '-1': .3, 0: .2, 1: .78, 2: 1 };
function buildGrid(d) {
  const cv = $('#grid'); const box = cv.getBoundingClientRect();
  if (!box.width) return;
  const px = Math.min(3, devicePixelRatio || 1);
  const W = Math.round(cv.clientWidth * px); const HH = Math.round(cv.clientHeight * px);
  cv.width = W; cv.height = HH;
  const g = cv.getContext('2d');
  const segs = rt(d).segments; const total = segs.reduce((x, s) => x + s.miles, 0);
  const n = d.windowEnd - d.windowStart + 1; const gap = Math.max(1, Math.round(px));
  for (let c = 0; c < n; c++) {
    const x0 = Math.round((c / n) * W); const x1 = Math.round(((c + 1) / n) * W) - gap;
    let y = 0;
    for (const s of segs) {
      const y1 = y + (s.miles / total) * HH;
      const lv = score(d, s, d.windowStart + c).level;
      g.globalAlpha = GRID_ALPHA[lv]; g.fillStyle = lvlColor(lv);
      g.fillRect(x0, Math.round(y), x1 - x0, Math.round(y1) - Math.round(y));
      y = y1;
    }
  }
  const r = rt(d);
  $('#how').innerHTML = `Across: when you leave. Down: <b>${esc(r.from)}</b> to <b>${esc(r.to)}</b>${state.leg ? ', same roads' : ''}.`;
}
function buildBars() {
  const d = ds();
  const grid = state.view === 'commute';
  $('#chart').dataset.kind = grid ? 'grid' : 'bars';
  $('#how').hidden = !grid; $('#acts').hidden = !grid;
  if (grid) buildGrid(d);
  const segs = activeSegments(d);
  const total = segs.reduce((x, s) => x + s.miles, 0);
  let html = '';
  for (let h = d.windowStart; h <= d.windowEnd && !grid; h++) {
    const m = [0, 0, 0];
    let lv = 0; let known = false;
    for (const s of segs) {
      const l = score(d, s, h).level;
      if (l < 0) continue;
      known = true; m[l] += s.miles; lv = Math.max(lv, l);
    }
    const barLv = known ? lv : UNKNOWN;
    const height = known ? 18 + 82 * Math.min(1, (m[HIGH] + 0.45 * m[ELEVATED]) / total) : 18;
    html += `<i style="height:${height}%;background:${lvlColor(barLv)}"></i>`;
  }
  $('#bars').innerHTML = html;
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
  const replay = state.source === 'replay';
  sheet.dataset.source = state.source;
  $('#mode-ico').innerHTML = `<use href="#${replay ? 'i-history' : 'i-locate'}"/>`;
  $('#mode-text').innerHTML = replay ? '<b>Replay</b> · Dec 23, 2022' : '<b>Live</b> · next 36 hours';
  $('#mode-btn').textContent = replay ? 'Exit replay' : 'Change trip';
  $('#mode-btn').dataset.action = replay ? 'exit' : 'change';
  showFresh();
  $('#pill-text').innerHTML = state.source === 'replay' ? '<b>Downtown Buffalo</b> to <b>UB North</b>'
    : state.live ? `<b>${esc(state.live.route.from)}</b> to <b>${esc(state.live.route.to)}</b>` : 'Where are you driving?';
}

/* ---------- interactions ---------- */
function selectRoad(name) {
  state.road = state.road === name ? null : name;
  render();
  fit(state.road || undefined, true);
}

function setHour(h) {
  const d = ds();
  // You can't drive back before you've arrived.
  const from = state.leg && state.view === 'commute' ? Math.min(d.windowEnd, state.out + driveHours(d)) : d.windowStart;
  state.hour = Math.min(d.windowEnd, Math.max(from, h));
  $('#hour').value = state.hour;
  render();
}

function stop() {
  const was = state.playing;
  cancelAnimationFrame(state.playing); clearInterval(state.playing);
  state.playing = null;
  $('#play').innerHTML = icon('i-play');
  $('#play').setAttribute('aria-label', 'Play through the hours');
  if (was && ds()) render(); // settle on the whole hour
}
// Time-lapse: time flows continuously, colors blend, and the sheet updates as each hour arrives.
function play(until, onDone, msPerHour = 650) {
  const d = ds();
  if (!d) return;
  const end = Math.min(until ?? d.windowEnd, d.windowEnd);
  if (state.hour >= end) setHour(d.windowStart); // the way back starts from when you arrive
  $('#play').innerHTML = icon('i-pause');
  $('#play').setAttribute('aria-label', 'Pause');
  if (reduceMotion) { // step hour by hour, no blending
    state.playing = setInterval(() => { if (state.hour >= end) { stop(); onDone?.(); } else setHour(state.hour + 1); }, msPerHour * 1.4);
    return;
  }
  let t = state.hour;
  let last = performance.now();
  const frame = (now) => {
    t = Math.min(end, t + (now - last) / msPerHour);
    last = now;
    if (Math.floor(t) !== state.hour) { state.hour = Math.floor(t); $('#hour').value = state.hour; render(); }
    paintAt(t);
    placePlayhead(t, false);
    whenEl().textContent = clockAt(t).replace(/^(.+?) · (\w+) .*$/, '$2 $1');
    if (t >= end) { state.playing = null; stop(); onDone?.(); return; }
    state.playing = requestAnimationFrame(frame);
  };
  state.playing = requestAnimationFrame(frame);
}
$('#play').addEventListener('click', () => (state.playing ? stop() : play()));
$('#hour').addEventListener('input', (e) => { stop(); setHour(+e.target.value); });
$('#rows').addEventListener('click', (e) => {
  const btn = e.target.closest('.row');
  if (btn?.id === 'fold') { state.showLow = !state.showLow; render(); $('#fold').focus({ preventScroll: true }); return; }
  if (btn) selectRoad(decodeURIComponent(btn.dataset.road));
});
$('#recenter').addEventListener('click', () => { state.road = null; render(); fit(undefined, true); });

// Bottom sheet: tap or drag the grip.
const sheet = $('#sheet');
// Phone sheet positions, like map apps: 'mini' (one-line answer, big map), 'peek' (answer + time bars), 'full'.
const SHEET_MINI = 100;
// Full sheet stops just under the search bar and chips, so it never covers them (short or wide screens too).
const sheetFull = () => Math.round(Math.min(innerHeight * 0.88, innerHeight - $('.top').getBoundingClientRect().bottom - 10));
function setSheet(s) {
  const pos = s === true ? 'full' : s === false ? 'peek' : s;
  sheet.dataset.state = pos;
  $('#grip').setAttribute('aria-expanded', String(pos === 'full'));
  $('#grip').setAttribute('aria-label', pos === 'full' ? 'Show less' : 'Show more');
  if (pos !== 'full') sheet.scrollTop = 0;
  syncSheetHeight();
}
// Middle position is exactly as tall as the answer + time bars (no wasted space). Map buttons ride on top of the sheet.
function syncSheetHeight() {
  if (desktop.matches) { document.documentElement.style.setProperty('--sheet-h', '0px'); return; }
  const top = sheet.getBoundingClientRect().top - sheet.scrollTop;
  const end = ($('#acts').hidden ? $('#legend') : $('#acts')).getBoundingClientRect().bottom;
  const peek = Math.round(Math.min(innerHeight * 0.66, Math.max(SHEET_MINI + 60, end - top + 14)));
  const root = document.documentElement.style;
  if (Math.abs(parseFloat(root.getPropertyValue('--sheet-peek') || 0) - peek) > 2) root.setProperty('--sheet-peek', `${peek}px`);
  const pos = sheet.dataset.state;
  root.setProperty('--sheet-h', `${pos === 'mini' ? SHEET_MINI : pos === 'full' ? sheetFull() : peek}px`);
}
// Keyboard users tabbing into the list get the full sheet, so focus is never hidden.
sheet.addEventListener('focusin', (e) => { if (!desktop.matches && sheet.dataset.state !== 'full' && e.target.closest('.rows, .fine')) setSheet(true); });

// Phone bottom sheet: drag it with a finger and it follows, then snaps open or closed.
// Collapsed: drag anywhere that isn't a control. Open: drag the grip or the top bar (the rest scrolls).
let drag = null;
sheet.addEventListener('pointerdown', (e) => {
  if (desktop.matches || sheet.dataset.mode === 'empty') return;
  const handle = e.target.closest('.grip, .mode');
  if (e.target.closest('button:not(.grip), input, a, .bars-wrap')) return;
  if (sheet.dataset.state === 'full' && !handle) return;
  drag = { y: e.clientY, h: sheet.getBoundingClientRect().height, dy: 0, id: e.pointerId, grip: !!e.target.closest('.grip') };
  sheet.setPointerCapture(e.pointerId);
});
sheet.addEventListener('pointermove', (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  drag.dy = e.clientY - drag.y;
  if (Math.abs(drag.dy) < 6) return;
  sheet.classList.add('dragging');
  sheet.style.height = `${Math.max(SHEET_MINI * 0.85, Math.min(sheetFull(), drag.h - drag.dy))}px`;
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
  const heights = [SHEET_MINI, parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sheet-peek')) || 300, sheetFull()];
  let k = heights.reduce((best, hh, i) => (Math.abs(hh - endH) < Math.abs(heights[best] - endH) ? i : best), at);
  if (dy < -40 && k <= at) k = Math.min(2, at + 1);
  if (dy > 40 && k >= at) k = Math.max(0, at - 1);
  setSheet(order[k]);
  fit(undefined, true);
}
sheet.addEventListener('pointerup', endDrag);
sheet.addEventListener('pointercancel', endDrag);

// "Leaving at" bars: put a finger (or mouse) anywhere on them and slide to pick the hour.
const barsWrap = $('.bars-wrap');
let scrubId = null;
function scrubTo(e) {
  const d = ds();
  if (!d) return;
  const r = barsWrap.getBoundingClientRect();
  const n = d.windowEnd - d.windowStart + 1;
  const k = Math.min(n - 1, Math.max(0, Math.floor(((e.clientX - r.left) / r.width) * n)));
  if (d.windowStart + k !== state.hour) setHour(d.windowStart + k);
  if (state.view === 'commute') showTip(d, (e.clientY - r.top) / r.height, r);
}
// While your finger is on the chart: what's under it.
function showTip(d, f, box) {
  const segs = rt(d).segments; const total = segs.reduce((x, s) => x + s.miles, 0);
  let left = Math.min(.999, Math.max(0, f)) * total; let s = segs.at(-1);
  for (const x of segs) { if (left < x.miles) { s = x; break; } left -= x.miles; }
  const r = score(d, s, state.hour);
  const tip = $('#tip');
  tip.innerHTML = `<i style="background:${lvlColor(r.level)}"></i><b>${s.road.replace(/\s*\([^)]*\)\s*$/, '')}</b> ${say(r)}${r.surface == null ? '' : `, ${degF(r.surface)}`}`;
  tip.hidden = false;
  const n = d.windowEnd - d.windowStart + 1; const x = ((state.hour - d.windowStart + .5) / n) * box.width;
  tip.style.left = `${Math.min(box.width - tip.offsetWidth, Math.max(0, x - tip.offsetWidth / 2))}px`;
}
barsWrap.addEventListener('pointerdown', (e) => {
  if (!ds()) return;
  e.preventDefault();
  stop();
  scrubId = e.pointerId;
  barsWrap.setPointerCapture(e.pointerId);
  scrubTo(e);
});
barsWrap.addEventListener('pointermove', (e) => { if (e.pointerId === scrubId) scrubTo(e); });
for (const t of ['pointerup', 'pointercancel', 'lostpointercapture']) barsWrap.addEventListener(t, () => { scrubId = null; $('#tip').hidden = true; });

function setPressed(sel, on) { document.querySelectorAll(sel).forEach((b) => b.setAttribute('aria-pressed', String(on(b)))); }
document.querySelectorAll('[data-view]').forEach((b) => b.addEventListener('click', () => {
  state.view = b.dataset.view; state.road = null;
  if (state.leg) { state.leg = 0; state.hour = state.out; }
  setPressed('[data-view]', (x) => x.dataset.view === state.view);
  refresh();
}));
$('#mode-btn').addEventListener('click', () => {
  const act = $('#mode-btn').dataset.action;
  if (act === 'exit') startDrive(false);
  else if (act === 'try') startDrive();
  else if (act === 'change') openTrip();
});
$('#reco-btn').addEventListener('click', () => { stop(); setHour(+$('#reco-btn').dataset.jump); });
$('#empty-search').addEventListener('click', openTrip);
$('#empty-replay').addEventListener('click', () => startStory());
$('#trip-replay').addEventListener('click', () => startStory());
function setSource(src) {
  state.source = src; state.road = null; state.ranked = null; state.leg = 0; state.backHr = null;
  refresh();
}

// Search form: Google Maps-style pickers. Nothing is guessed: you choose a real place from the list.
function openTrip() {
  $('#pill').hidden = true; $('#trip').hidden = false; $('#pill').setAttribute('aria-expanded', 'true');
  enter($('#trip'), { y: -8, scale: .98, dur: 300 });
  $('#status').textContent = '';
  (picked.to ? $('#from') : $('#to')).focus();
  // If location was already allowed, quietly use it to rank nearby places first. Never prompts here.
  navigator.permissions?.query({ name: 'geolocation' }).then((p) => { if (p.state === 'granted') myLocation().catch(() => {}); }).catch(() => {});
}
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
  if (state.source === 'live' && state.live) { const c = mapView.map.getCenter(); return { lat: c.lat, lon: c.lng }; }
  return null; // no idea where the user is: search the whole US instead of favoring the replay city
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
const windowOf = (w) => ({ tz: w.tz, hours: w.hours, points: w.points, windowStart: w.nowIndex, windowEnd: Math.min(w.hours.length - 1, w.nowIndex + 35) });
function renderNwsAlert() {
  const el = $('#nws-alert');
  if (!el) return;
  const list = state.source === 'live' ? (state.live?.nwsAlerts || []) : [];
  if (!list.length) { el.hidden = true; return; }
  const first = list[0];
  const extra = list.length > 1 ? `, and ${list.length - 1} more` : '';
  el.innerHTML = `<svg class="ico" aria-hidden="true"><use href="#i-alert"/></svg><span><b>NWS:</b> ${esc([first.event, alertWhen(first, Date.now(), state.live.tz)].filter(Boolean).join(' '))}${extra}</span>`;
  el.hidden = false;
  syncSheetHeight();
}

// Bridges come from a free server that is sometimes down. Say so in the plow list, and keep trying.
const BRIDGE_RETRY_MS = 3 * 60 * 1000;
async function findBridges(live) {
  live.bridgesTried = Date.now(); live.bridgesBusy = true;
  const before = !!live.bridgesFailed;
  try {
    const found = await detectBridges(live.route.segments);
    found.forEach((n, i) => { live.route.segments[i].bridges = n; });
    live.bridgesFailed = false;
    if (!found.size && !before) return;
  } catch { live.bridgesFailed = true; if (before) return; } finally { live.bridgesBusy = false; }
  if (state.live !== live) return;
  state.ranked = null;
  if (state.source === 'live' && state.view === 'plow') { draw(); render(); }
}
async function loadTrip(a, b, onStep, { remember = true } = {}) {
  onStep?.('Finding the route…');
  const r = await route(a, b);
  onStep?.('Checking the hourly forecast along the way…');
  const w = await forecast(r.segments);
  const segs = r.segments.map((s) => ({ ...s }));
  const live = {
    ...windowOf(w),
    nwsAlerts: [], ends: { a: place(a), b: place(b) },
    route: addArrivalOffsets({ from: a.label.split(',')[0], to: b.label.split(',')[0], miles: r.miles, minutes: r.minutes, segments: segs }),
    fetched: w.fetched,
  };
  state.live = live;
  state.hour = w.nowIndex;
  // Remembered on this device only, so a reload shows your drive (with fresh weather) instead of the demo.
  if (remember) {
    try { localStorage.setItem('fl:trip', JSON.stringify({ a: place(a), b: place(b) })); } catch {}
    if (location.hash.includes('a=')) history.replaceState(null, '', location.pathname + location.search); // your own drive replaces a shared one
  }
  findBridges(live);
  fetchNwsAlerts(segs).then((alerts) => {
    if (state.live !== live) return;
    live.nwsAlerts = alerts;
    renderNwsAlert();
  }).catch(() => {});
}
let updating = false;
const isStale = (L) => Date.now() - L.fetched > STALE_MS || new Date().getHours() !== new Date(L.fetched).getHours();
async function updateLive(force) {
  const L = state.live;
  if (!L || updating || state.playing) return;
  updating = true; showFresh();
  try {
    const w = await forecast(L.route.segments, { force });
    const backIso = state.backHr == null ? null : L.hours[state.backHr]; const outIso = L.hours[state.out];
    const atNow = state.hour === L.windowStart;
    const iso = L.hours[state.hour];
    Object.assign(L, windowOf(w), { fetched: w.fetched, failed: false, back: null });
    const find = (t) => { const k = L.hours.indexOf(t); return k >= L.windowStart && k <= L.windowEnd ? k : L.windowStart; };
    state.out = find(outIso); if (backIso) state.backHr = find(backIso);
    if (state.source === 'live' && !state.playing) {
      // Looking at "now"? Stay on now. Looking ahead? Stay on that same clock hour.
      const same = L.hours.indexOf(iso);
      state.hour = atNow || same < L.windowStart || same > L.windowEnd ? L.windowStart : same;
      refresh({ quiet: true });
    }
  } catch { L.failed = true; } finally { updating = false; showFresh(); }
  fetchNwsAlerts(L.route.segments).then((alerts) => {
    if (state.live !== L) return;
    L.nwsAlerts = alerts;
    renderNwsAlert();
  }).catch(() => {});
}
function ago(ms) {
  const m = Math.floor((Date.now() - ms) / 60000);
  return m < 1 ? 'just now' : m < 60 ? `${m} min ago` : `${Math.floor(m / 60)} hr ago`;
}
function showFresh() {
  const el = $('#fresh');
  const L = state.live;
  el.hidden = state.source !== 'live' || !L;
  if (el.hidden) return;
  el.lastElementChild.textContent = updating ? 'Updating…' : L.failed ? 'Couldn’t update · Retry' : `Updated ${ago(L.fetched)}`;
  el.classList.toggle('spin', updating);
  el.setAttribute('aria-label', updating ? 'Updating the forecast' : `Forecast updated ${ago(L.fetched)}. Update now`);
}
$('#fresh').addEventListener('click', () => updateLive(true));
setInterval(() => {
  const L = state.live;
  if (L?.bridgesFailed && !L.bridgesBusy && !document.hidden && Date.now() - L.bridgesTried > BRIDGE_RETRY_MS) findBridges(L);
}, 60 * 1000);
setInterval(() => { if (state.live && !document.hidden && isStale(state.live)) updateLive(); else showFresh(); }, 60 * 1000);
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
    let a = await pin(picked.from);
    const b = await pin(picked.to);
    if (a.here) {
      status.textContent = 'Finding your location…';
      const p = await myLocation();
      a = { ...p, label: await reverse(p).catch(() => 'Your location'), near: true };
    }
    await loadTrip(a, b, (msg) => { status.textContent = msg; });
    status.textContent = '';
    closeTrip();
    setSource('live');
  } catch (err) {
    status.classList.add('err');
    status.innerHTML = `${esc(err.message)} <a href="#" id="to-replay">See the Buffalo storm replay</a>`;
    $('#to-replay').addEventListener('click', (ev) => { ev.preventDefault(); closeTrip(); setSource('replay'); });
  } finally {
    btn.disabled = false;
    $('#trip').classList.remove('busy');
  }
});

/* ---------- saved drives (on this device only) ---------- */
const MAX_SAVED = 6;
function savedDrives() { try { const x = JSON.parse(localStorage.getItem('fl:saved')); return Array.isArray(x) ? x : []; } catch { return []; } }
const town = (p) => String(p.label || '').split(',')[0];
const driveKey = (t) => [t.a, t.b].map((p) => `${(+p.lat).toFixed(3)},${(+p.lon).toFixed(3)}`).join('>');
function syncSaved() {
  const list = savedDrives();
  $('#saved').hidden = !list.length;
  $('#saved-list').innerHTML = list.map((t, k) => `<li><button type="button" class="saved-go" data-k="${k}">${icon('i-star-on')}<span>${esc(town(t.a))} to ${esc(town(t.b))}</span></button><button type="button" class="icon-btn" data-drop="${k}" aria-label="Remove ${esc(town(t.a))} to ${esc(town(t.b))}">${icon('i-close')}</button></li>`).join('');
  const ends = state.source === 'live' && state.live?.ends;
  const on = !!ends && list.some((t) => driveKey(t) === driveKey(ends));
  $('#save').hidden = !ends; $('#share').hidden = !ends;
  $('#save').setAttribute('aria-pressed', String(on));
  $('#save').innerHTML = `${icon(on ? 'i-star-on' : 'i-star')}<span>${on ? 'Saved' : 'Save'}</span>`;
}
$('#save').addEventListener('click', () => {
  const ends = state.live?.ends; if (!ends) return;
  const list = savedDrives(); const rest = list.filter((t) => driveKey(t) !== driveKey(ends));
  const adding = rest.length === list.length;
  try { localStorage.setItem('fl:saved', JSON.stringify(adding ? [ends, ...rest].slice(0, MAX_SAVED) : rest)); } catch {}
  syncSaved();
  toast(adding ? 'Saved on this device. Find it under search.' : 'Removed from saved drives.');
});
$('#saved-list').addEventListener('click', async (e) => {
  const drop = e.target.closest('[data-drop]');
  if (drop) { const list = savedDrives(); list.splice(+drop.dataset.drop, 1); try { localStorage.setItem('fl:saved', JSON.stringify(list)); } catch {} syncSaved(); return; }
  const t = savedDrives()[+(e.target.closest('.saved-go')?.dataset.k ?? -1)];
  if (!t || $('#trip').classList.contains('busy')) return;
  const status = $('#status'); status.classList.remove('err');
  $('#trip').classList.add('busy');
  try {
    await loadTrip(t.a, t.b, (m) => { status.textContent = m; });
    status.textContent = ''; closeTrip(); setSource('live');
  } catch (err) { status.classList.add('err'); status.textContent = err.message; } finally { $('#trip').classList.remove('busy'); }
});
let toastTimer = 0;
function toast(text) {
  const el = $('#toast');
  el.textContent = text; el.hidden = false; enter(el, { y: 8 });
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { el.hidden = true; }, 3200);
}

/* ---------- share: a link that opens this drive with a fresh forecast ---------- */
// The places go after the # so they are never sent to the site's server, only to whoever gets the link.
// "Your location" is rounded to about a mile, so a link never gives away a front door.
function shareLink() {
  const { a, b } = state.live.ends; const d = state.live;
  const pt = (p) => { const n = p.near ? 2 : 4; return [(+p.lat).toFixed(n), (+p.lon).toFixed(n), town(p)].join(','); };
  const q = new URLSearchParams({ a: pt(a), b: pt(b), t: d.hours[state.out] });
  if (state.backHr != null) q.set('r', d.hours[state.backHr]);
  return `${location.origin}${location.pathname}#${q}`;
}
function shareText() {
  const d = state.live; const r = d.route;
  const say1 = (h, name) => { const lv = worst(d, name === 'back' ? backOf(d) : r, h); return `${shortWhen(d.hours[h])}: ${lvlWord(lv).toLowerCase()}`; };
  return `${r.from} to ${r.to}, ${say1(state.out)}${state.backHr == null ? '' : `. Back ${say1(state.backHr, 'back')}`}`;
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
  return a && b ? { a, b, t: q.get('t'), r: q.get('r') } : null;
}
function applyTimes(s) {
  const d = state.live; const find = (t) => { const k = d.hours.indexOf(t); return k >= d.windowStart && k <= d.windowEnd ? k : -1; };
  const out = find(s.t); const back = find(s.r);
  if (out >= 0) state.hour = state.out = out;
  if (back > state.out) state.backHr = back;
}

/* ---------- drive it: ride along your own route, with each road as it will be when you reach it ---------- */
let rideRaf = 0;
function ride() {
  const d = ds();
  if (!d || state.view !== 'commute') return;
  stop(); closeTrip(); state.road = null; render();
  document.body.classList.add('ride');
  $('#ride-live').hidden = false;
  setSheet('mini'); fit(undefined, true);
  const r = rt(d); const i0 = state.hour; const ms = Math.min(14000, 6000 + r.segments.length * 160);
  let p = 0; let last = performance.now(); let hold = 0;
  const step = (now) => {
    const dt = Math.min(400, now - last); last = now;
    if (p < 1) p = Math.min(1, p + dt / ms); else hold += dt;
    const k = Math.max(0, mapView.carAt(p)); const s = drawnSegs[k]; const sc = score(d, s, i0);
    rideRead('#ride-live', sc.surface, shortRoad(s.road), sc, `${mi(p * r.miles)} mi · ${clockAt(Math.min(d.windowEnd + .99, i0 + (r.minutes / 60) * p)).split(' · ')[0]}`);
    if (hold > 1600) { endRide(); return; }
    rideRaf = requestAnimationFrame(step);
  };
  rideRaf = requestAnimationFrame(step);
}
// Long names give way to the number on the signs: "New York State Thruway (I-90)" is "I-90".
function shortRoad(nm) { const ref = nm.match(/\(([^)/]*)[^)]*\)\s*$/)?.[1]?.trim(); const base = nm.replace(/\s*\([^)]*\)\s*$/, ''); return base.length > 20 && ref ? ref : base; }
function rideRead(sel, surface, road, sc, meta) {
  const el = $(sel);
  const set = (c, v) => { const n = el.querySelector(c); if (n.textContent !== v) n.textContent = v; };
  set('.live-temp', degF(surface)); set('.live-road', road); set('.live-meta', meta); set('.live-say', say(sc));
  el.querySelector('.live-dot').style.background = lvlColor(sc.level);
}
function endRide() {
  if (!document.body.classList.contains('ride')) return;
  cancelAnimationFrame(rideRaf);
  mapView.carAt(null);
  document.body.classList.remove('ride'); $('#ride-live').hidden = true;
  setSheet('peek'); fit(undefined, true);
}
$('#ride').hidden = reduceMotion;
$('#ride').addEventListener('click', ride);
$('#ride-stop').addEventListener('click', endRide);
addEventListener('keydown', (e) => { if (e.key === 'Escape') endRide(); });

$('#about-link').addEventListener('click', (e) => { e.preventDefault(); $('#about').showModal(); $('#about').scrollTop = 0; });
$('#privacy-link').addEventListener('click', (e) => { e.preventDefault(); $('#about').showModal(); $('#safety').scrollIntoView({ block: 'start' }); });
function syncForget() {
  let has = false; try { has = !!localStorage.getItem('fl:trip') || savedDrives().length > 0; } catch {}
  $('#forget').disabled = !has;
  $('#forget').textContent = has ? 'Forget my drives' : 'No drives saved on this device';
}
$('#about').addEventListener('toggle', syncForget);
$('#forget').addEventListener('click', () => { try { localStorage.removeItem('fl:trip'); localStorage.removeItem('fl:saved'); } catch {} syncForget(); syncSaved(); });

/* ---------- "Check my drive": leave the demo and start from your own map ---------- */
// Your saved trip if there is one. Otherwise a clean map: ask for your location (the device shows its
// own permission prompt) and fly to where you are, with "From: Your location" ready. Say no and the
// map shows the whole country, and you search a starting place instead.
function startDrive(search = true) {
  if (state.view !== 'commute') { state.view = 'commute'; setPressed('[data-view]', (x) => x.dataset.view === 'commute'); }
  setSource('live');
  if (state.live) return;
  const map = mapView.map;
  const fly = (center, zoom) => map.easeTo({ center, zoom, duration: reduceMotion ? 0 : 1100, easing: (x) => 1 - Math.pow(1 - x, 3) });
  fly([-96, 38.5], desktop.matches ? 3.6 : 2.6);
  if (search) openTrip();
  myLocation()
    .then((f) => { if (state.source === 'live' && !state.live) fly([f.lon, f.lat], 11); })
    .catch(() => { /* location declined or unavailable: stay on the country view */ });
}

/* ---------- onboarding: you decide when to leave ---------- */
// The real Buffalo road on Dec 23, 2022 starts plain gray, the way a driver sees it. You pick a time, the car
// goes, and each stretch shows its ice only once you're on it. Everything comes from that morning's real forecasts.
const ob = $('#onboard');
let obRaf = 0;
let obPrev = null;
const OB_TIMES = [7, 8, 9];
const obHour = (h) => state.replay.windowStart + 6 + h; // midnight, Dec 23 + h
const plainRoad = () => { cancelAnimationFrame(tweenRaf); shown = null; mapView.paint(drawnSegs.map(() => UNKNOWN_COLOR[theme()]), null); };
function obAsk() {
  cancelAnimationFrame(obRaf);
  mapView.carAt(null);
  ob.dataset.step = 'ask';
  $('#ob-title').textContent = 'Black ice is invisible. When would you leave?';
  $('#ob-lead').textContent = 'Buffalo, December 23, 2022. It’s raining and 36°F, and you have 11 miles to drive.';
  const a = state.replay.points[0].air[obHour(4)];
  const live = $('#ob-live');
  live.querySelector('.live-temp').textContent = degF(a);
  live.querySelector('.live-road').textContent = '4:00 AM'; live.querySelector('.live-meta').textContent = 'Fri Dec 23, 2022';
  live.querySelector('.live-say').textContent = 'Raining'; live.querySelector('.live-dot').style.background = UNKNOWN_COLOR.dark;
  plainRoad();
}
function obGo(h) {
  const d = state.replay; const i = obHour(h);
  ob.dataset.step = 'drive'; ob.querySelectorAll('[data-h]').forEach((b) => b.setAttribute('aria-pressed', String(+b.dataset.h === h)));
  $('#ob-title').textContent = `Leaving at ${h}:00 AM`;
  $('#ob-lead').textContent = 'The road looks wet. Watch what you’re really driving on.';
  const levels = drawnSegs.map((s) => score(d, s, i));
  const colors = levels.map((r) => lvlColor(r.level)); const gray = UNKNOWN_COLOR[theme()];
  const done = () => { mapView.paint(colors, null); obResult(h); };
  if (reduceMotion) { done(); return; }
  let p = 0; let last = performance.now(); let at = -1;
  const step = (now) => {
    p = Math.min(1, p + Math.min(400, now - last) / 6500); last = now;
    const k = Math.max(0, mapView.carAt(p));
    if (k !== at) { at = k; mapView.paint(colors.map((c, n) => (n <= k ? c : gray)), null); }
    rideRead('#ob-live', levels[k].surface, shortRoad(drawnSegs[k].road), levels[k], clockAt(i + (d.route.minutes / 60) * p).split(' · ')[0]);
    if (p < 1) obRaf = requestAnimationFrame(step); else done();
  };
  cancelAnimationFrame(obRaf);
  obRaf = requestAnimationFrame(step);
}
function obResult(h) {
  const d = state.replay; const sum = driveSummary(d, obHour(h));
  let first = h; while (first < 12 && worst(d, d.route, obHour(first)) !== HIGH) first++;
  const late = sum.level === HIGH; let best = h; while (best > 0 && worst(d, d.route, obHour(best)) === HIGH) best--;
  ob.dataset.step = 'done';
  $('#ob-title').innerHTML = late ? `${sum.title}.`
    : `You beat the ice by ${first - h === 1 ? 'an hour' : `${first - h} hours`}.`;
  $('#ob-lead').innerHTML = `${late ? `The road just looked wet. Leaving by ${best} AM beats it.` : `At ${first} AM, ice becomes likely on this road.`} FreezeLine checks the forecast for your own drive.`;
  enter($('#ob-title'), { y: 8 }); enter($('#ob-lead'), { y: 6, delay: 50 }); enter($('#ob-end'), { y: 6, delay: 100 });
  $('#ob-drive').focus({ preventScroll: true });
}
function openOnboard() {
  stop();
  closeTrip();
  obPrev = state.source;
  document.body.classList.add('onb');
  if (!ob.open) ob.showModal();
  if (state.view !== 'commute') { state.view = 'commute'; setPressed('[data-view]', (x) => x.dataset.view === 'commute'); }
  if (state.source !== 'replay') setSource('replay'); else { state.leg = 0; state.backHr = null; refresh(); }
  requestAnimationFrame(() => { obAsk(); fit(); ob.querySelector('[data-h]').focus({ preventScroll: true }); });
}
function closeOnboard(restore, next) {
  cancelAnimationFrame(obRaf);
  mapView.carAt(null);
  if (ob.open) ob.close();
  document.body.classList.remove('onb');
  delete document.documentElement.dataset.onb;
  try { localStorage.setItem('fl:welcomed', '1'); } catch {}
  if (next) next(); // the chosen path draws its own screen, so don't redraw the demo first
  else if (restore && obPrev && obPrev !== state.source) setSource(obPrev);
  else refresh();
}
ob.addEventListener('cancel', (e) => { e.preventDefault(); closeOnboard(true); }); // Esc
ob.addEventListener('click', (e) => { const b = e.target.closest('[data-h]'); if (b && ob.dataset.step === 'ask') obGo(+b.dataset.h); });
$('#ob-again').addEventListener('click', () => { obAsk(); ob.querySelector('[data-h]').focus({ preventScroll: true }); });
for (const id of ['#ob-drive', '#ob-skip']) $(id).addEventListener('click', () => closeOnboard(false, startDrive));

/* ---------- Storm story: Dec 23, 2022 in five chapters, with a drive in the middle ---------- */
// Each chapter plays a stretch of the real replay on the map. Chapter 3 puts you in a car: pick when you
// leave and watch it drive, with every piece of road colored for the moment you reach it.
const story = { on: false, k: 0, p: 0, paused: false, raf: 0, last: 0, depart: 8, cardH: 0 };
const plain = (html) => html.replace(/<[^>]+>/g, '');
const lower1 = (t) => t.charAt(0).toLowerCase() + t.slice(1);
function storyChapters() {
  const d = state.replay; const z = d.windowStart + 6; // midnight, Dec 23
  const at = (h) => plain(driveSummary(d, z + h).title);
  const row = (h) => { const s = driveSummary(d, z + h); return `<span><b>${h} AM</b><i style="background:${COLORS[s.level]}"></i>${s.short}</span>`; };
  return [
    { step: '4 AM', from: 4, to: 6, ms: 4200, next: 'Next: 7 AM',
      title: 'Rain at 36°F. Wet, not frozen.',
      body: 'Buffalo, Dec 23, 2022. Rain all night, just above freezing.' },
    { step: '7 AM', from: 6.4, to: 7.6, ms: 4200, next: 'Next: 8 AM, drive it',
      title: 'FreezeLine sees it coming',
      body: 'Still 37°F, but the app already says: <b>leave before 8 AM.</b>' },
    { step: 'drive', drive: true, ms: 7500, next: 'Next: 9 AM, heavy snow' },
    { step: '9 AM', from: 8.6, to: 9.4, ms: 4200, next: 'Next: 10 AM',
      title: 'Heavy snow, 26°F',
      body: `11° colder in two hours. ${at(9)}.` },
    { step: '10 AM', from: 9.4, to: 10, ms: 3500, final: true,
      title: 'Leave by 7, or drive on ice',
      body: `<span class="story-compare">${row(7)}${row(9)}</span>` },
  ];
}
let chapters = [];
function startStory() {
  stop(); state.leg = 0; state.backHr = null;
  closeTrip();
  if (state.view !== 'commute') { state.view = 'commute'; setPressed('[data-view]', (x) => x.dataset.view === 'commute'); }
  if (state.source !== 'replay') setSource('replay'); else refresh({ quiet: true });
  chapters = storyChapters();
  story.on = true; story.depart = 8; story.cardH = 0;
  document.body.classList.add('story');
  $('#story').hidden = false;
  $('#story-bars').innerHTML = chapters.map((c, k) => `<button type="button" aria-label="Chapter ${k + 1} of ${chapters.length}"><span><i></i></span></button>`).join('');
  showChapter(0);
  cancelAnimationFrame(story.raf);
  story.last = performance.now();
  story.raf = requestAnimationFrame(storyFrame);
  $('#story-next').focus({ preventScroll: true });
}
function endStory() {
  if (!story.on) return;
  cancelAnimationFrame(story.raf);
  story.on = false;
  mapView.carAt(null);
  document.body.classList.remove('story');
  $('#story').hidden = true;
  refresh(); // back to the normal replay panel, at the hour the story reached
}
function showChapter(k) {
  story.k = Math.max(0, Math.min(chapters.length - 1, k));
  story.p = reduceMotion ? (chapters[story.k].drive ? 0.5 : 1) : 0;
  story.paused = reduceMotion;
  const c = chapters[story.k];
  const d = state.replay; const z = d.windowStart + 6;
  if (c.drive) {
    const sum = driveSummary(d, z + story.depart);
    $('#story-step').textContent = `Chapter ${story.k + 1} of ${chapters.length} · Leave at ${story.depart}:00 AM`;
    $('#story-title').innerHTML = sum.title;
    $('#story-body').innerHTML = 'The road ahead shows the ice <b>when you get there</b>.';
    $('#story-chips').innerHTML = [7, 8, 9].map((h) => {
      const s = driveSummary(d, z + h);
      return `<button type="button" data-h="${h}" aria-pressed="${h === story.depart}"><b>${h}:00 AM</b><small><i style="background:${COLORS[s.level]}"></i>${s.short}</small></button>`;
    }).join('');
    // Color each piece of road for when this car reaches it.
    cancelAnimationFrame(tweenRaf);
    shown = drawnSegs.map((s) => lvlColor(score(d, s, z + story.depart).level));
    mapView.paint(shown, null);
  } else {
    mapView.carAt(null);
    $('#story-step').textContent = `Chapter ${story.k + 1} of ${chapters.length} · ${c.step}`;
    $('#story-title').innerHTML = c.title;
    $('#story-body').innerHTML = c.body;
  }
  $('#story-pick').hidden = !c.drive;
  $('#story-pause').hidden = !!c.final || reduceMotion;
  $('#story-again').hidden = !c.final;
  $('#story-next').textContent = c.final ? 'Check my drive' : c.next;
  setStoryPause(story.paused);
  enter($('.story-card').querySelector('.story-title'), { y: 6, from: .2 });
  enter($('#story-body'), { y: 5, from: .2, delay: 40 });
  storyRender();
  // Keep the route framed above the card when the card changes height.
  const h = $('.story-card').offsetHeight;
  if (Math.abs(h - story.cardH) > 24) { fit(undefined, story.cardH > 0); story.cardH = h; }
}
function setStoryPause(on) {
  story.paused = on;
  $('#story-pause').innerHTML = icon(on ? 'i-play' : 'i-pause');
  $('#story-pause').setAttribute('aria-label', on ? 'Play' : 'Pause');
}
function storyFrame(now) {
  const dt = Math.min(100, now - story.last); story.last = now;
  const c = chapters[story.k];
  if (!story.paused) {
    story.p += dt / c.ms;
    if (story.p >= 1) {
      if (c.final) story.p = 1;
      else { showChapter(story.k + 1); story.raf = requestAnimationFrame(storyFrame); return; }
    }
  }
  storyRender();
  story.raf = requestAnimationFrame(storyFrame);
}
function storyRender() {
  const d = state.replay; const z = d.windowStart + 6; const c = chapters[story.k];
  const p = Math.min(1, story.p);
  let t; let label; let lvl;
  if (c.drive) {
    t = z + story.depart + (d.route.minutes / 60) * p;
    const i = mapView.carAt(p);
    const seg = drawnSegs[Math.max(0, i)];
    lvl = score(d, seg, z + story.depart).level;
    label = `${seg.road.replace(/\s*\([^)]*\)\s*$/, '')} · ${LEVEL_WORDS[lvl]}`;
  } else {
    t = z + c.from + (c.to - c.from) * (p * p * (3 - 2 * p));
    paintAt(t);
    const sum = driveSummary(d, Math.floor(t));
    lvl = sum.level; label = plain(sum.title);
  }
  const air = d.points[0].air; const h = Math.floor(t); const f = t - h;
  const cc = air[h] + (air[Math.min(h + 1, air.length - 1)] - air[h]) * f;
  $('#story-temp').textContent = `${Math.round(cc * 9 / 5 + 32)}°F`;
  $('#story-time').textContent = `${clockAt(t)}, 2022`;
  $('#story-state').style.setProperty('--c', lvlColor(lvl));
  $('#story-state').lastElementChild.textContent = label;
  state.hour = Math.min(d.windowEnd, Math.round(t));
  [...$('#story-bars').children].forEach((b, k) => {
    b.querySelector('i').style.width = `${k < story.k ? 100 : k > story.k ? 0 : p * 100}%`;
    b.setAttribute('aria-current', String(k === story.k));
  });
}
$('#story-next').addEventListener('click', () => {
  if (chapters[story.k].final) { endStory(); startDrive(); } else showChapter(story.k + 1);
});
$('#story-again').addEventListener('click', () => showChapter(0));
$('#story-pause').addEventListener('click', () => setStoryPause(!story.paused));
$('#story-close').addEventListener('click', endStory);
$('#story-bars').addEventListener('click', (e) => { const b = e.target.closest('button'); if (b) showChapter([...b.parentNode.children].indexOf(b)); });
$('#story-chips').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-h]');
  if (!b) return;
  story.depart = +b.dataset.h;
  showChapter(story.k);
});
addEventListener('keydown', (e) => {
  if (!story.on || e.target.closest?.('input')) return;
  if (e.key === 'Escape') endStory();
  else if (e.key === 'ArrowRight' && !chapters[story.k].final) showChapter(story.k + 1);
  else if (e.key === 'ArrowLeft') showChapter(story.k - 1);
});
$('#intro-link').addEventListener('click', (e) => { e.preventDefault(); openOnboard(); });

let quietDraw = false;
function refresh({ quiet = false } = {}) {
  quietDraw = quiet;
  stop();
  const d = ds();
  note();
  renderNwsAlert();
  $('#empty').hidden = !!d;
  syncSaved();
  if (!d) { sheet.dataset.mode = 'empty'; setSheet(false); drawnSegs = []; drawnKey = ''; mapView.setRoute([], false); return; }
  if (sheet.dataset.mode === 'empty') delete sheet.dataset.mode;
  state.ranked = null;
  state.hour = Math.min(d.windowEnd, Math.max(d.windowStart, state.hour));
  buildBars();
  draw();
  render();
}
addEventListener('resize', () => { if (ds() && state.view === 'commute') buildGrid(ds()); syncSheetHeight(); fit(state.road || undefined); });

/* ---------- light / dark (light by default; dark only when the user picks it) ---------- */
function applyTheme(t) {
  document.documentElement.dataset.theme = t;
  COLORS = PALETTE[t];
  document.querySelector('meta[name=theme-color]').content = t === 'dark' ? '#202124' : '#ffffff';
  const btn = $('#theme');
  const swapIcon = btn.dataset.t && btn.dataset.t !== t;
  btn.dataset.t = t;
  btn.innerHTML = icon(t === 'dark' ? 'i-sun' : 'i-moon');
  if (swapIcon && !reduceMotion) btn.firstElementChild.animate([{ transform: 'rotate(-90deg) scale(.5)', opacity: 0 }, { transform: 'none', opacity: 1 }], { duration: 380, easing: EASE });
  btn.setAttribute('aria-label', t === 'dark' ? 'Switch to light map' : 'Switch to dark map');
  mapView.setTheme(t);
  if (ds()) { buildBars(); render(); }
}
$('#theme').addEventListener('click', () => {
  const next = theme() === 'dark' ? 'light' : 'dark';
  try { localStorage.setItem('fl:theme', next); } catch {}
  applyTheme(next);
});
applyTheme(theme());
const syncZoom = () => mapView.showZoom(desktop.matches);
// The side panel sits just below the search area, whatever its height (closed bar, open form, suggestions).
new ResizeObserver(() => {
  document.documentElement.style.setProperty('--top-h', `${Math.round($('.top').getBoundingClientRect().bottom)}px`);
}).observe($('.top'));
desktop.addEventListener('change', syncZoom);

/* ---------- boot ---------- */
async function boot() {
  await mapView.ready;
  syncZoom();
  const d = await (await fetch('data/buffalo-2022.json')).json();
  const s = d.meta.startIndex;
  const pretty = (n) => n.replace(/\((I|NY|US) (\d+)\)/, (_, p, num) => (p === 'I' ? `(I-${num})` : `(${p} ${num})`));
  const seen = new Set();
  const named = d.corridors
    .filter((k) => k.miles >= 2)
    .map((k) => ({ ...k, name: pretty(k.road || k.name) }))
    .filter((k) => (seen.has(k.name) ? false : seen.add(k.name)));
  state.replay = {
    hours: d.meta.hours,
    points: d.points,
    windowStart: s - 6, // Dec 22, 6 PM
    windowEnd: s + 23, // Dec 23, 11 PM
    route: { from: 'Downtown Buffalo', to: 'UB North', miles: d.commute.miles, minutes: d.commute.minutes, segments: d.commute.segments },
    corridors: named,
  };
  // Deep links for demos: ?hour=9 (hour of Dec 23 in the replay), ?view=plow, ?sheet=full
  const q = new URLSearchParams(location.search);
  state.hour = s + (q.has('hour') ? Math.max(-6, Math.min(23, +q.get('hour'))) : 6);
  if (q.get('view') === 'plow') { state.view = 'plow'; setPressed('[data-view]', (x) => x.dataset.view === 'plow'); }
  if (q.get('sheet') === 'full') setSheet(true);
  if (q.get('theme') === 'dark' || q.get('theme') === 'light') applyTheme(q.get('theme'));
  let welcomed = false;
  try { welcomed = !!localStorage.getItem('fl:welcomed'); } catch {}
  const intro = q.get('welcome') === '1' || (!welcomed && !q.has('hour') && !q.has('view'));
  let saved = null;
  try { saved = JSON.parse(localStorage.getItem('fl:trip')); } catch {}
  const shared = sharedDrive();
  if (shared) {
    // Someone sent you this drive: straight to it, with the forecast as it is now. Your own last drive is kept.
    delete document.documentElement.dataset.onb;
    $('#pill-text').textContent = `${town(shared.a)} to ${town(shared.b)}`;
    setVerdict(0, 'Getting the latest forecast…', 'For the drive you were sent', 'i-history');
    try { await loadTrip(shared.a, shared.b, null, { remember: false }); setSource('live'); applyTimes(shared); } catch (e) { toast(e.message); }
  } else if (intro) openOnboard();
  else if (saved?.a && saved?.b && !q.has('hour') && !q.has('view')) {
    // Your last drive, with fresh weather. If that fails (offline), fall back to the storm replay.
    $('#pill-text').innerHTML = `<b>${esc(saved.a.label.split(',')[0])}</b> to <b>${esc(saved.b.label.split(',')[0])}</b>`;
    setVerdict(0, 'Getting the latest forecast…', 'For your last drive', 'i-history');
    try { await loadTrip(saved.a, saved.b); state.source = 'live'; } catch { /* stay on the replay */ }
  }
  if (!document.body.classList.contains('onb')) refresh();
}
addEventListener('hashchange', () => { if (sharedDrive()) location.reload(); });
boot().catch((e) => {
  delete document.documentElement.dataset.onb; // never leave the app hidden if loading fails
  setVerdict(1, 'Couldn’t load the storm replay', e.message);
});
