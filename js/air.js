// The thin rim of air around the globe on the home screen. For each pixel: how close does this line of sight pass to the planet?
const VERT = `#version 300 es
in vec2 a; out vec2 v; void main() { v = a; gl_Position = vec4(a, 0.0, 1.0); }`;
const FRAG = `#version 300 es
precision highp float; uniform mat4 u_inv; uniform float u_k; uniform vec3 u_out; uniform vec3 u_in; uniform float u_deep; in vec2 v; out vec4 color;
void main() {
  vec4 p = u_inv * vec4(v, -1.0, 1.0); vec4 q = u_inv * vec4(v, 1.0, 1.0);
  vec3 o = p.xyz / p.w; vec3 d = normalize(q.xyz / q.w - o);
  float h = length(o - d * dot(o, d)) - 1.0; // height above the ground at the closest point; the planet's radius is 1
  float w = fwidth(h); float outside = smoothstep(-w, w, h);
  float halo = 0.75 * exp(-max(h, 0.0) / 0.010) + 0.25 * exp(-max(h, 0.0) / 0.045);
  float edge = pow(clamp(1.0 + h * 1.0, 0.0, 1.0), 26.0); // brighter where we look through more air
  color = mix(vec4(u_in, 1.0) * edge * u_deep, vec4(u_out, 1.0) * halo, outside) * u_k;
}`;
const LOOK = { out: [[0.62, 0.78, 0.94], [0.20, 0.50, 0.88]], in: [[0.80, 0.90, 1.0], [0.16, 0.42, 0.78]], deep: [0.55, 0.6] }; // [day, night]

/** Inverse of a 4x4 matrix (column by column), in doubles. */
export function invert(m) {
  const a = [0, 1, 2, 3].map((r) => [...[0, 1, 2, 3].map((c) => m[c * 4 + r]), ...[0, 1, 2, 3].map((c) => +(c === r))]);
  for (let i = 0; i < 4; i++) {
    let p = i; for (let r = i + 1; r < 4; r++) if (Math.abs(a[r][i]) > Math.abs(a[p][i])) p = r;
    if (Math.abs(a[p][i]) < 1e-300) return null;
    [a[i], a[p]] = [a[p], a[i]]; const k = a[i][i]; a[i] = a[i].map((x) => x / k);
    for (let r = 0; r < 4; r++) if (r !== i) { const f = a[r][i]; if (f) a[r] = a[r].map((x, c) => x - f * a[i][c]); }
  }
  return new Float32Array([0, 1, 2, 3].flatMap((c) => [0, 1, 2, 3].map((r) => a[r][c + 4])));
}

export function createAir(getNight) {
  let gl; let prog; let buf; let U = {};
  return {
    id: 'air', type: 'custom', renderingMode: '2d',
    onAdd(_, g) {
      gl = g; prog = null; if (!(gl instanceof WebGL2RenderingContext)) return;
      const p = gl.createProgram();
      for (const [type, src] of [[gl.VERTEX_SHADER, VERT], [gl.FRAGMENT_SHADER, FRAG]]) { const s = gl.createShader(type); gl.shaderSource(s, src); gl.compileShader(s); gl.attachShader(p, s); }
      gl.linkProgram(p); if (!gl.getProgramParameter(p, gl.LINK_STATUS)) { console.warn('Air off:', gl.getProgramInfoLog(p)); return; }
      prog = p; U = Object.fromEntries(['inv', 'k', 'out', 'in', 'deep'].map((k) => [k, gl.getUniformLocation(p, `u_${k}`)]));
      buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    },
    render(_, args) {
      const pd = args?.defaultProjectionData; const k = pd?.projectionTransition || 0;
      if (!prog || k <= 0.01) return; // flat map: no planet, no air
      const inv = invert(pd.mainMatrix); if (!inv) return;
      const n = getNight(); const mix = (a) => a[0].map((v, i) => v + (a[1][i] - v) * n);
      gl.bindVertexArray(null); gl.useProgram(prog); gl.uniformMatrix4fv(U.inv, false, inv); gl.uniform1f(U.k, k);
      gl.uniform3fv(U.out, mix(LOOK.out)); gl.uniform3fv(U.in, mix(LOOK.in)); gl.uniform1f(U.deep, LOOK.deep[0] + (LOOK.deep[1] - LOOK.deep[0]) * n);
      gl.bindBuffer(gl.ARRAY_BUFFER, buf); const loc = gl.getAttribLocation(prog, 'a'); gl.enableVertexAttribArray(loc); gl.vertexAttribPointer(loc, 2, gl.FLOAT, false, 0, 0);
      gl.enable(gl.BLEND); gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA); gl.disable(gl.DEPTH_TEST); gl.disable(gl.CULL_FACE); gl.disable(gl.STENCIL_TEST);
      gl.drawArrays(gl.TRIANGLES, 0, 3);
    },
  };
}
