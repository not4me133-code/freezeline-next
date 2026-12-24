// "Drive it": your own drive in 3D, from behind the car. The light, the snow or rain, the road temperature and the ice
// are this drive's forecast for the minute you'd be at that spot. It slows down where the ice is.
import { mixHex } from './map.js';

const PITCH = 74;
const FOV = 36.87; // MapLibre's default field of view, in degrees
const clamp = (x, a = 0, b = 1) => Math.max(a, Math.min(b, x));
const smooth = (x) => { const t = clamp(x); return t * t * (3 - 2 * t); };
const SNOW = new Set([71, 73, 75, 77, 85, 86]); const ICE = new Set([56, 57, 66, 67]);
const RAIN = new Set([51, 53, 55, 61, 63, 65, 80, 81, 82, 95, 96, 99]); const FOG = new Set([45, 48]);

const CAR = `<svg viewBox="0 0 72 56" aria-hidden="true">
  <ellipse cx="36" cy="49" rx="33" ry="5.5" fill="#000" opacity=".34"/>
  <rect x="9" y="38" width="11" height="13" rx="3.5" fill="#15171a"/><rect x="52" y="38" width="11" height="13" rx="3.5" fill="#15171a"/>
  <path d="M17 25 22 9.6Q23 6.500 27 6.500H45Q49 6.500 50 9.600L55 25Z" fill="#d6dbe1"/>
  <path d="M21.300 23.500 25.300 11.800Q25.900 10 28 10H44Q46.100 10 46.700 11.800L50.700 23.500Z" fill="#1d2731"/>
  <path d="M23.500 21.500 26.600 12.500Q26.900 11.600 28 11.600H35L30 21.500Z" fill="#fff" opacity=".13"/>
  <path d="M7 31Q7 24 14 23H58Q65 24 65 31V43Q65 47 61 47H11Q7 47 7 43Z" fill="#f1f3f5"/>
  <path d="M7 38H65V43Q65 47 61 47H11Q7 47 7 43Z" fill="#c3c9d0"/>
  <path d="M22 44H50V47H22Z" fill="#2a2e33"/>
  <rect x="30" y="33.500" width="12" height="6" rx="1" fill="#fff" stroke="#9aa1a9" stroke-width=".6"/>
  <g class="tail"><path d="M8 28.500Q9 26.500 12 26.500H20V32H8Z" fill="#e02b20"/><path d="M64 28.500Q63 26.500 60 26.500H52V32H64Z" fill="#e02b20"/></g>
</svg>`;

export function createRide({ mapView, canvas, still }) {
  const { map } = mapView;
  const g = canvas.getContext('2d');
  let on = false; let raf = 0; let car = null; let o = null;
  let u = 0; let f = 0; let playing = false; let hold = 0; let touched = false; // u: how far through the show; f: how far along the road
  let warp = []; let duration = 20; let zoom = 12; let bearing = 0; let night = 0; let tonedAt = -1; let air = null; let last = 0;
  let W = 0; let H = 0; let carY = 0; let horizon = 0;
  let flakes = []; let fall = { snow: 0, rain: 0, ice: 0, fog: 0 };

  // Time spent per piece: a little longer on slick road, longest on ice.
  function plan() {
    const w = o.segs.map((s, i) => s.miles * [1, 1, 1.35, 2][o.levels[i] + 1]);
    const sum = w.reduce((a, b) => a + b, 0); const miles = o.segs.reduce((a, s) => a + s.miles, 0);
    let a = 0; let b = 0; warp = [[0, 0]];
    o.segs.forEach((s, i) => { a += w[i] / sum; b += s.miles / miles; warp.push([a, b]); });
    duration = 14 + 22 * (1 - Math.exp(-miles / 70));
    const lat = o.segs[0].mid[0];
    // Pick the height so the road always passes under the car at about the same comfortable speed.
    zoom = clamp(Math.log2((78271 * Math.cos((lat * Math.PI) / 180) * 250 * duration) / (miles * 1609)), 6, 16.3);
  }
  const mapWarp = (x, i, j) => { let k = 1; while (k < warp.length - 1 && warp[k][i] < x) k++; const [p, q] = [warp[k - 1], warp[k]]; const d = q[i] - p[i]; return p[j] + (q[j] - p[j]) * (d ? clamp((x - p[i]) / d) : 0); };

  function layout() {
    W = innerWidth; H = innerHeight;
    const px = Math.min(2, devicePixelRatio || 1);
    canvas.width = Math.round(W * px); canvas.height = Math.round(H * px); g.setTransform(px, 0, 0, px, 0, 0);
    carY = Math.round((H - o.cover()) * 0.72);
    horizon = carY - (H / 2 / Math.tan((FOV / 2) * Math.PI / 180)) * Math.tan((90 - PITCH) * Math.PI / 180);
  }
  const padding = () => { const d = 2 * carY - H; return { top: Math.max(0, d), bottom: Math.max(0, -d), left: 0, right: 0 }; };

  /* ---------- light and weather ---------- */
  function light(s, dt) {
    const dark = smooth((3 - s.sun) / 10); // full daylight above 3°, full dark below -7°
    const wet = SNOW.has(s.code) || RAIN.has(s.code) || ICE.has(s.code);
    const grey = FOG.has(s.code) || wet || s.code === 3 ? 1 : s.code === 2 ? 0.45 : 0;
    const want = Math.max(dark, wet ? 0.24 : grey * 0.1);
    night = dt ? night + (want - night) * (1 - Math.exp(-dt / 0.7)) : want;
    if (Math.abs(night - tonedAt) > 0.06 || (tonedAt !== want && Math.abs(night - want) < 0.01)) { tonedAt = Math.abs(night - want) < 0.01 ? want : night; mapView.setTone(tonedAt); }
    const glow = Math.exp(-(((s.sun + 1) / 5) ** 2)) * (1 - grey * 0.8); // sunrise and sunset
    const top = mixHex(mixHex('#8dbbe6', '#b4bcc6', grey), '#060a11', dark);
    let low = mixHex(mixHex('#e4eef6', '#dde1e6', grey), '#18222f', dark);
    low = mixHex(low, '#f2a56a', glow * 0.8);
    if (air?.low !== low) map.getContainer().style.background = low; // past the last map tile there's only haze
    air = { top, low, dark };
    // How hard it's coming down eases from one hour to the next.
    const amount = clamp(0.35 + (s.precip || 0) * 0.55, 0.35, 1);
    const to = { snow: SNOW.has(s.code) ? amount : 0, rain: RAIN.has(s.code) || ICE.has(s.code) ? amount : 0, ice: ICE.has(s.code) ? 1 : 0, fog: FOG.has(s.code) ? 1 : SNOW.has(s.code) ? 0.55 * amount : 0 };
    for (const k in to) fall[k] = dt ? fall[k] + (to[k] - fall[k]) * (1 - Math.exp(-dt / 0.8)) : to[k];
    return dark;
  }

  const hexA = (hex, a) => `rgba(${[1, 3, 5].map((k) => parseInt(hex.slice(k, k + 2), 16)).join(',')},${a.toFixed(3)})`;
  // The sky, then haze where the land meets it: distance fades out, more so in snow and fog.
  function sky() {
    const { top, low } = air; const reach = (carY - horizon) * (0.34 + 0.4 * fall.fog);
    const a = g.createLinearGradient(0, 0, 0, horizon); a.addColorStop(0, top); a.addColorStop(0.45, mixHex(top, low, 0.3)); a.addColorStop(1, low);
    g.fillStyle = a; g.fillRect(0, 0, W, horizon + 1);
    const b = g.createLinearGradient(0, horizon, 0, horizon + reach);
    b.addColorStop(0, low); b.addColorStop(0.3, hexA(low, 0.94)); b.addColorStop(0.6, hexA(low, 0.45)); b.addColorStop(1, hexA(low, 0));
    g.fillStyle = b; g.fillRect(0, horizon, W, reach);
    if (fall.fog > 0.05) { g.fillStyle = hexA(low, 0.16 * fall.fog); g.fillRect(0, horizon, W, H - horizon); }
  }
  // The headlight glow, worked out once per pixel at a small size and stretched, so it has no edges.
  const glow = (() => {
    const c = document.createElement('canvas'); c.width = 130; c.height = 130; const x = c.getContext('2d'); const im = x.createImageData(130, 130);
    for (let py = 0; py < 130; py++) for (let px = 0; px < 130; px++) {
      const t = (129 - py) / 129; const half = 0.08 + 0.78 * Math.pow(t, 0.8); // how wide the light is at this distance
      const off = Math.abs(px - 64.5) / 65 / half; const a = Math.exp(-off * off * 3.2) * Math.pow(1 - t, 1.25) * Math.min(1, t * 14 + 0.25);
      const k = (py * 130 + px) * 4; im.data[k] = 255; im.data[k + 1] = 243; im.data[k + 2] = 214; im.data[k + 3] = 255 * a;
    }
    x.putImageData(im, 0, 0); return c;
  })();
  // Headlights, pointed down the road ahead.
  function beams(dark, aim) {
    if (dark < 0.05) return;
    const x = W / 2; const y0 = carY - 14; const len = (carY - horizon) * 0.5;
    g.save(); g.translate(x, y0); g.rotate(clamp(aim, -0.6, 0.6));
    g.globalAlpha = 0.62 * dark; g.imageSmoothingQuality = 'high'; g.drawImage(glow, -170, -len, 340, len); g.globalAlpha = 1;
    g.restore();
    const v = g.createRadialGradient(x, carY - 60, H * 0.2, x, carY - 60, H * 0.75);
    v.addColorStop(0, 'rgba(3,6,11,0)'); v.addColorStop(1, `rgba(3,6,11,${0.45 * dark})`);
    g.fillStyle = v; g.fillRect(0, horizon, W, H - horizon);
  }

  // Flakes and drops live in a tunnel in front of you and stream out from the point you're driving toward.
  function weather(dt, dark) {
    const n = Math.round(fall.snow * 340 + fall.rain * 200);
    while (flakes.length < n) flakes.push({ x: Math.random() * 2 - 1, y: Math.random() * 2 - 1, z: 0.1 + Math.random() * 0.9, r: 0.7 + Math.random() * 0.7, p: Math.random() * 6 });
    if (flakes.length > n) flakes.length = n;
    const isRain = fall.rain > fall.snow; const speed = (playing ? 0.4 : 0.1) * (isRain ? 1.8 : 1);
    const cx = W / 2; const cy = horizon + 30; const S = Math.max(W, H) * 0.3;
    g.lineCap = 'round';
    for (const q of flakes) {
      q.z -= dt * speed; q.y += dt * (isRain ? 0.5 : 0.09); q.p += dt * 1.5; if (!isRain) q.x += Math.sin(q.p) * dt * 0.05;
      const x = cx + (q.x / q.z) * S; const y = cy + (q.y / q.z) * S;
      if (q.z < 0.1 || x < -30 || x > W + 30 || y > H + 30) { q.z = 0.75 + Math.random() * 0.25; q.x = Math.random() * 2 - 1; q.y = Math.random() * 2 - 1.25; q.p = Math.random() * 6; continue; }
      const near = 1 - q.z; const a = clamp(near * 1.5) * clamp((q.z - 0.1) * 9); // fades in far away and out as it reaches the glass
      if (isRain) {
        const len = 5 + near * 15;
        g.strokeStyle = dark > 0.4 ? `rgba(190,212,238,${a * 0.45})` : `rgba(96,118,146,${a * 0.5})`; g.lineWidth = 0.7 + near * 0.8;
        g.beginPath(); g.moveTo(x, y); g.lineTo(x + ((q.x / q.z) * len) / 6, y + len); g.stroke();
        if (fall.ice > 0.3 && q.r > 1.15) { g.fillStyle = `rgba(255,255,255,${a * 0.9})`; g.beginPath(); g.arc(x, y + len, 0.8 + near, 0, 7); g.fill(); }
      } else {
        const back = q.z + speed * 0.012; // where it was a moment ago: a short trail
        g.strokeStyle = `rgba(255,255,255,${a * 0.88})`; g.lineWidth = q.r * (0.9 + near * near * 2.6);
        g.beginPath(); g.moveTo(cx + (q.x / back) * S, cy + (q.y / back) * S); g.lineTo(x, y); g.stroke();
      }
    }
  }

  /* ---------- one frame ---------- */
  function draw(dt, now) {
    const at = mapView.pathAt(f); const s = o.sky(f, at.seg);
    let turn = ((at.look - bearing + 540) % 360) - 180;
    bearing = (bearing + turn * (dt ? 1 - Math.exp(-dt / 0.55) : 1) + 360) % 360;
    const dark = light(s, dt);
    if (!diving) map.jumpTo({ center: [at.cam[1], at.cam[0]], bearing, zoom, pitch: PITCH, padding: padding() });
    if (car) {
      car.setLngLat([at.car[1], at.car[0]]);
      turn = clamp(((at.turn - bearing + 540) % 360) - 180, -28, 28);
      const el = car.getElement().firstElementChild;
      el.style.transform = `skewY(${(-turn * 0.12).toFixed(2)}deg) translateX(${(turn * 0.12).toFixed(2)}px)`;
      el.style.filter = `brightness(${(1 - 0.3 * dark).toFixed(2)})`;
      el.classList.toggle('lit', dark > 0.25);
    }
    g.clearRect(0, 0, W, H);
    if (!diving) {
      const p = map.project([at.car[1], at.car[0]]); const ahead = mapView.pathAt(f + 0.012).car; const q = map.project([ahead[1], ahead[0]]);
      beams(dark, f > 0.985 ? 0 : Math.atan2(q.x - p.x, p.y - q.y));
      sky(); if (!still) weather(dt, dark);
    }
    o.onFrame(f, at.seg, dark, playing);
  }
  function loop(now) {
    if (!on) return;
    const dt = Math.min(0.1, (now - last) / 1000); last = now;
    if (playing) {
      u = Math.min(1, u + dt / duration); f = mapWarp(u, 0, 1);
      if (u >= 1) { playing = false; hold = 0; o.onPlay(false); }
    } else if (u >= 1 && !touched) { hold += dt; if (hold > 2.6) { close(); return; } }
    draw(dt, now);
    raf = requestAnimationFrame(loop);
  }

  let diving = false; let diveTimer = 0;
  function open(opts) {
    o = opts; on = true; u = f = 0; hold = 0; touched = still; tonedAt = -1; flakes = []; playing = false;
    plan(); layout();
    mapView.rideMode(true, o.levels.map((l) => l === 2));
    const at = mapView.pathAt(0); bearing = at.look;
    const el = document.createElement('div'); el.className = 'ride-car'; el.innerHTML = `<div>${CAR}</div>`;
    car = new maplibregl.Marker({ element: el, anchor: 'center' }).setLngLat([at.car[1], at.car[0]]).addTo(map);
    const view = { center: [at.cam[1], at.cam[0]], bearing, zoom, pitch: PITCH, padding: padding() };
    diving = !still; o.onPlay(!still);
    if (still) map.jumpTo(view); else map.flyTo({ ...view, duration: 2300, curve: 1.2, essential: true });
    diveTimer = setTimeout(() => { diving = false; if (on && !still) play(true); }, still ? 0 : 2350);
    addEventListener('resize', resized);
    last = performance.now(); night = 0; raf = requestAnimationFrame(loop);
  }
  const resized = () => { if (on) layout(); };
  function play(yes) {
    if (diving) return;
    if (yes && u >= 1) { u = f = 0; }
    playing = yes; hold = 0; o.onPlay(yes);
  }
  function seek(x) { clearTimeout(diveTimer); if (diving) { diving = false; map.stop(); } touched = true; playing = false; o.onPlay(false); f = clamp(x); u = mapWarp(f, 1, 0); }
  function close() {
    if (!on) return;
    on = false; playing = false; diving = false; cancelAnimationFrame(raf); clearTimeout(diveTimer);
    removeEventListener('resize', resized);
    g.clearRect(0, 0, W, H);
    car?.remove(); car = null; map.getContainer().style.background = '';
    map.stop(); map.setPadding({ top: 0, bottom: 0, left: 0, right: 0 });
    mapView.rideMode(false);
    o.onClose();
  }
  return { open, close, seek, toggle: () => { touched = true; play(!playing); }, get on() { return on; }, get playing() { return playing; } };
}
