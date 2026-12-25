// Vector map (MapLibre GL + OpenFreeMap, free, no key). Crisp at every zoom, like the big map apps.
// One base map, recolored by us: tone 0 is daylight, tone 1 is night. Light and dark themes are just the two ends,
// so switching fades instead of reloading, and the 3D drive can go from dusk to dark on the way.
import { simplifyLine } from './geo.js';
import { createAir } from './air.js';
import { createFreezeLine } from './freeze.js';
import { degrees } from './units.js';

const STYLE = 'https://tiles.openfreemap.org/styles/liberty';
const DAY = { land: '#f4f5f6', water: '#c4d7e8', green: '#e2ebdf', area: '#edeff1', bldg: '#e3e6ea', road: '#ffffff', main: '#ffffff', casing: '#d2d7dd', border: '#a8afb9', label: '#454b54', wet: '#5f7f9d', halo: '#ffffff', shadow: '#3c4043', case: '#ffffff', pin: '#17181a', pinIn: '#ffffff' };
const NIGHT = { land: '#13171c', water: '#0c1b2b', green: '#152019', area: '#181c22', bldg: '#1e242c', road: '#2c333c', main: '#414a56', casing: '#181c22', border: '#4d5662', label: '#a9b0ba', wet: '#5c7d9b', halo: '#13171c', shadow: '#000000', case: '#0d0f12', pin: '#e8eaed', pinIn: '#1b1d20' };
const EMPTY = { type: 'FeatureCollection', features: [] };

const rgb = (hex) => [1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16));
export function mixHex(a, b, f) {
  if (a === b || f <= 0) return a;
  if (f >= 1) return b;
  const x = rgb(a); const y = rgb(b);
  return '#' + x.map((v, k) => Math.round(v + (y[k] - v) * f).toString(16).padStart(2, '0')).join('');
}

export function createMap(container, { onSegmentClick, onSensorClick, onOtherClick = () => {}, onFreeze = () => {}, tooltip, theme = 'light', still = false }) {
  let night = theme === 'dark';
  const map = new maplibregl.Map({
    container,
    style: { version: 8, sources: {}, layers: [{ id: 'background', type: 'background', paint: { 'background-color': night ? NIGHT.land : DAY.land } }] },
    center: [-78.82, 42.93],
    zoom: 10,
    maxPitch: 80, // only the 3D drive tilts; fingers and keys can't
    attributionControl: false,
    dragRotate: false,
    pitchWithRotate: false,
    fadeDuration: 0,
  });
  map.touchZoomRotate.disableRotation();
  map.touchPitch.disable();
  map.keyboard.disableRotation();
  map.addControl(new maplibregl.AttributionControl({
    compact: true,
    customAttribution: 'Weather <a href="https://open-meteo.com/">Open-Meteo</a> · Routes <a href="https://valhalla.openstreetmap.de/">FOSSGIS</a>',
  }), 'bottom-left');
  const nav = new maplibregl.NavigationControl({ showCompass: false });

  const freeze = createFreezeLine(map, { still, onStatus: (s) => onFreeze(s) });
  let installed = false;
  let segments = []; let lines = []; // lines[i]: the piece's shape, thinned to what the eye can see
  let others = []; let otherData = EMPTY; let paintedOther = []; // the second way to go, when there is one
  let routeData = EMPTY; let pinData = EMPTY; let sensorData = EMPTY; let sensorAll = EMPTY;
  // Route draw-in: how much of the route (0..1 of its length) is on screen, plus the last paint.
  let progress = 1;
  let lengths = []; let total = 0;
  let lastColors = null; let lastSel = null; let pinsOn = false; let revealRaf = 0;
  let painted = []; // what each piece looks like now, so only pieces that change are touched
  const popup = new maplibregl.Popup({ closeButton: false, closeOnClick: true, offset: 10, className: 'seg-pop', maxWidth: '260px' });

  /* ---------- base map colors ---------- */
  let swatches = []; // [layer id, paint property, palette key]
  let towns = new Map(); // town label layers and what they normally say
  let names = []; // the two ends of the drive: we name them beside their pins, so the map doesn't as well
  let tone = night ? 1 : 0;
  // Runs on the style file before the map ever sees it, so the original colors never flash by.
  function classify(style) {
    swatches = []; towns = new Map();
    for (const l of style.layers) {
      const { id, type } = l; const src = l['source-layer'] || '';
      // Hide clutter: road shields, one-way arrows, bus stops, small shop icons, rail ties and terrain shading. Landmarks stay.
      if (type === 'raster' || type === 'fill-extrusion' || l.paint?.['fill-pattern'] || (type === 'symbol' && /shield|arrow|poi_transit|poi_r20|poi_r7/.test(id)) || /hatching/.test(id)) {
        l.layout = { ...l.layout, visibility: 'none' };
        if (type === 'fill-extrusion') swatches.push([id, 'fill-extrusion-color', 'bldg']);
        continue;
      }
      if (type === 'background') swatches.push([id, 'background-color', 'land']);
      else if (type === 'fill') swatches.push([id, 'fill-color', src === 'water' ? 'water' : src === 'building' ? 'bldg' : src === 'park' || /wood|grass|cemetery|pitch/.test(id) ? 'green' : 'area'], ...(l.paint?.['fill-outline-color'] ? [[id, 'fill-outline-color', src === 'park' ? 'green' : 'bldg']] : []));
      else if (type === 'line') swatches.push([id, 'line-color', src === 'waterway' ? 'water' : src === 'boundary' ? 'border' : src === 'park' ? 'green' : /casing/.test(id) ? 'casing' : /motorway|trunk/.test(id) ? 'main' : 'road']);
      // Seas and rivers get one name, not the same name again in a second alphabet.
      if (type === 'symbol' && /^water/.test(src)) l.layout['text-field'] = ['coalesce', ['get', 'name_en'], ['get', 'name:latin'], ['get', 'name']];
      if (type === 'symbol' && src === 'place' && Array.isArray(l.layout?.['text-field'])) towns.set(id, l.layout['text-field']);
      if (type === 'symbol') swatches.push([id, 'text-color', /^water/.test(src) ? 'wet' : 'label'], [id, 'text-halo-color', 'halo']);
    }
    const byId = new Map(style.layers.map((l) => [l.id, l])); const pal = palette(tone);
    for (const [id, prop, key] of swatches) { const l = byId.get(id); l.paint = { ...l.paint, [prop]: pal[key] }; }
    swatches.push(['route-shadow', 'line-color', 'shadow'], ['route-casing', 'line-color', 'case'], ['other-casing', 'line-color', 'case'], ['pins', 'circle-color', 'pinIn'], ['pins', 'circle-stroke-color', 'pin'], ['pins-end', 'circle-color', 'pin'], ['pins-end', 'circle-stroke-color', 'pinIn'], ['sensor', 'circle-color', 'pinIn'], ['sensor-far', 'circle-color', 'pinIn'], ['sensor-text', 'text-color', 'pin'], ['pins-name', 'text-color', 'pin'], ['pins-name', 'text-halo-color', 'halo']);
  }
  const palette = (t) => Object.fromEntries(Object.keys(DAY).map((k) => [k, mixHex(DAY[k], NIGHT[k], t)]));
  function setTone(t) {
    tone = t; freeze.setNight(t);
    if (!installed) return;
    const pal = palette(t);
    for (const [id, prop, key] of swatches) map.setPaintProperty(id, prop, pal[key]);
  }

  /* ---------- the globe (only when the visit starts on the home screen) ---------- */
  // Zooming in blends the globe into a flat map, but never quite reaches flat: going fully flat makes the engine
  // rebuild its programs, which freezes the picture for half a second. That waits until nothing is moving.
  const GLOBE = { type: ['interpolate', ['exponential', 0.05], ['zoom'], 4.2, 'vertical-perspective', 24, 'mercator'] };
  let globe = false; let home = false; let diving = 0;
  function useGlobe() { home = globe = true; if (installed) map.setProjection(GLOBE); }
  function flatten() { if (!globe || !installed || map.isMoving() || map.getZoom() < 5.6) return; globe = false; map.setProjection({ type: 'mercator' }); thinSensors(); }
  map.on('moveend', () => { if (globe && map.getZoom() >= 5.6) setTimeout(flatten, Math.max(0, diving - performance.now())); });
  map.on('zoom', () => { if (home && !globe && installed && map.getZoom() < 5.4) { globe = true; map.setProjection(GLOBE); } });

  // Ask for the map tiles where a dive will land, so the roads are there when we arrive.
  function warm({ center, zoom }) {
    const url = Object.keys(map.getStyle().sources).map((id) => map.getSource(id)).find((x) => x?.type === 'vector' && x.tiles)?.tiles[0]; if (!url) return;
    const z = Math.min(14, Math.floor(zoom)); const n = 2 ** z; const c = maplibregl.MercatorCoordinate.fromLngLat(center); const { clientWidth: W, clientHeight: H } = map.getContainer(); const px = 512 * 2 ** (zoom - z);
    for (let x = Math.floor(c.x * n - W / 2 / px); x <= c.x * n + W / 2 / px; x++) for (let y = Math.floor(c.y * n - H / 2 / px); y <= c.y * n + H / 2 / px; y++) if (x >= 0 && y >= 0 && x < n && y < n) fetch(url.replace('{z}', z).replace('{x}', x).replace('{y}', y)).catch(() => {});
  }
  function install() {
    if (installed) return;
    if (globe) map.setProjection(GLOBE);
    // Draw the route above every road and area layer, but under the labels. (Some styles mix early
    // label layers in between road layers, so "first label" is not enough.)
    const layers = map.getStyle().layers;
    let lastShape = -1;
    layers.forEach((l, k) => { if (l.type !== 'symbol') lastShape = k; });
    const firstSymbol = layers.slice(lastShape + 1).find((l) => l.type === 'symbol')?.id;
    map.addSource('route', { type: 'geojson', data: routeData });
    map.addSource('pins', { type: 'geojson', data: pinData });
    const st = (k, d) => ['coalesce', ['feature-state', k], d];
    const sel = ['==', st('sel', 0), 1]; const dim = ['case', ['==', st('dim', 0), 1], 0.35, 1];
    const round = { 'line-cap': 'round', 'line-join': 'round' };
    map.addSource('other', { type: 'geojson', data: otherData });
    map.addLayer({ id: 'other-casing', type: 'line', source: 'other', layout: round, paint: { 'line-color': palette(tone).case, 'line-opacity': otherOn ? OTHER['other-casing'] : 0, 'line-width': 7 } }, firstSymbol);
    map.addLayer({ id: 'other-line', type: 'line', source: 'other', layout: round, paint: { 'line-color': ['to-color', st('color', '#8b9097')], 'line-opacity': otherOn ? OTHER['other-line'] : 0, 'line-width': 3.5 } }, firstSymbol);
    map.addLayer({ id: 'other-hit', type: 'line', source: 'other', layout: round, paint: { 'line-color': '#000', 'line-opacity': 0.001, 'line-width': 30 } }, firstSymbol); // a finger-wide target
    map.addLayer({ id: 'route-shadow', type: 'line', source: 'route', layout: round, paint: { 'line-color': palette(tone).shadow, 'line-opacity': ['*', 0.24, dim], 'line-width': ['case', sel, 17, 14], 'line-blur': 3 } }, firstSymbol);
    map.addLayer({ id: 'route-casing', type: 'line', source: 'route', layout: round, paint: { 'line-color': palette(tone).case, 'line-opacity': dim, 'line-width': ['case', sel, 14, 11] } }, firstSymbol);
    map.addLayer({ id: 'route-line', type: 'line', source: 'route', layout: round, paint: { 'line-color': ['to-color', st('color', '#8b9097')], 'line-opacity': dim, 'line-width': ['case', sel, 9, 6.5] } }, firstSymbol);
    // The shine on ice, only in the 3D drive.
    map.addLayer({ id: 'route-gloss', type: 'line', source: 'route', layout: { ...round, visibility: 'none' }, paint: { 'line-color': '#ffffff', 'line-opacity': ['case', ['==', st('ice', 0), 1], 0.5, 0], 'line-width': 4, 'line-blur': 3, 'line-offset': -5 } }, firstSymbol);
    const c = palette(tone); const pin = { 'circle-radius': 7, 'circle-stroke-width': 3.5 };
    map.addLayer({ id: 'pins', type: 'circle', source: 'pins', filter: ['==', ['get', 'kind'], 'start'], paint: { ...pin, 'circle-color': c.pinIn, 'circle-stroke-color': c.pin } });
    map.addLayer({ id: 'pins-end', type: 'circle', source: 'pins', filter: ['==', ['get', 'kind'], 'end'], paint: { ...pin, 'circle-color': c.pin, 'circle-stroke-color': c.pinIn } });
    // The names of the two ends, on the side the road doesn't take. Wide padding keeps other labels off the pin.
    map.addLayer({ id: 'pins-name', type: 'symbol', source: 'pins', layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Bold'], 'text-size': 14, 'text-max-width': 9, 'text-anchor': ['get', 'anchor'], 'text-offset': ['get', 'offset'], 'text-padding': 12, 'text-allow-overlap': true }, paint: { 'text-color': c.pin, 'text-halo-color': c.halo, 'text-halo-width': 2 } });
    nameEnds();
    // Live road sensors: a small plate with the pavement temperature, ringed by what's on the road.
    map.addSource('sensors', { type: 'geojson', data: sensorData });
    const ring = ['match', ['get', 'key'], 'ice', '#d93025', 'cold', '#e8710a', '#7b838e'];
    map.addLayer({ id: 'sensor', type: 'circle', source: 'sensors', minzoom: 6.4, paint: { 'circle-radius': 14, 'circle-color': c.pinIn, 'circle-stroke-width': 2.5, 'circle-stroke-color': ring } }, 'pins');
    map.addLayer({ id: 'sensor-far', type: 'circle', source: 'sensors', maxzoom: 6.4, paint: { 'circle-radius': 4.5, 'circle-color': c.pinIn, 'circle-stroke-width': 2, 'circle-stroke-color': ring } }, 'pins');
    map.addLayer({ id: 'sensor-text', type: 'symbol', source: 'sensors', minzoom: 6.4, layout: { 'text-field': ['get', 'label'], 'text-font': ['Noto Sans Bold'], 'text-size': 11.5, 'text-allow-overlap': true, 'text-ignore-placement': true, 'text-offset': [0.12, 0] }, paint: { 'text-color': c.pin } }, 'pins');
    freeze.install('other-casing');
    map.addLayer(createAir(() => tone), 'other-casing');
    installed = true;
    if (!swatches.length) classify({ layers: [{ id: 'background', type: 'background' }] });
    setTone(tone);
    painted = []; paintedOther = []; applyPaint();
    // Start with the credits collapsed to the small (i) button, like other map apps.
    map.getContainer().querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show');
  }

  // Start as soon as the style is ready (not after every tile downloads), so slow phones never see an empty app.
  // If the map server is down, give up waiting after a while: the forecast is still worth showing.
  const ready = Promise.race([
    (async () => {
      let style = null;
      try { style = await (await fetch(STYLE)).json(); classify(style); } catch { style = null; swatches = []; } // no base map: the route still draws on a plain one
      if (style) { await new Promise((resolve) => { map.once('style.load', resolve); map.setStyle(style, { diff: false }); }); } else if (!map.isStyleLoaded()) await new Promise((resolve) => map.once('load', resolve));
      install();
    })(),
    new Promise((resolve) => setTimeout(resolve, 7000)),
  ]);

  map.on('mouseenter', 'route-line', () => { map.getCanvas().style.cursor = 'pointer'; });
  map.on('mouseleave', 'route-line', () => { map.getCanvas().style.cursor = ''; });
  map.on('click', 'route-line', (e) => {
    if (riding || map.queryRenderedFeatures(e.point, { layers: ['sensor', 'sensor-far'] }).length) return;
    const seg = segments[e.features[0].properties.i];
    if (!seg) return;
    popup.setLngLat(e.lngLat).setHTML(tooltip(seg)).addTo(map);
    onSegmentClick(seg);
  });

  map.on('mouseenter', 'other-hit', () => { if (otherOn) map.getCanvas().style.cursor = 'pointer'; });
  map.on('mouseleave', 'other-hit', () => { map.getCanvas().style.cursor = ''; });
  map.on('click', 'other-hit', (e) => {
    if (riding || !otherOn || map.queryRenderedFeatures(e.point, { layers: ['route-line', 'route-casing', 'sensor', 'sensor-far'] }).length) return;
    onOtherClick();
  });

  // Sensors closer than a plate apart on screen: keep the one that matters most, bring the rest back as you zoom in.
  function thinSensors() {
    const gap = map.getZoom() >= 6.4 ? 31 : 12; const kept = [];
    const rank = { ice: 0, cold: 1, ok: 2 };
    for (const f of [...sensorAll.features].sort((a, b) => rank[a.properties.key] - rank[b.properties.key])) {
      const p = map.project(f.geometry.coordinates);
      if (kept.every((k) => Math.hypot(k.p.x - p.x, k.p.y - p.y) >= gap)) kept.push({ f, p });
    }
    sensorData = { type: 'FeatureCollection', features: kept.map((k) => k.f) };
    if (installed) map.getSource('sensors').setData(sensorData);
  }
  map.on('zoomend', () => { if (sensorAll.features.length) thinSensors(); });
  for (const id of ['sensor', 'sensor-far']) {
    map.on('mouseenter', id, () => { map.getCanvas().style.cursor = 'pointer'; });
    map.on('mouseleave', id, () => { map.getCanvas().style.cursor = ''; });
    map.on('click', id, (e) => {
      if (riding) return;
      const f = e.features[0]; e.preventDefault();
      popup.setLngLat(f.geometry.coordinates).setHTML(onSensorClick(f.properties.k)).addTo(map);
    });
  }

  /* ---------- the route ---------- */
  // Length of each piece of road, in rough screen-independent units, so the line draws at an even speed.
  const step = (a, b) => Math.hypot((b[1] - a[1]) * Math.cos((a[0] * Math.PI) / 180), b[0] - a[0]);
  function measure() {
    const miles = segments.reduce((x, s) => x + (s.miles || 0), 0);
    lines = segments.map((s) => simplifyLine(s.coords, miles > 600 ? 350 : miles > 100 ? 25 : 5));
    lengths = lines.map((c) => { let L = 0; for (let k = 1; k < c.length; k++) L += step(c[k - 1], c[k]); return L; });
    total = lengths.reduce((x, y) => x + y, 0);
    path = null;
  }
  // The visible part of piece i at the current progress (null if the line hasn't reached it yet).
  function visible(i) {
    const c = lines[i];
    if (progress >= 1) return c;
    let start = 0; for (let k = 0; k < i; k++) start += lengths[k];
    let left = progress * total - start;
    if (left <= 0) return null;
    if (left >= lengths[i]) return c;
    const out = [c[0]];
    for (let k = 1; k < c.length; k++) {
      const d = step(c[k - 1], c[k]);
      if (d >= left) { const f = d ? left / d : 0; out.push([c[k - 1][0] + (c[k][0] - c[k - 1][0]) * f, c[k - 1][1] + (c[k][1] - c[k - 1][1]) * f]); break; }
      out.push(c[k]); left -= d;
    }
    return out.length > 1 ? out : null;
  }
  // The other way to go: always whole, thinner, wearing its own ice so the two can be compared at a glance.
  const OTHER = { 'other-casing': 1, 'other-line': 1 };
  let otherOn = true; // off while your own road has low risk: then there is nothing to compare
  function fadeOther(want, ms) {
    if (!installed) return;
    const on = want && otherOn;
    for (const [id, o] of Object.entries(OTHER)) { map.setPaintProperty(id, 'line-opacity-transition', { duration: ms, delay: 0 }); map.setPaintProperty(id, 'line-opacity', on ? o : 0); }
  }
  function buildOther() {
    otherData = { type: 'FeatureCollection', features: others.map((s, i) => ({ type: 'Feature', id: i, properties: { i }, geometry: { type: 'LineString', coordinates: simplifyLine(s.coords, 25).map(([lat, lon]) => [lon, lat]) } })) };
    if (installed) map.getSource('other').setData(otherData);
  }
  const pointAt = (f) => { let left = f * total; for (let i = 0; i < lines.length; i++) { if (left <= lengths[i]) return lines[i][Math.round((left / (lengths[i] || 1)) * (lines[i].length - 1))]; left -= lengths[i]; } return lines.at(-1).at(-1); };
  function nameEnds() {
    const mine = pinsOn ? names.filter(Boolean) : [];
    for (const [id, field] of towns) map.setLayoutProperty(id, 'text-field', mine.length && /state/.test(id) ? '' : mine.length ? ['case', ['in', ['coalesce', ['get', 'name_en'], ['get', 'name']], ['literal', mine]], '', field] : field);
  }
  function build() {
    const features = [];
    segments.forEach((s, i) => {
      const c = visible(i);
      if (c) features.push({ type: 'Feature', id: i, properties: { i }, geometry: { type: 'LineString', coordinates: c.map(([lat, lon]) => [lon, lat]) } });
    });
    routeData = { type: 'FeatureCollection', features };
    // Which way the road leaves: the name goes on the other side.
    const pt = (kind, c, next) => { const below = next[0] > c[0]; return { type: 'Feature', properties: { kind, name: names[kind === 'start' ? 0 : 1] || '', anchor: below ? 'top' : 'bottom', offset: [0, below ? 0.95 : -0.95] }, geometry: { type: 'Point', coordinates: [c[1], c[0]] } }; };
    pinData = { type: 'FeatureCollection', features: pinsOn && segments.length ? [
      pt('start', lines[0][0], pointAt(0.12)), ...(progress >= 1 ? [pt('end', lines.at(-1).at(-1), pointAt(0.88))] : []),
    ] : [] };
    if (installed) { map.getSource('route').setData(routeData); map.getSource('pins').setData(pinData); }
  }
  // Colors live beside the shapes, so a new hour only recolors: nothing is re-sent or re-cut.
  function applyPaint() {
    if (!installed || !lastColors) return;
    others.forEach((s, i) => {
      if (!lastColors[segments.length + i]) return;
      const color = mixHex(lastColors[segments.length + i], night ? NIGHT.land : DAY.land, 0.28); if (paintedOther[i] === color) return; // paler, so the road you're on leads
      paintedOther[i] = color; map.setFeatureState({ source: 'other', id: i }, { color });
    });
    segments.forEach((s, i) => {
      const next = { color: lastColors[i], sel: lastSel && s.road === lastSel ? 1 : 0, dim: lastSel && s.road !== lastSel ? 1 : 0, ice: ice[i] ? 1 : 0 };
      const now = painted[i];
      if (now && now.color === next.color && now.sel === next.sel && now.dim === next.dim && now.ice === next.ice) return;
      painted[i] = next;
      map.setFeatureState({ source: 'route', id: i }, next);
    });
  }

  /* ---------- the 3D drive ---------- */
  let riding = false; let ice = []; let path = null;
  // Two versions of the route, cut into even steps: the road itself for the car, and a smoothed one for the camera.
  const STEPS = 1600;
  function makePath() {
    const pts = []; const seg = [];
    let i = 0; let k = 1; let done = 0; // done: length before the current line
    let from = 0; // length used up inside line i
    for (let n = 0; n <= STEPS; n++) {
      const want = (n / STEPS) * total;
      for (;;) {
        const c = lines[i]; const d = step(c[k - 1], c[k]);
        if (done + from + d >= want || (i === lines.length - 1 && k === c.length - 1)) {
          const t = d ? Math.max(0, Math.min(1, (want - done - from) / d)) : 0;
          pts.push([c[k - 1][0] + (c[k][0] - c[k - 1][0]) * t, c[k - 1][1] + (c[k][1] - c[k - 1][1]) * t]); seg.push(i);
          break;
        }
        from += d; k++;
        if (k >= c.length) { done += lengths[i]; from = 0; i++; k = 1; }
      }
    }
    let cam = pts;
    for (let pass = 0; pass < 2; pass++) { // running average, shrinking to nothing at both ends
      const W = Math.round(STEPS / 70); const src = cam;
      cam = src.map((_, n) => {
        const w = Math.min(W, n, STEPS - n); let a = 0; let b = 0;
        for (let q = n - w; q <= n + w; q++) { a += src[q][0]; b += src[q][1]; }
        return [a / (2 * w + 1), b / (2 * w + 1)];
      });
    }
    path = { pts, seg, cam };
  }
  const along = (arr, f) => { const x = Math.max(0, Math.min(1, f)) * STEPS; const n = Math.min(STEPS - 1, Math.floor(x)); const t = x - n; return [arr[n][0] + (arr[n + 1][0] - arr[n][0]) * t, arr[n][1] + (arr[n + 1][1] - arr[n][1]) * t]; };
  const heading = (arr, f0, f1) => { const a = along(arr, f0); const b = along(arr, f1); return (Math.atan2((b[1] - a[1]) * Math.cos((a[0] * Math.PI) / 180), b[0] - a[0]) * 180) / Math.PI; };

  return {
    ready,
    map,
    freeze,
    setSensors(list) {
      sensorAll = { type: 'FeatureCollection', features: list.map((s, k) => ({ type: 'Feature', properties: { k, key: s.key === 'ice' ? 'ice' : s.key === 'wet' && s.f <= 32.5 ? 'cold' : 'ok', label: degrees(s.f) }, geometry: { type: 'Point', coordinates: [s.lon, s.lat] } })) };
      thinSensors();
    },
    showZoom(on) { if (on && !map.hasControl(nav)) map.addControl(nav, 'bottom-right'); if (!on && map.hasControl(nav)) map.removeControl(nav); },
    setTheme(t) {
      const was = night; night = t === 'dark';
      popup.remove();
      if (was !== night || tone !== +night) setTone(+night);
    },
    setTone, useGlobe,
    // Where the car is (its spot on the road, which piece, which way it points) and where the camera looks, f of the way along.
    pathAt(f) {
      if (!path) makePath();
      return { car: along(path.pts, f), seg: path.seg[Math.round(Math.max(0, Math.min(1, f)) * STEPS)], cam: along(path.cam, f), turn: heading(path.pts, f - 0.002, f + 0.004), look: heading(path.cam, f - 0.004, f + 0.016) };
    },
    rideMode(on, icy = []) {
      riding = on; ice = icy; popup.remove();
      if (!installed) return;
      const w = [30, 24, 15]; // the widths must keep reading each road's state, or the map library trips over the change
      const pick = (a, b) => ['case', ['==', ['coalesce', ['feature-state', 'sel'], 0], 1], a, b];
      map.setPaintProperty('route-shadow', 'line-width', on ? pick(w[0], w[0]) : pick(17, 14));
      map.setPaintProperty('route-casing', 'line-width', on ? pick(w[1], w[1]) : pick(14, 11));
      map.setPaintProperty('route-line', 'line-width', on ? pick(w[2], w[2]) : pick(9, 6.5));
      map.setLayoutProperty('route-gloss', 'visibility', on ? 'visible' : 'none');
      for (const id of ['other-casing', 'other-line', 'other-hit']) map.setLayoutProperty(id, 'visibility', on ? 'none' : 'visible');
      freeze.setWash(on ? 0.55 : 1);
      if (map.getLayer('building-3d')) map.setLayoutProperty('building-3d', 'visibility', on ? 'visible' : 'none');
      if (map.getLayer('poi_r1')) map.setLayoutProperty('poi_r1', 'visibility', on ? 'none' : 'visible');
      for (const h of ['dragPan', 'scrollZoom', 'touchZoomRotate', 'doubleClickZoom', 'boxZoom', 'keyboard']) map[h][on ? 'disable' : 'enable']();
      if (!on) { map.touchZoomRotate.disableRotation(); map.keyboard.disableRotation(); }
      applyPaint();
    },
    setRoute(segs, withPins, other = [], ends = []) {
      cancelAnimationFrame(revealRaf); progress = 1;
      if (installed) { map.removeFeatureState({ source: 'route' }); map.removeFeatureState({ source: 'other' }); }
      painted = []; paintedOther = []; ice = [];
      segments = segs; others = other;
      pinsOn = withPins; const was = names.join('|'); names = withPins ? ends : [];
      if (installed && names.join('|') !== was) nameEnds();
      lastColors = null; lastSel = null;
      popup.remove();
      measure();
      build(); buildOther(); fadeOther(true, 0);
    },
    showOther(on, ms = 220) { if (on === otherOn) return; otherOn = on; if (progress >= 1) fadeOther(true, ms); },
    // Draw the route from start to finish along the roads, like ink, then drop the end pin.
    reveal(ms = 1100) {
      cancelAnimationFrame(revealRaf);
      if (!segments.length || !total) { progress = 1; return; }
      const t0 = performance.now();
      const ease = (x) => 1 - Math.pow(1 - x, 3);
      const frame = (now) => {
        const x = Math.max(0, Math.min(1, (now - t0) / ms));
        progress = ease(x);
        build();
        if (x < 1) revealRaf = requestAnimationFrame(frame); else fadeOther(true, 600);
      };
      progress = 0; build(); fadeOther(false, 0); // your road first, then the other one
      revealRaf = requestAnimationFrame(frame);
    },
    settle() { cancelAnimationFrame(revealRaf); if (progress < 1) { progress = 1; build(); fadeOther(true, 0); } },
    // colors[i] (hex) for each segment, then for each stretch of the other way; selected road name or null
    paint(colors, selected) { lastColors = colors; lastSel = selected; applyPaint(); },
    fit(segs, padding, animate, ms = 900) {
      if (!segs.length) return;
      const b = new maplibregl.LngLatBounds();
      for (const s of segs) for (const [lat, lon] of s.coords) b.extend([lon, lat]);
      const land = animate && map.getZoom() < 4.8 ? map.cameraForBounds(b, { padding }) : null;
      const dive = !!land && map.getZoom() + 1.5 < land.zoom; if (dive) { warm(land); diving = performance.now() + 5200; } // from the globe down to the road: slower
      map.fitBounds(b, { padding, maxZoom: 15, pitch: 0, bearing: 0, animate, duration: animate ? (dive ? 2300 : ms) : 0, easing: dive ? (x) => x * x * x * (x * (x * 6 - 15) + 10) : (x) => 1 - Math.pow(1 - x, 4) });
    },
  };
}
