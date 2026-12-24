// The freeze line: where the road surface crosses 32°F, moving hour by hour over the map.
// A coarse grid of live forecasts is turned into road temperatures (road.js), smoothed, and handed to the
// graphics chip as one small sheet for the moment on screen. The chip draws the line from it, so it glides.
import { roadTemps, ROAD_VARS } from './road.js';
import { overLimit } from './live.js';
import { freezing } from './units.js';

const BUDGET = 180; const WIDE = 240; // forecast points for one view, and for a whole country
// The free weather service allows each visitor 600 points a minute, 5,000 an hour, 10,000 a day.
// The line takes at most its share, so there is always plenty left for the drive itself.
const SHARE = [[61e3, 420], [36e5, 2400], [864e5, 5000]];
const MIN_SPAN = 3.2; // degrees: weather models are coarse, so a short drive still looks at its whole region
const PAST = 14; const AHEAD = 62; // hours: enough behind for the road's memory, enough ahead for a long drive
const FRESH_MS = 30 * 60 * 1000;
const UP = 3; // smooth the grid this much finer before it reaches the chip

/** The grid for a view: a bit wider than the screen, so small pans don't need new weather. */
export function planGrid({ w, s, e, n }) {
  const wide = e - w > 25; const extra = wide ? 1.14 : 1.5; const budget = wide ? WIDE : BUDGET;
  const cx = (w + e) / 2; const cy = (s + n) / 2; const squash = Math.cos((cy * Math.PI) / 180);
  const spanY = Math.max(MIN_SPAN, (n - s) * extra); const spanX = Math.max(MIN_SPAN / squash, (e - w) * extra);
  const ratio = (spanX * squash) / spanY;
  const rows = Math.max(7, Math.min(24, Math.floor(Math.sqrt(budget / ratio)))); const cols = Math.max(7, Math.floor(budget / rows));
  const s2 = Math.max(-80, cy - spanY / 2); const n2 = Math.min(80, cy + spanY / 2);
  return { w: Math.max(-179.9, cx - spanX / 2), e: Math.min(179.9, cx + spanX / 2), s: s2, n: n2, cols, rows };
}
export const covers = (g, v) => !!g && v.w >= g.w && v.e <= g.e && v.s >= g.s && v.n <= g.n;

/** Catmull-Rom: finer values that still pass through the forecast points. */
export function refine(src, cols, rows, up) {
  const C = (cols - 1) * up + 1; const R = (rows - 1) * up + 1; const out = new Float32Array(C * R);
  const w = (t) => [((2 - t) * t - 1) * t / 2, ((3 * t - 5) * t * t + 2) / 2, ((4 - 3 * t) * t + 1) * t / 2, (t - 1) * t * t / 2];
  const cl = (v, m) => (v < 0 ? 0 : v > m ? m : v);
  for (let y = 0; y < R; y++) {
    const r0 = Math.floor(y / up); const wy = w((y % up) / up);
    for (let x = 0; x < C; x++) {
      const c0 = Math.floor(x / up); const wx = w((x % up) / up); let v = 0;
      for (let j = 0; j < 4; j++) { const row = cl(r0 + j - 1, rows - 1) * cols; for (let i = 0; i < 4; i++) v += wy[j] * wx[i] * src[row + cl(c0 + i - 1, cols - 1)]; }
      out[y * C + x] = v;
    }
  }
  return { data: out, cols: C, rows: R };
}

const store = (k, v) => { try { if (v === undefined) return JSON.parse(localStorage.getItem(k) || 'null'); localStorage.setItem(k, JSON.stringify(v)); } catch {} return null; };
let mine = []; // what this tab spent, in case storage is blocked or full
const ledger = () => { // [when, points], for a day
  const x = store('fl:spent'); const all = (Array.isArray(x) ? x : []).filter(Array.isArray);
  return [...all, ...mine.filter(([t, n]) => !all.some((k) => k[0] === t && k[1] === n))];
};
const spend = (n, now = Date.now()) => { mine = [...mine.filter(([t]) => now - t < 864e5), [now, n]]; store('fl:spent', ledger().filter(([t]) => now - t < 864e5)); return now; };
const refund = (n, at) => { const not = ([t, k]) => t !== at || k !== n; const kept = ledger().filter(not); mine = mine.filter(not); store('fl:spent', kept); };
/** How long to wait before asking for n more points. */
export function holdFor(n, now = Date.now(), log = ledger()) {
  let wait = 0;
  for (const [span, max] of SHARE) {
    const recent = log.filter(([t]) => t < now + 5e3 && now - t < span); // entries from a clock set ahead don't count
    let used = recent.reduce((x, [, k]) => x + k, 0);
    for (const [t, k] of recent) { if (used + n <= max) break; used -= k; wait = Math.max(wait, t + span - now); }
  }
  return wait;
}

// The last few grids stay on this device for half an hour, so a reload or a second look costs nothing.
const KEPT = 4;
export function pack(temps) {
  const len = temps[0].length; const a = new Int16Array(temps.length * len);
  temps.forEach((t, i) => { for (let h = 0; h < len; h++) a[i * len + h] = t[h] == null ? -32768 : Math.round(t[h] * 100); });
  const b = new Uint8Array(a.buffer); let s = ''; for (let i = 0; i < b.length; i += 8192) s += String.fromCharCode(...b.subarray(i, i + 8192));
  return btoa(s);
}
export function unpack(text, len) {
  const a = new Int16Array(Uint8Array.from(atob(text), (c) => c.charCodeAt(0)).buffer);
  return Array.from({ length: a.length / len }, (_, i) => Array.from(a.subarray(i * len, (i + 1) * len), (v) => (v === -32768 ? null : v / 100)));
}
const fresh = (at) => Date.now() - at < FRESH_MS;
const keptGrids = () => { const x = store('fl:grids'); return (Array.isArray(x) ? x : []).filter((k) => k?.g && fresh(k.at)); };
function keepGrid(g, t0, temps) { store('fl:grids', [{ g, t0, len: temps[0].length, at: Date.now(), b: pack(temps) }, ...keptGrids()].slice(0, KEPT)); }
function recall(fits) {
  const x = keptGrids().find((k) => fits(k.g)); if (!x) return null;
  try { return build(x.g, Array.from({ length: x.len }, (_, h) => x.t0 + h * 3600), unpack(x.b, x.len), x.at); } catch { return null; }
}

async function fetchGrid(g, signal) {
  const la = []; const lo = [];
  for (let r = 0; r < g.rows; r++) for (let c = 0; c < g.cols; c++) { la.push((g.s + ((g.n - g.s) * r) / (g.rows - 1)).toFixed(2)); lo.push((g.w + ((g.e - g.w) * c) / (g.cols - 1)).toFixed(2)); }
  const res = await fetch(`https://api.open-meteo.com/v1/forecast?latitude=${la}&longitude=${lo}&hourly=${ROAD_VARS}&past_hours=${PAST}&forecast_hours=${AHEAD}&timeformat=unixtime`, { signal: AbortSignal.any ? AbortSignal.any([signal, AbortSignal.timeout(20000)]) : signal });
  if (res.status === 429) throw await overLimit(res);
  if (!res.ok) throw new Error(`Weather service answered ${res.status}`);
  const d = await res.json(); const all = d[0].hourly.time; const temps = d.map((p) => roadTemps(p.hourly));
  const grid = build(g, all, temps, Date.now()); keepGrid(g, all[0], temps);
  return grid;
}

function build(g, all, temps, fetched) {
  const times = [];
  const hours = []; // one refined sheet per hour; the first ones only feed the road's memory
  let fine;
  for (let h = 0; h < all.length; h++) {
    const flat = new Float32Array(temps.length); let sum = 0; let k = 0;
    temps.forEach((t, i) => { const v = t[h]; flat[i] = v ?? NaN; if (v != null) { sum += v; k++; } });
    if (k < flat.length / 2) { if (hours.length) break; continue; }
    times.push(all[h]);
    for (let i = 0; i < flat.length; i++) if (Number.isNaN(flat[i])) flat[i] = sum / k;
    fine = refine(flat, g.cols, g.rows, UP); hours.push(fine.data);
  }
  if (!hours.length) throw new Error('No forecast here');
  const data = new Float32Array(fine.cols * fine.rows * hours.length);
  hours.forEach((x, h) => data.set(x, h * x.length));
  return { ...g, times, data, C: fine.cols, R: fine.rows, H: hours.length, fetched };
}

// The map hands us its own projection, so the same line lies flat on a drive and wraps around the globe on the home screen.
const vert = (sd) => `#version 300 es
${sd.vertexShaderPrelude}
${sd.define}
in vec2 a_pos; in vec2 a_uv; out highp vec2 v_uv;
void main() { v_uv = a_uv; gl_Position = projectTile(a_pos); }`;
const NX = 64; const NY = 40; // the sheet is cut into small pieces so it can bend
const FRAG = `#version 300 es
precision highp float; precision highp sampler2D;
uniform sampler2D u_t; uniform float u_px; uniform float u_show; uniform float u_wash;
uniform vec3 u_ice; uniform vec3 u_line; uniform vec3 u_case;
in highp vec2 v_uv; out vec4 color;
// Cubic B-spline over 16 exact reads. The chip's own smoothing works in steps of 1/256, which frays the line up close.
vec4 cubic(float f) { float g = 1.0 - f; float f2 = f * f; float f3 = f2 * f; return vec4(g * g * g, 4.0 - 6.0 * f2 + 3.0 * f3, 1.0 + 3.0 * f + 3.0 * f2 - 3.0 * f3, f3) / 6.0; }
float road(vec2 uv) {
  ivec2 top = textureSize(u_t, 0) - 1; vec2 p = uv * vec2(top); vec2 b = floor(p); ivec2 i = ivec2(b); vec4 wx = cubic(p.x - b.x); vec4 wy = cubic(p.y - b.y); float t = 0.0;
  for (int y = 0; y < 4; y++) { float r = 0.0; for (int x = 0; x < 4; x++) r += wx[x] * texelFetch(u_t, clamp(i + ivec2(x - 1, y - 1), ivec2(0), top), 0).r; t += wy[y] * r; }
  return t;
}
void main() {
  vec2 uv = v_uv;
  vec2 m = min(uv, 1.0 - uv); float edge = smoothstep(0.0, 0.09, min(m.x, m.y));
  if (edge <= 0.0) discard;
  float t = road(clamp(uv, 0.0, 1.0));
  float d = t / max(length(vec2(dFdx(t), dFdy(t))), 1e-5) / u_px; // screen pixels from the line; minus = frozen side
  float frozen = smoothstep(0.75, -0.75, d);
  float shore = exp(min(d, 0.0) / 30.0); // the wash is deepest at the line, like a shoreline
  float wash = frozen * (0.055 + 0.06 * smoothstep(0.0, -14.0, t) + 0.26 * shore) * u_wash;
  float line = 1.0 - smoothstep(0.9, 1.9, abs(d)); float halo = 1.0 - smoothstep(2.0, 3.6, abs(d));
  vec4 c = vec4(u_ice, 1.0) * wash;
  c = mix(c, vec4(u_case, 1.0), halo * 0.85); c = mix(c, vec4(u_line, 1.0), line);
  color = c * edge * u_show;
}`;
const latAt = (y) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI; // map height back to latitude
const hex = (h) => [1, 3, 5].map((k) => parseInt(h.slice(k, k + 2), 16) / 255);
const mixv = (a, b, f) => a.map((v, k) => v + (b[k] - v) * f);
const LOOK = { ice: ['#4b9be0', '#3d8fd6'], line: ['#1769c4', '#7cc4ff'], case: ['#ffffff', '#0b1118'] }; // [day, night]

export function createFreezeLine(map, { still = false, onStatus = () => {} } = {}) {
  let grid = null; let dirty = false; // grid waiting to be sent to the chip
  let at = Date.now() / 1000; let goal = at; let raf = 0; // the moment on screen, and the one we're gliding to
  let on = true; let show = 0; let night = 0; let wash = 1;
  let ctrl = null; let job = 0; let rest = 0; let asking = null; // asking: the grid on its way
  let gl; let buf; let idx; let tex; let sheet; let sheetAt = -1; const progs = new Map(); // one program per projection
  const el = document.createElement('span'); el.className = 'freeze-tag'; el.textContent = freezing(); el.setAttribute('aria-hidden', 'true');
  const tag = new maplibregl.Marker({ element: el, anchor: 'center' }); let tagAt = null; let tagOn = false;

  const layer = {
    id: 'freeze', type: 'custom', renderingMode: '2d',
    onAdd(_, g) {
      gl = g; if (!(gl instanceof WebGL2RenderingContext)) { gl = null; return; }
      progs.clear(); buf = gl.createBuffer(); idx = gl.createBuffer(); tex = gl.createTexture(); dirty = !!grid; sheetAt = -1;
      const ix = []; for (let j = 0; j < NY; j++) for (let i = 0; i < NX; i++) { const a = j * (NX + 1) + i; const b = a + NX + 1; ix.push(a, a + 1, b, a + 1, b + 1, b); }
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idx); gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, new Uint16Array(ix), gl.STATIC_DRAW);
    },
    render(_, args) {
      if (!gl || !grid || show <= 0.002) return;
      const p = program(args.shaderData); if (!p) return;
      const { prog, U } = p; const pd = args.defaultProjectionData;
      gl.bindVertexArray(null); gl.useProgram(prog); gl.activeTexture(gl.TEXTURE0); gl.bindTexture(gl.TEXTURE_2D, tex);
      const z = hourAt(at);
      if (dirty || z !== sheetAt) { // this moment's temperatures, blended between two hours
        const N = grid.C * grid.R; const z0 = Math.min(grid.H - 1, Math.floor(z)); const z1 = Math.min(grid.H - 1, z0 + 1); const f = z - z0;
        if (sheet?.length !== N) sheet = new Float32Array(N);
        for (let i = 0; i < N; i++) sheet[i] = grid.data[z0 * N + i] * (1 - f) + grid.data[z1 * N + i] * f;
        for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.NEAREST], [gl.TEXTURE_MAG_FILTER, gl.NEAREST], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, k, v);
        gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false); gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false); gl.pixelStorei(gl.UNPACK_ALIGNMENT, 4);
        gl.texImage2D(gl.TEXTURE_2D, 0, gl.R32F, grid.C, grid.R, 0, gl.RED, gl.FLOAT, sheet); sheetAt = z;
      }
      if (dirty) {
        const a = maplibregl.MercatorCoordinate.fromLngLat([grid.w, grid.s]); const b = maplibregl.MercatorCoordinate.fromLngLat([grid.e, grid.n]);
        gl.bindBuffer(gl.ARRAY_BUFFER, buf); const v = []; for (let j = 0; j <= NY; j++) for (let i = 0; i <= NX; i++) { const y = a.y + ((b.y - a.y) * j) / NY; v.push(a.x + ((b.x - a.x) * i) / NX, y, i / NX, (latAt(y) - grid.s) / (grid.n - grid.s)); }
        gl.bufferData(gl.ARRAY_BUFFER, new Float32Array(v), gl.STATIC_DRAW);
        dirty = false;
      }
      gl.uniformMatrix4fv(U.projection_matrix, false, pd.mainMatrix); gl.uniformMatrix4fv(U.projection_fallback_matrix, false, pd.fallbackMatrix);
      gl.uniform4f(U.projection_tile_mercator_coords, ...pd.tileMercatorCoords); gl.uniform4f(U.projection_clipping_plane, ...pd.clippingPlane); gl.uniform1f(U.projection_transition, pd.projectionTransition);
      gl.uniform1i(U.t, 0);
      gl.uniform1f(U.px, map.getPixelRatio?.() || devicePixelRatio || 1); gl.uniform1f(U.show, show); gl.uniform1f(U.wash, wash);
      for (const k of ['ice', 'line', 'case']) gl.uniform3fv(U[k], mixv(hex(LOOK[k][0]), hex(LOOK[k][1]), night));
      gl.bindBuffer(gl.ARRAY_BUFFER, buf); for (const [k, name] of ['a_pos', 'a_uv'].entries()) { const loc = gl.getAttribLocation(prog, name); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 16, k * 8); }
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE);
      gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idx); gl.drawElements(gl.TRIANGLES, NX * NY * 6, gl.UNSIGNED_SHORT, 0);
      gl.bindTexture(gl.TEXTURE_2D, null);
    },
  };

  function program(sd) {
    if (progs.has(sd.variantName)) return progs.get(sd.variantName);
    const sh = (type, src) => { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s)); return s; };
    let p = null;
    try {
      const prog = gl.createProgram(); gl.attachShader(prog, sh(gl.VERTEX_SHADER, vert(sd))); gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FRAG)); gl.linkProgram(prog);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(prog));
      p = { prog, U: Object.fromEntries(['projection_matrix', 'projection_fallback_matrix', 'projection_tile_mercator_coords', 'projection_clipping_plane', 'projection_transition', 't', 'px', 'show', 'wash', 'ice', 'line', 'case'].map((k) => [k, gl.getUniformLocation(prog, `u_${k}`)])) };
    } catch (e) { console.warn('Freeze line off:', e.message); }
    progs.set(sd.variantName, p); return p;
  }

  const hourAt = (sec) => Math.max(0, Math.min(grid.H - 1, (sec - grid.times[0]) / 3600));
  /** Road temperature (°C) at a spot and moment, from the same grid the chip draws. */
  function tempAt(lat, lon, sec = at) {
    if (!grid) return null;
    const x = ((lon - grid.w) / (grid.e - grid.w)) * (grid.C - 1); const y = ((lat - grid.s) / (grid.n - grid.s)) * (grid.R - 1);
    if (x < 0 || y < 0 || x > grid.C - 1 || y > grid.R - 1) return null;
    const z = hourAt(sec); const [x0, y0, z0] = [Math.min(grid.C - 2, x | 0), Math.min(grid.R - 2, y | 0), Math.min(grid.H - 2, z | 0)]; const [fx, fy, fz] = [x - x0, y - y0, z - z0];
    const N = grid.C * grid.R; const v = (i, j, k) => grid.data[(z0 + k) * N + (y0 + j) * grid.C + x0 + i];
    const s = (k) => (v(0, 0, k) * (1 - fx) + v(1, 0, k) * fx) * (1 - fy) + (v(0, 1, k) * (1 - fx) + v(1, 1, k) * fx) * fy;
    return s(0) * (1 - fz) + s(1) * fz;
  }
  const retag = () => { el.textContent = freezing(); };
  // The little 32°F tag rides on the line: the crossing nearest to where the tag already is.
  function moveTag() {
    if (!grid || !on || show < 0.5) { if (tagOn) { tag.remove(); tagOn = false; } return; }
    const b = view(); const NX = 26; const NY = 20; const c = map.getCenter();
    const [hx, hy] = tagAt && tagAt[0] > b.w && tagAt[0] < b.e && tagAt[1] > b.s && tagAt[1] < b.n ? tagAt : b === HOME ? [-84, 33] : [c.lng + (b.e - b.w) * 0.12, c.lat + (b.n - b.s) * 0.16];
    const pts = []; for (let j = 0; j <= NY; j++) for (let i = 0; i <= NX; i++) pts.push(tempAt(b.s + ((b.n - b.s) * j) / NY, b.w + ((b.e - b.w) * i) / NX));
    let best = null; let bd = Infinity;
    const look = (p, q, x0, y0, x1, y1) => {
      if (p == null || q == null || (p <= 0) === (q <= 0)) return;
      const f = p / (p - q); const x = x0 + (x1 - x0) * f; const y = y0 + (y1 - y0) * f;
      const d = ((x - hx) / (b.e - b.w)) ** 2 + ((y - hy) / (b.n - b.s)) ** 2; if (d < bd) { bd = d; best = [x, y]; }
    };
    const X = (i) => b.w + ((b.e - b.w) * i) / NX; const Y = (j) => b.s + ((b.n - b.s) * j) / NY; const at2 = (i, j) => pts[j * (NX + 1) + i];
    for (let j = 1; j < NY; j++) for (let i = 1; i < NX; i++) { if (i < NX - 1) look(at2(i, j), at2(i + 1, j), X(i), Y(j), X(i + 1), Y(j)); if (j < NY - 1) look(at2(i, j), at2(i, j + 1), X(i), Y(j), X(i), Y(j + 1)); }
    if (!best) { if (tagOn) { tag.remove(); tagOn = false; } tagAt = null; return; }
    tagAt = tagAt && tagOn && !still ? [tagAt[0] + (best[0] - tagAt[0]) * 0.35, tagAt[1] + (best[1] - tagAt[1]) * 0.35] : best;
    tag.setLngLat(tagAt); if (!tagOn) { tag.addTo(map); tagOn = true; }
  }
  // What part of the map isn't covered by the search card or the forecast sheet.
  let inset = () => ({ top: 0, left: 0, right: 0, bottom: 0 });
  const FLAT = 4.8; // from this zoom in, the screen's corners are on the ground
  const HOME = { w: -138, s: 21, e: -56, n: 59 }; // on the globe the corners of the screen are in space, so we name the area: North America, or around wherever you turned it to
  const view = () => {
    if (map.getZoom() < FLAT) {
      const c = map.getCenter(); if (c.lng > HOME.w && c.lng < HOME.e && c.lat > 5 && c.lat < HOME.n) return HOME;
      return { w: Math.max(-180, c.lng - 41), e: Math.min(180, c.lng + 41), s: Math.max(-58, c.lat - 19), n: Math.min(74, c.lat + 19) };
    }
    const { clientWidth: W, clientHeight: H } = map.getContainer(); const p = inset();
    const a = map.unproject([p.left, H - p.bottom]); const b = map.unproject([W - p.right, p.top]);
    return { w: Math.min(a.lng, b.lng), e: Math.max(a.lng, b.lng), s: Math.min(a.lat, b.lat), n: Math.max(a.lat, b.lat) };
  };
  const inView = () => { const v = view(); return { w: Math.max(-179.9, v.w), e: Math.min(179.9, v.e), s: Math.max(-80, v.s), n: Math.min(80, v.n) }; };

  let asked = false; let last = 0;
  function frame(now) {
    const dt = Math.min(64, now - last || 16); last = now; let busy = false;
    const want = on && grid ? 1 : 0;
    if (Math.abs(show - want) > 0.004) { show += (want - show) * (1 - Math.exp(-dt / 160)); busy = true; } else show = want;
    const gap = goal - at;
    if (Math.abs(gap) > 20) { at += gap * (1 - Math.exp(-dt / 110)); busy = true; } else at = goal;
    moveTag(); map.triggerRepaint();
    raf = busy ? requestAnimationFrame(frame) : 0;
  }
  const wake = () => { if (!raf) { last = performance.now(); raf = requestAnimationFrame(frame); } };

  async function load() {
    if (!on || !asked || document.hidden) return;
    if (map.isMoving() && map.getZoom() >= FLAT) { later(); return; } // ask for where we end up, not for a place on the way
    const v = inView();
    const least = (MIN_SPAN * 2.2) / Math.cos((((v.s + v.n) / 2) * Math.PI) / 180);
    const fits = (g) => covers(g, v) && g.e - g.w <= Math.max(least, (v.e - v.w) * 4.2); // covers the view, and fine enough for it
    const drop = () => { ctrl?.abort(); job++; asking = null; };
    if (grid && fits(grid) && fresh(grid.fetched)) { if (asking) drop(); onStatus('ready'); return; }
    if (asking && fits(asking)) return; // already on its way
    const old = recall(fits); if (old) { drop(); grid = old; dirty = true; onStatus('ready'); wake(); return; }
    const cool = rest - Date.now(); if (cool > 0) { later(cool + 200); return; } // the service said no: leave it alone for a bit
    const plan = planGrid(v); const n = plan.cols * plan.rows; const wait = holdFor(n);
    if (wait) { onStatus(wait > 61e3 ? 'error' : 'loading'); later(Math.min(wait + 200, 6e5)); return; }
    const paid = spend(n);
    drop(); ctrl = new AbortController(); const id = job; asking = plan;
    onStatus('loading');
    try {
      const g = await fetchGrid(plan, ctrl.signal);
      if (id !== job) return;
      asking = null; grid = g; dirty = true; onStatus('ready'); wake();
    } catch (e) {
      if (e instanceof TypeError) refund(n, paid); // no signal: the service never heard from us
      if (id !== job || e.name === 'AbortError') return;
      asking = null; const nap = { hour: 10, day: 30 }[e.limit] * 60e3 || 45e3; rest = Date.now() + nap;
      console.warn('Freeze line:', e.message); onStatus(nap > 45e3 ? 'limit' : 'error'); later(nap + 1000);
    }
  }
  let timer = 0;
  const later = (ms = 450) => { clearTimeout(timer); timer = setTimeout(load, ms); };
  document.addEventListener('visibilitychange', () => { if (!document.hidden) later(200); }); // opened in a background tab: start when it's looked at
  map.on('moveend', () => { if (on) { later(); tagAt = null; wake(); } });

  return {
    install(before) { if (!map.getLayer('freeze')) map.addLayer(layer, before); }, // the forecast is fetched once setTime says what we're looking at
    /** Show the line as it will be at this moment (unix seconds). glide: ease there instead of jumping. */
    setTime(sec, glide = true) { if (!asked) { asked = true; later(700); } goal = sec; if (!glide || still) at = sec; wake(); },
    setNight(f) { night = f; el.classList.toggle('night', f > 0.5); map.triggerRepaint(); },
    retag,
    setOn(v) { on = v; if (v) later(0); wake(); },
    setWash(v) { wash = v; map.triggerRepaint(); },
    setInset(fn) { inset = fn; },
    reload: () => later(0),
    tempAt, get on() { return on; }, get grid() { return grid; }, get here() { return covers(grid, inView()); }, // here: the line on hand reaches what's on screen
    get time() { return at; },
  };
}
