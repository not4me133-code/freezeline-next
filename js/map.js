// Vector map (MapLibre GL + OpenFreeMap, free, no key). Crisp at every zoom, like the big map apps.
// Routes are drawn under the place labels with a soft shadow and a casing. Light and dark themes.

const STYLES = {
  light: 'https://tiles.openfreemap.org/styles/liberty',
  dark: 'https://tiles.openfreemap.org/styles/dark',
};
const COLORS = {
  light: ['#1e8e3e', '#e8710a', '#d93025'],
  dark: ['#34a853', '#f29436', '#f2564a'], // a touch brighter so they glow on a dark map
};

export function createMap(container, { onSegmentClick, tooltip, theme = 'light' }) {
  let current = theme;
  const map = new maplibregl.Map({
    container,
    style: STYLES[current],
    center: [-78.82, 42.93],
    zoom: 10,
    attributionControl: false,
    dragRotate: false,
    pitchWithRotate: false,
    fadeDuration: 0,
  });
  map.touchZoomRotate.disableRotation();
  map.addControl(new maplibregl.AttributionControl({
    compact: true,
    customAttribution: 'Weather <a href="https://open-meteo.com/">Open-Meteo</a> · Routes <a href="https://project-osrm.org/">OSRM</a>',
  }), 'bottom-left');
  const nav = new maplibregl.NavigationControl({ showCompass: false });

  let segments = [];
  let routeData = { type: 'FeatureCollection', features: [] };
  let pinData = { type: 'FeatureCollection', features: [] };
  // Route draw-in: how much of the route (0..1 of its length) is on screen, plus the last paint.
  let progress = 1;
  let lengths = []; let total = 0;
  let lastColors = null; let lastSel = null; let pinsOn = false; let revealRaf = 0;
  // Storm story: a car driving the route, with the road still ahead of it dimmed.
  let car = null; let aheadData = { type: 'FeatureCollection', features: [] };
  const popup = new maplibregl.Popup({ closeButton: false, closeOnClick: true, offset: 10, className: 'seg-pop', maxWidth: '260px' });

  // Runs on the first style and again after every theme switch (a new style drops our layers).
  function install() {
    calmBasemap(map, current);
    // Draw the route above every road and area layer, but under the labels. (Some styles mix early
    // label layers in between road layers, so "first label" is not enough.)
    const layers = map.getStyle().layers;
    let lastShape = -1;
    layers.forEach((l, k) => { if (l.type !== 'symbol') lastShape = k; });
    const firstSymbol = layers.slice(lastShape + 1).find((l) => l.type === 'symbol')?.id;
    const dark = current === 'dark';
    map.addSource('route', { type: 'geojson', data: routeData });
    map.addSource('pins', { type: 'geojson', data: pinData });
    const dim = ['case', ['==', ['get', 'dim'], 1], 0.35, 1];
    const c = COLORS[current];
    map.addLayer({ id: 'route-shadow', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': dark ? '#000000' : '#3c4043', 'line-opacity': ['*', dark ? 0.5 : 0.22, dim], 'line-width': ['case', ['==', ['get', 'sel'], 1], 17, 14], 'line-blur': 3 } }, firstSymbol);
    map.addLayer({ id: 'route-casing', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': dark ? '#0d0f12' : '#ffffff', 'line-opacity': dim, 'line-width': ['case', ['==', ['get', 'sel'], 1], 14, 11] } }, firstSymbol);
    map.addLayer({ id: 'route-line', type: 'line', source: 'route', layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: {
        'line-color': ['coalesce', ['get', 'color'], c[0]],
        'line-opacity': dim,
        'line-width': ['case', ['==', ['get', 'sel'], 1], 9, 6.5],
      } }, firstSymbol);
    map.addSource('ahead', { type: 'geojson', data: aheadData });
    map.addLayer({ id: 'route-ahead', type: 'line', source: 'ahead', layout: { 'line-cap': 'round', 'line-join': 'round' },
      paint: { 'line-color': dark ? '#14171b' : '#ffffff', 'line-opacity': dark ? 0.5 : 0.55, 'line-width': 7 } }, firstSymbol);
    const fg = dark ? '#e8eaed' : '#1f1f1f';
    const bg = dark ? '#202124' : '#ffffff';
    map.addLayer({ id: 'pins', type: 'circle', source: 'pins', paint: {
      'circle-radius': 7,
      'circle-color': ['match', ['get', 'kind'], 'end', fg, bg],
      'circle-stroke-color': ['match', ['get', 'kind'], 'end', bg, fg],
      'circle-stroke-width': 3.5,
    } });
    // Start with the credits collapsed to the small (i) button, like other map apps.
    map.getContainer().querySelector('.maplibregl-ctrl-attrib')?.classList.remove('maplibregl-compact-show');
  }

  // Start as soon as the style is ready (not after every tile downloads), so slow phones never see an empty app.
  const ready = new Promise((resolve) => map.once('style.load', () => { install(); resolve(); }));

  map.on('mouseenter', 'route-line', () => { map.getCanvas().style.cursor = 'pointer'; });
  map.on('mouseleave', 'route-line', () => { map.getCanvas().style.cursor = ''; });
  map.on('click', 'route-line', (e) => {
    const seg = segments[e.features[0].properties.i];
    popup.setLngLat(e.lngLat).setHTML(tooltip(seg)).addTo(map);
    onSegmentClick(seg);
  });

  // Length of each piece of road, in rough screen-independent units, so the line draws at an even speed.
  const step = (a, b) => Math.hypot((b[1] - a[1]) * Math.cos((a[0] * Math.PI) / 180), b[0] - a[0]);
  function measure() {
    lengths = segments.map((s) => { let L = 0; for (let k = 1; k < s.coords.length; k++) L += step(s.coords[k - 1], s.coords[k]); return L; });
    total = lengths.reduce((x, y) => x + y, 0);
  }
  // The visible part of piece i at the current progress (null if the line hasn't reached it yet).
  function visible(i) {
    const c = segments[i].coords;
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
  function build() {
    const features = [];
    segments.forEach((s, i) => {
      const c = visible(i);
      if (!c) return;
      features.push({ type: 'Feature', properties: {
        i, color: lastColors?.[i], sel: lastSel && s.road === lastSel ? 1 : 0, dim: lastSel && s.road !== lastSel ? 1 : 0,
      }, geometry: { type: 'LineString', coordinates: c.map(([lat, lon]) => [lon, lat]) } });
    });
    routeData = { type: 'FeatureCollection', features };
    const pt = (c) => ({ type: 'Point', coordinates: [c[1], c[0]] });
    pinData = { type: 'FeatureCollection', features: pinsOn && segments.length ? [
      { type: 'Feature', properties: { kind: 'start' }, geometry: pt(segments[0].coords[0]) },
      ...(progress >= 1 ? [{ type: 'Feature', properties: { kind: 'end' }, geometry: pt(segments.at(-1).coords.at(-1)) }] : []),
    ] : [] };
  }
  const push = () => { map.getSource('route')?.setData(routeData); map.getSource('pins')?.setData(pinData); };

  return {
    ready,
    map,
    showZoom(on) { if (on && !map.hasControl(nav)) map.addControl(nav, 'bottom-right'); if (!on && map.hasControl(nav)) map.removeControl(nav); },
    setTheme(theme) {
      if (theme === current) return;
      current = theme;
      popup.remove();
      map.setStyle(STYLES[theme], { diff: false });
      map.once('style.load', install);
    },
    setRoute(segs, withPins) {
      segments = segs;
      pinsOn = withPins;
      lastColors = null; lastSel = null;
      popup.remove();
      measure();
      build();
      push();
    },
    // Draw the route from start to finish along the roads, like ink, then drop the end pin.
    reveal(ms = 1100) {
      cancelAnimationFrame(revealRaf);
      if (!segments.length || !total) { progress = 1; return; }
      const t0 = performance.now();
      const ease = (x) => 1 - Math.pow(1 - x, 3);
      const frame = (now) => {
        const x = Math.min(1, (now - t0) / ms);
        progress = ease(x);
        build(); push();
        if (x < 1) revealRaf = requestAnimationFrame(frame);
      };
      progress = 0; build(); push();
      revealRaf = requestAnimationFrame(frame);
    },
    // Put the car f (0..1) of the way along the route, by distance; null removes it. Returns the piece of road it's on.
    carAt(f) {
      if (f == null || !segments.length) {
        car?.remove(); car = null;
        aheadData = { type: 'FeatureCollection', features: [] };
        map.getSource('ahead')?.setData(aheadData);
        return -1;
      }
      let left = Math.max(0, Math.min(1, f)) * total; let i = 0;
      while (i < segments.length - 1 && left > lengths[i]) { left -= lengths[i]; i++; }
      const c = segments[i].coords; let p = c.at(-1); let k = 1;
      for (; k < c.length; k++) {
        const d = step(c[k - 1], c[k]);
        if (d >= left) { const t = d ? left / d : 0; p = [c[k - 1][0] + (c[k][0] - c[k - 1][0]) * t, c[k - 1][1] + (c[k][1] - c[k - 1][1]) * t]; break; }
        left -= d;
      }
      const rest = [p, ...c.slice(k), ...segments.slice(i + 1).flatMap((s) => s.coords)].map(([lat, lon]) => [lon, lat]);
      aheadData = rest.length > 1 ? { type: 'Feature', properties: {}, geometry: { type: 'LineString', coordinates: rest } } : { type: 'FeatureCollection', features: [] };
      map.getSource('ahead')?.setData(aheadData);
      if (!car) {
        const el = document.createElement('div');
        el.className = 'car-pin';
        el.innerHTML = '<svg class="ico" aria-hidden="true"><use href="#i-car"/></svg>';
        car = new maplibregl.Marker({ element: el });
      }
      car.setLngLat([p[1], p[0]]).addTo(map);
      return i;
    },
    // colors[i] (hex) for each segment; selected road name or null
    paint(colors, selected) {
      lastColors = colors; lastSel = selected;
      build(); push();
    },
    fit(segs, padding, animate) {
      if (!segs.length) return;
      const b = new maplibregl.LngLatBounds();
      for (const s of segs) for (const [lat, lon] of s.coords) b.extend([lon, lat]);
      map.fitBounds(b, { padding, maxZoom: 15, animate, duration: animate ? 900 : 0, easing: (x) => 1 - Math.pow(1 - x, 4) });
    },
  };
}

// Quiet the basemap so the route colors carry the meaning.
function calmBasemap(map, theme) {
  const dark = theme === 'dark';
  const set = (id, prop, value) => { try { map.setPaintProperty(id, prop, value); } catch { /* layer lacks this property */ } };
  for (const layer of map.getStyle().layers) {
    const id = layer.id;
    // Hide clutter: road shields, one-way arrows, 3D buildings, bus stops and small shop icons. Major landmarks stay.
    if ((layer.type === 'symbol' && /shield|oneway|poi_transit|poi_r20|poi_r7/.test(id)) || layer.type === 'fill-extrusion') {
      map.setLayoutProperty(id, 'visibility', 'none');
      continue;
    }
    if (layer.type === 'background') set(id, 'background-color', dark ? '#14171b' : '#f4f5f7');
    if (layer.type === 'line' && layer['source-layer'] === 'transportation') {
      const casing = /casing/.test(id);
      set(id, 'line-color', dark ? (casing ? '#1b1e23' : '#363b43') : (casing ? '#d5d8dc' : '#ffffff'));
    }
    if (layer.type === 'fill' && /building/.test(id)) set(id, 'fill-color', dark ? '#1d2025' : '#e9ebee');
    if (dark && layer.type === 'fill' && /^water$/.test(id)) set(id, 'fill-color', '#16222f');
    if (layer.type === 'fill' && /landuse_(residential|commercial|industrial|retail)|^landuse$|hospital|school/.test(id)) set(id, 'fill-color', dark ? '#181b1f' : '#f1f2f4');
    if (dark && layer.type === 'fill' && /park|wood|grass/.test(id)) set(id, 'fill-color', '#16211b');
    if (dark && layer.type === 'symbol') { set(id, 'text-color', '#9aa0a6'); set(id, 'text-halo-color', '#14171b'); }
  }
}
