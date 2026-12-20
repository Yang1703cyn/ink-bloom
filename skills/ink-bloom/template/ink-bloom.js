/*! ink-bloom — pass your hand over a photo and it bleeds into a Chinese painting. MIT. No dependencies. */
// How it works, in the order of a frame:
//   1. water   a small fluid solver: the hand drags the water, eddies curl behind it
//   2. paper   the water looks for the easiest way through a mesh of fibres (first-passage percolation:
//              every fibre has its own resistance). That is what grows the feathered fingers of ink on
//              xuan paper. The front carries ink with it, slows down, and leaves a rim where it stops
//   3. develop wherever the water has been, the painting comes up the way ink does: every picture is
//              kept as "paper x transmittance", and its density grows, darkest strokes first
// Nothing is a cross-fade. When the paper is dry the loop stops and costs nothing.

const VS = `#version 300 es
in vec2 p;
void main() {
  gl_Position = vec4(p, 0.0, 1.0);
}
`;
const HEAD = `#version 300 es
precision highp float;
precision highp sampler2D;
uniform vec2 uPx;    // one texel of the target, in uv
uniform vec2 uSize;  // the stage, short side = 1
uniform float uDt, uT;
out vec4 o;
float h12(vec2 p) {
  vec3 q = fract(vec3(p.xyx) * 0.1031);
  q += dot(q, q.yzx + 33.33);
  return fract((q.x + q.y) * q.z);
}
float vn(vec2 p) {
  vec2 i = floor(p), f = fract(p), u = f * f * (3.0 - 2.0 * f);
  return mix(mix(h12(i), h12(i + vec2(1, 0)), u.x), mix(h12(i + vec2(0, 1)), h12(i + vec2(1, 1)), u.x), u.y);
}
float fbm(vec2 p) {
  float s = 0.0, a = 0.5;
  for (int i = 0; i < 5; i++) {
    s += a * vn(p);
    p = mat2(1.6, 1.2, -1.2, 1.6) * p + 7.1;
    a *= 0.5;
  }
  return s;
}
// long fibres lying in every direction: bent coordinates, stretched noise, three layers
float fibres(vec2 p) {
  float m = 0.0;
  for (int i = 0; i < 3; i++) {
    float a = float(i) * 1.047 + 0.4;
    mat2 r = mat2(cos(a), sin(a), -sin(a), cos(a));
    vec2 q = r * p;
    q.y += (vn(q * 0.11 + float(i) * 9.0) - 0.5) * 9.0;
    float n = vn(vec2(q.x * 0.10, q.y * 1.15) + float(i) * 31.0);
    m = max(m, smoothstep(0.62, 0.98, n));
  }
  return m;
}
`;

const F = {
  // how easily water passes, at simulation size. R: permeability
  soak:
    HEAD +
    `
void main() {
  vec2 p = gl_FragCoord.xy * uPx * uSize;
  vec2 wp = vec2(fbm(p * 7.0), fbm(p * 7.0 + 19.0)) - 0.5;
  float blot = fbm(p * 4.0 + wp * 1.2), mid = fbm(p * 15.0 + wp * 3.0 + 3.0), f = fibres(p * 120.0 + wp * 8.0),
        fine = h12(gl_FragCoord.xy), g = vn(p * 150.0);
  float k = smoothstep(0.22, 0.72, 0.55 * blot + 0.45 * mid);
  float cost =
      0.20 + 1.15 * smoothstep(0.30, 0.66, mid) + 0.55 * smoothstep(0.35, 0.65, blot) + 1.35 * fine * fine * fine + 0.8 * g * g;
  cost *= 1.0 - 0.80 * f;
  o = vec4(clamp(0.16 + 0.60 * k * (0.45 + 0.9 * g) + 0.5 * f, 0.03, 1.0), blot, f, cost);
}
`,
  // R: how much further the water can still get from here. G: the ink it brings along
  reach:
    HEAD +
    `
#define N 10
uniform sampler2D uReach, uSoak;
uniform vec4 uA[N];
uniform vec4 uC[N];
uniform int uN;
uniform vec4 uRect;
uniform float uStep, uFlood, uFresh, uDiag;
void main() {
  vec2 u = gl_FragCoord.xy * uPx, p = u * uSize;
  vec4 c = texture(uReach, u), k = texture(uSoak, u);
  float best = 0.0, ink = 0.0;
  vec2 d = max(abs((u - uRect.xy) / uRect.zw - 0.5) - 0.5, 0.0) * uRect.zw * uSize;
  float off = length(d);
  float cost = k.a * uStep * mix(1.0, 0.05, uFlood * (1.0 - smoothstep(0.0, 0.02, off))) * (1.0 + (90.0 + 900.0 * uFlood * smoothstep(0.38, 0.58, vn(p * 4.0 + 3.0))) * off);
  for (int y = -1; y <= 1; y++)
    for (int x = -1; x <= 1; x++) {
      if ((x == 0 && y == 0) || (uDiag < 0.5 && x * y != 0)) continue;
      vec4 n = texture(uReach, u + vec2(x, y) * uPx);
      float r = n.r - cost * (x * y == 0 ? 1.0 : 1.414);
      if (r > best) {
        best = r;
        ink = n.g;
      }
    }
  float r = c.r, g = c.g, gain = max(best - r, 0.0);
  if (gain > 0.0) {
    float go = clamp(0.16 + 1.15 * best * best, 0.0, 1.0);
    go = mix(go, 0.26 + 0.34 * smoothstep(1.5, 0.3, k.a), uFlood);
    if (r > 0.0)
      r += gain * max(go, uFlood);
    else if (h12(gl_FragCoord.xy + floor(uT * 60.0) * 1.7) < go) {
      r = best;
      g = mix(ink * (1.0 - 0.009 * k.a), 0.42, uFlood * 0.10);
    }
  }
  if (uFresh > 0.5)
    for (int i = 0; i < N; i++) {
      if (i >= uN) break;
      vec2 a = uA[i].xy, e = uA[i].zw - a, q = p - a;
      float L2 = dot(e, e), t = clamp(dot(q, e) / max(L2, 1e-8), 0.0, 1.0), R = uC[i].x;
      float s = length(q - e * t) / (R * 0.62) * (1.0 + 1.1 * (k.g - 0.5)),
            f = smoothstep(1.0, 0.55, s) * min(1.0, uC[i].y * 3.0) * clamp(R * 17.0, 0.25, 1.0) * (1.0 - 0.45 * uC[i].w);
      if (f > r) {
        r = f;
        g = max(g, min(uC[i].z * 9.0, 1.25));
      }
    }
  g *= exp(-uDt * 0.42);
  o = vec4(min(r, 1.0), g, 0, 1);
}
`,

  // the sheet itself, at canvas size. RGB: tone; A: which fibre drinks first
  paper:
    HEAD +
    `
uniform vec3 uPaper;
uniform float uDpr;
void main() {
  vec2 uv = gl_FragCoord.xy * uPx, p = uv * uSize, q = gl_FragCoord.xy / uDpr;
  float f = fibres(q * 0.62), f2 = fibres(q * 0.40 + 40.0), g = vn(q * 0.9) - 0.5, cloud = fbm(p * 2.1 + 5.0) - 0.48,
        laid = vn(vec2(q.x * 0.012, q.y * 0.55)) - 0.5;
  float t = 1.0 + 0.030 * cloud + 0.018 * g + 0.010 * laid - 0.011 * f2 + 0.012 * f;
  float fleck = smoothstep(0.985, 1.0, vn(q * 0.21 + 91.0)) * 0.05;
  vec3 c = uPaper * t * vec3(1.0, 1.0 - 0.25 * fleck, 1.0 - 0.9 * fleck);
  o = vec4(clamp(c, 0.0, 1.0), clamp(0.5 * vn(q * 0.55 + 11.0) + 0.28 * vn(q * 0.17) + 0.42 * f, 0.0, 1.0));
}
`,

  curl:
    HEAD +
    `
uniform sampler2D uVel;
void main() {
  vec2 u = gl_FragCoord.xy * uPx;
  o = vec4(texture(uVel, u + vec2(uPx.x, 0)).y - texture(uVel, u - vec2(uPx.x, 0)).y - texture(uVel, u + vec2(0, uPx.y)).x +
               texture(uVel, u - vec2(0, uPx.y)).x,
           0, 0, 1);
}
`,

  vel:
    HEAD +
    `
#define N 10
uniform sampler2D uVel, uCurl, uWet;
uniform vec4 uA[N];
uniform vec4 uB[N];
uniform int uN;  // A: segment; B: velocity, radius, strength
vec2 swirl(vec2 p) {
  float e = 0.1;
  return vec2(vn(p + vec2(0, e)) - vn(p - vec2(0, e)), vn(p - vec2(e, 0)) - vn(p + vec2(e, 0))) / (2.0 * e);
}
void main() {
  vec2 u = gl_FragCoord.xy * uPx, p = u * uSize;
  vec2 v = texture(uVel, u - texture(uVel, u).xy * uDt / uSize).xy;
  float w = clamp(texture(uWet, u).r, 0.0, 1.0);
  v *= exp(-uDt * mix(7.0, 1.3, w));  // dry paper stops the water at once
  float l = abs(texture(uCurl, u - vec2(uPx.x, 0)).r), r = abs(texture(uCurl, u + vec2(uPx.x, 0)).r),
        b = abs(texture(uCurl, u - vec2(0, uPx.y)).r), t = abs(texture(uCurl, u + vec2(0, uPx.y)).r), c = texture(uCurl, u).r;
  vec2 f = vec2(t - b, l - r);
  f /= length(f) + 1e-3;
  v += f * c * 0.16;
  v += (swirl(p * 4.5 + uT * 0.13) * 0.22 + swirl(p * 12.0 - uT * 0.21) * 0.16) * w * uDt;
  for (int i = 0; i < N; i++) {
    if (i >= uN) break;
    vec2 a = uA[i].xy, d = uA[i].zw - a, q = p - a;
    float k = clamp(dot(q, d) / max(dot(d, d), 1e-8), 0.0, 1.0), s = length(q - d * k) / (uB[i].z * 1.25);
    v += (uB[i].xy - v) * exp(-s * s) * uB[i].w;
  }
  float L = length(v);
  o = vec4(v * min(1.0, 1.6 / max(L, 1e-4)), 0, 1);
}
`,

  div:
    HEAD +
    `
uniform sampler2D uVel;
uniform float uH;
void main() {
  vec2 u = gl_FragCoord.xy * uPx;
  o = vec4((texture(uVel, u + vec2(uPx.x, 0)).x - texture(uVel, u - vec2(uPx.x, 0)).x + texture(uVel, u + vec2(0, uPx.y)).y -
            texture(uVel, u - vec2(0, uPx.y)).y) *
               0.5 * uH,
           0, 0, 1);
}
`,
  prs:
    HEAD +
    `
uniform sampler2D uPrs, uDiv;
void main() {
  vec2 u = gl_FragCoord.xy * uPx;
  o = vec4((texture(uPrs, u + vec2(uPx.x, 0)).r + texture(uPrs, u - vec2(uPx.x, 0)).r + texture(uPrs, u + vec2(0, uPx.y)).r +
            texture(uPrs, u - vec2(0, uPx.y)).r - texture(uDiv, u).r) *
               0.25,
           0, 0, 1);
}
`,
  grad:
    HEAD +
    `
uniform sampler2D uVel, uPrs;
uniform float uH;
void main() {
  vec2 u = gl_FragCoord.xy * uPx;
  o = vec4(texture(uVel, u).xy - vec2(texture(uPrs, u + vec2(uPx.x, 0)).r - texture(uPrs, u - vec2(uPx.x, 0)).r,
                                      texture(uPrs, u + vec2(0, uPx.y)).r - texture(uPrs, u - vec2(0, uPx.y)).r) *
                                     0.5 / uH,
           0, 1);
}
`,
  // where the colour at this point has been carried from
  disp:
    HEAD +
    `
uniform sampler2D uVel, uDisp, uWet;
void main() {
  vec2 u = gl_FragCoord.xy * uPx;
  float w = clamp(texture(uWet, u).r * 1.4, 0.0, 1.0);
  vec2 v = texture(uVel, u).xy * (0.1 + 0.9 * w);
  vec2 d = (texture(uDisp, u - v * uDt / uSize).xy - v * uDt) * exp(-uDt * mix(3.2, 0.9, w));
  float L = length(d);
  o = vec4(d * min(1.0, 0.14 / max(L, 1e-5)), 0, 1);
}
`,

  // R water, G ink in the water, B how far the painting has come up, A pigment left by the rim
  pour:
    HEAD +
    `
#define N 10
uniform sampler2D uWet, uVel, uSoak, uReach;
uniform vec4 uA[N];
uniform vec4 uC[N];
uniform int uN;
uniform float uRate;  // C: radius, water, ink, dryness
void main() {
  vec2 u = gl_FragCoord.xy * uPx, p = u * uSize, v = texture(uVel, u).xy;
  vec4 c = texture(uWet, u), m = texture(uWet, u - v * uDt * smoothstep(0.02, 0.5, c.r) / uSize), k = texture(uSoak, u),
       z = texture(uReach, u);
  float w = m.r, g = m.g, b = c.b, rim = c.a, in_ = smoothstep(0.0, 0.02, z.r);
  for (int i = 0; i < N; i++) {
    if (i >= uN) break;
    vec2 a = uA[i].xy, d = uA[i].zw - a, q = p - a;
    float L2 = dot(d, d), t = clamp(dot(q, d) / max(L2, 1e-8), 0.0, 1.0), R = uC[i].x;
    vec2 n = L2 > 1e-9 ? vec2(-d.y, d.x) / sqrt(L2) : vec2(0);
    float s = length(q - d * t) / R * (1.0 + 1.2 * (k.g - 0.5)),
          hair = vn(vec2(dot(p, n) * 150.0, dot(p, vec2(n.y, -n.x)) * 6.0));  // bristles
    s *= 1.0 + (0.30 + 0.5 * uC[i].w) * (hair - 0.5) * smoothstep(0.35, 1.0, s);                      // and they part at its sides
    float f = exp(-s * s * 3.0) * mix(1.0, smoothstep(0.35, 0.75, hair + 0.25 * k.r), uC[i].w),
          curd = vn(p * 34.0 + v * 2.0 + uT);
    w += f * uC[i].y;
    g += f * uC[i].z * (0.10 + 2.6 * curd * curd * curd + 0.5 * hair * hair);
  }
  w = max(w, in_ * (0.16 + 0.6 * z.r) * (1.0 - smoothstep(0.35, 0.9, b)));  // the front brings water
  float fresh = in_ * (1.0 - smoothstep(0.0, 0.16, b));                     // just arrived
  g += (max(z.g * (0.16 + 3.0 * k.g * k.g * k.g + 0.8 * k.g * k.g) * (1.0 - 0.45 * k.a * 0.4) - g, 0.0)) * fresh *
       (1.0 - exp(-uDt * 14.0));
  rim += in_ * uDt * 0.9 * (1.0 - smoothstep(0.0, 0.11, z.r)) * min(z.g + 0.10, 1.0) * (0.45 - rim) *
         (1.0 - smoothstep(0.5, 0.9, b));
  w = max(min(w, 2.0) * exp(-uDt * 0.65) - uDt * 0.03, 0.0);
  g = min(g, 2.2);
  b += uDt * uRate * in_ * (0.50 + 0.55 * smoothstep(0.05, 0.6, w)) * (0.65 + 0.7 * k.g);
  g *= exp(-uDt * (0.46 + 3.2 * smoothstep(0.08, 0.58, b)));  // ink settles as the painting takes over
  o = vec4(w, g, min(b, 1.0), rim);
}
`,
  // inside the wet patch, water and ink even out through the fibres
  seep:
    HEAD +
    `
uniform sampler2D uWet, uSoak;
void main() {
  vec2 u = gl_FragCoord.xy * uPx;
  vec4 c = texture(uWet, u);
  float k = texture(uSoak, u).r, conc = c.g / max(c.r, 0.02), dw = 0.0, dg = 0.0;
  for (int i = 0; i < 4; i++) {
    vec2 q = u + (i == 0 ? vec2(1, 0) : i == 1 ? vec2(-1, 0) : i == 2 ? vec2(0, 1) : vec2(0, -1)) * uPx;
    vec4 n = texture(uWet, q);
    float kn = texture(uSoak, q).r, f = 0.235 * 2.0 * k * kn / (k + kn) * min(0.5 * (c.r + n.r), 1.0) * (n.r - c.r);
    dw += f;
    dg += f * (f > 0.0 ? n.g / max(n.r, 0.02) : conc);
  }
  o = vec4(max(c.r + dw, 0.0), max(c.g + dg, 0.0), c.ba);
}
`,

  // a new shape of the stage: what is painted moves with the picture
  copy:
    HEAD +
    `
uniform sampler2D uSrc;
uniform vec4 uOld, uNew;
void main() {
  vec2 q = (gl_FragCoord.xy * uPx - uNew.xy) / uNew.zw;
  o = texture(uSrc, uOld.xy + q * uOld.zw);
}
`,

  // the picture
  show:
    HEAD +
    `
uniform sampler2D uWet, uDisp, uPaperT, uFrom, uTo;
uniform vec4 uRect;  // rect: photo on the stage, uv
uniform vec3 uPaper, uGroundA, uGroundB;
uniform float uFromPhoto, uBleed, uCalm, uDone, uOut, uFill,
    uKeep;  // fill: the whole sheet this far along; keep: 1, down to 0 when a half-painted sheet is given up
float lum(vec3 c) {
  return dot(c, vec3(0.30, 0.59, 0.11));
}
vec2 mir(vec2 q) {
  return 1.0 - abs(1.0 - mod(q, 2.0));
}
float sheet(vec2 q, vec2 px) {
  vec2 d = min(q, 1.0 - q) / px;
  return clamp(min(d.x, d.y) + 0.5, 0.0, 1.0);
}
// how much of the painting is there: a brushed, uneven end, never a cut
float brushed(vec2 q, vec2 p) {
  if (uBleed < -0.5) return 1.0;
  vec2 s = uRect.zw * uSize, d = min(q, 1.0 - q) * s;
  float n = fbm(p * 6.0) - 0.5, n2 = fbm(p * 34.0 + 9.0) - 0.5,
        e = -log(exp(-d.x * 30.0) + exp(-d.y * 30.0)) / 30.0;
  float lean = (fbm(p * 3.0 + 4.0) - 0.5) * 0.16, wild = smoothstep(0.30, 0.62, fbm(p * 5.0 + 21.0));
  vec2 h = vec2(p.x, p.y + lean);
  // hairs of uneven width, in tufts: a few reach far, most stop early, and in between the edge is just wet
  float hair = 0.5 * fibres(vec2(h.x * 22.0, h.y * 120.0)) + 0.8 * vn(vec2(h.x * 7.0, h.y * 61.0 + 5.0 * n)) + 0.5 * vn(vec2(h.x * 11.0, h.y * 210.0)),
        tuft = smoothstep(0.42, 0.70, vn(vec2(h.x * 2.0 + 3.0, h.y * 13.0)));
  float dry = (hair - 0.95) * mix(0.15, 1.5, tuft) * mix(0.4, 1.1, wild),
        x = e + uBleed + n * 0.075 + n2 * 0.026;
  // the brush was drawn from side to side: hairs show where it started and stopped; above and below the colour just thins out
  float side = smoothstep(-0.015, 0.035, d.y - d.x), blot = (fbm(p * 13.0 + 3.0) - 0.5) * 0.05;
  return mix(smoothstep(-0.015, 0.085, x + blot), smoothstep(-0.012, 0.050, x + dry * 0.030 * (1.0 - smoothstep(0.03, 0.08, x))), side);
}
vec3 tr(sampler2D t, vec2 q, vec3 ground) {
  return texture(t, vec2(q.x, 1.0 - q.y)).rgb / ground;
}
void main() {
  vec2 u = gl_FragCoord.xy * uPx, p = u * uSize;
  vec4 pa = texture(uPaperT, u), wt = texture(uWet, u) * uKeep;
  wt.b = max(wt.b, uFill * uKeep);
  vec2 dp = texture(uDisp, u).xy * uCalm;
  vec2 q = (u - uRect.xy) / uRect.zw, dq = dp / (uRect.zw * uSize), px = uPx / uRect.zw;
  float fib = pa.a, b = wt.b;
  float reach = smoothstep(0.0, 0.05 + 0.10 * fib, b - 0.06 * fib);  // fibres drink first: a feathered edge
  // how deep inside the ink we are. Near its edge the painting stays half born, under the grey that dry ink leaves
  float in1 = 0.0;
  for (int i = 0; i < 12; i++) {
    float a = float(i) * 2.4 + fib * 2.0, R = 0.034 * sqrt((float(i) + 0.7) / 12.0);
    in1 += smoothstep(0.02, 0.30, max(texture(uWet, u + vec2(cos(a), sin(a)) * R / uSize).b * uKeep, uFill * uKeep));
  }
  float deep = smoothstep(0.50, 1.0, in1 / 12.0 + 0.10 * (fib - 0.5));
  float t = reach * b * mix(0.34, 1.0, deep),
        stain = reach * smoothstep(0.1, 0.6, b) * (1.0 - deep) * (0.34 + 0.5 * fib) *
                mix(1.0, 0.16, smoothstep(-0.02, 0.03, length(max(abs(q - 0.5) - 0.5, 0.0) * uRect.zw * uSize)));
  float past = smoothstep(0.0, 0.05, length(max(abs(q - 0.5) - 0.5, 0.0) * uRect.zw * uSize));  // beyond the edge of the sheet
  // --- what was there: its colour thins out and is carried off by the water
  float night = uFromPhoto > 0.5 ? 1.0 - smoothstep(0.04, 0.30, lum(textureLod(uFrom, vec2(q.x, 1.0 - q.y), 5.0).rgb)) : 0.0;  // how dark it is around here, not in one pixel
  // at the edge of the ink the photo is only half washed out, and the damp reaches a little further than the ink
  // along the border of the sheet there is simply no ink to be found further out: that is not an edge of the ink
  vec2 in2 = min(q, 1.0 - q) * uRect.zw * uSize;
  float border = smoothstep(0.050, 0.020, min(in2.x, in2.y));
  float inner = max(smoothstep(0.40, 0.84, in1 / 12.0), border), damp = smoothstep(0.0, 0.55, in1 / 12.0) * (1.0 - reach);
  float gone = smoothstep(0.0, mix(0.42, 0.26, night), t + mix(0.12, 0.20, night) * reach) * mix(0.30, 1.0, inner);  // black ink on a dark photo: the paper shows sooner
  gone = max(gone, uDone);  // dry: nothing is left of it anywhere
  vec3 A;
  if (uFromPhoto > 0.5) {
    vec2 qa = q + dq * 1.15;
    float sh = sheet(qa, px);
    vec3 ph = texture(uFrom, vec2(qa.x, 1.0 - qa.y)).rgb / uPaper;
    float soft = max(0.0, 1.0 - length(max(abs(q - 0.5) - 0.5, 0.0) * uRect.zw * uSize) * 46.0);
    A = mix(vec3(1.0 - 0.13 * soft * soft * (uBleed < -0.5 ? 0.0 : 1.0)), ph, sh);
  } else {
    vec2 qa = q + dq * 1.15;
    A = mix(vec3(1.0), tr(uFrom, mir(qa), uGroundA), brushed(q, p));
  }
  A = mix(pow(max(A, 0.004), vec3(1.0 - gone)), mix(A, vec3(1.0), gone), night);  // a dark photo lightens evenly: as a power it would break into grains
  // --- what comes up: density grows, the darkest strokes first, pale washes last
  vec2 qb = q + dq * 0.55 * (1.0 - smoothstep(0.5, 1.0, b));
  vec3 B = min(tr(uTo, mir(qb), uGroundB), 1.06);
  float dens = clamp(-log(max(lum(B), 0.02)) * 0.75, 0.0, 1.0), st = mix(0.46, 0.14, dens) + 0.10 * (fib - 0.5);
  float there = brushed(q, p);
  float dev = smoothstep(st, st + mix(0.52, 0.42, dens), t) * there;
  B = pow(max(B, 0.01), vec3(dev * (1.0 + 0.10 * (fib - 0.45) * (1.0 - dens))));
  // --- ink still in the water, and the rim it leaves
  float ink = max(wt.g, 0.0), rim = wt.a * reach * (1.0 - 0.62 * smoothstep(0.45, 1.0, b)) * (1.0 - uDone);
  float D = (1.0 - exp(-ink * 1.15)) * 3.0 * (0.80 + 0.40 * fib) * max(reach, smoothstep(0.25, 0.7, wt.r)) +
            rim * 2.0 * (0.6 + 0.8 * fib) * (1.0 - 0.85 * past) + (stain + 0.22 * damp * (1.0 - past)) * (1.0 - uDone);
  // ink that ran past the sheet dries away before the painting is finished, so it never ends as a frame
  float veil = mix(uOut, 1.0, there) * (1.0 - 0.35 * past);
  D *= veil;
  vec3 I = exp(-D * (1.0 - uDone) * vec3(1.02, 0.99, 0.93));  // dry at last: what the water left on bare paper is gone
  vec3 c = pa.rgb * A * B * I;
  // --- wet paper: a little darker, and it catches the light
  float w = smoothstep(0.03, 0.7, wt.r) * (1.0 - uDone) * veil;
  vec2 n = vec2(texture(uWet, u + vec2(uPx.x * 2.0, 0)).r - texture(uWet, u - vec2(uPx.x * 2.0, 0)).r,
                texture(uWet, u + vec2(0, uPx.y * 2.0)).r - texture(uWet, u - vec2(0, uPx.y * 2.0)).r);
  c *= 1.0 - 0.055 * w;
  c += vec3(1.0, 0.98, 0.94) * w * (0.030 * smoothstep(0.55, 0.9, fib) + clamp(dot(n, vec2(-0.5, 0.85)) * 1.6, 0.0, 0.10));
  c += (h12(gl_FragCoord.xy) - 0.5) / 255.0;
  o = vec4(clamp(c, 0.0, 1.0), 1.0);
}
`,
};

const MAXSEG = 10;
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
const hexRGB = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16) / 255);
/** Any CSS colour as #rrggbb, also var(--paper) as it is in this element; null when it is not a solid colour. */
const toHex = (c, el) => {
  const x = document.createElement('canvas').getContext('2d', { willReadFrequently: true }),
    outer = document.createElement('span'),
    probe = outer.appendChild(document.createElement('span'));
  outer.style.cssText = 'display:none;color:rgb(1,2,3)'; // what an unknown colour or an empty variable would inherit
  probe.style.color = c;
  el.append(outer);
  const found = getComputedStyle(probe).color;
  outer.remove();
  if (!probe.style.color || found.replace(/\s/g, '') === 'rgb(1,2,3)') return null;
  x.fillStyle = found;
  x.fillRect(0, 0, 1, 1);
  const [r, g, b, a] = x.getImageData(0, 0, 1, 1).data;
  return a < 255 ? null : '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
};
const loadImage = (src) =>
  new Promise((ok, no) => {
    const i = new Image();
    i.crossOrigin = 'anonymous';
    i.decoding = 'async';
    i.onload = () => ok(i);
    i.onerror = () => no(new Error('ink-bloom: cannot load ' + src));
    i.src = src;
  });

/**
 * @param {HTMLElement} el   the element to fill (give it a size)
 * @param {object} opt       see ink-bloom.d.ts
 */
export function createInkBloom(el, opt = {}) {
  const o = {
    src: '.',
    fit: 'paper',
    demo: true,
    finishAt: 0.5,
    hover: true,
    seal: true,
    paper: null,
    loop: true,
    touch: 'none',
    maxDpr: 2,
    tier: 'auto',
    manual: false,
    rest: null,
    bloom: 1,
    ...Object.fromEntries(Object.entries(opt).filter(([, v]) => v !== undefined)), // a wrapper may pass every option, set or not
  };
  const usual = { tier: 'auto', fit: 'paper', finishAt: 0.5, bloom: 1, maxDpr: 2, rest: null };
  const sane = (k, ok, say) => {
    if (o[k] == null || ok(o[k])) return void (o[k] ??= usual[k]);
    console.warn(`ink-bloom: ${k} is ${say}, not '${o[k]}'; using the usual one`);
    o[k] = usual[k];
  };
  const least = (a) => (v) => typeof v === 'number' && v >= a; // not NaN
  sane('tier', (v) => ['auto', 'sm', 'lg'].includes(v), 'auto, sm or lg');
  sane('fit', (v) => ['paper', 'cover'].includes(v), 'paper or cover');
  sane('finishAt', least(0), 'a number from 0');
  sane('bloom', least(0.1), 'a number from 0.1');
  sane('maxDpr', least(0.25), 'a number from 0.25');
  sane('rest', least(0), 'a number of seconds');
  if (o.paper && !(o.paper = toHex(o.paper, el)))
    console.warn(`ink-bloom: '${opt.paper}' is not a solid CSS colour; using the paper of the scene`);
  if (o.margin && !([0, 1].every((i) => o.margin[i] >= 0 && o.margin[i] < 0.5) && o.margin.length === 2)) {
    console.warn(`ink-bloom: margin is two numbers from 0 to 0.49, not '${o.margin}'; using the usual one`);
    o.margin = null;
  }
  const base = new URL(o.src.replace(/\/?$/, '/'), document.baseURI).href;
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
  const subs = {};
  const emit = (n, d) => {
    for (const f of subs[n] || []) f(d);
    el.dispatchEvent(new CustomEvent('ink' + n, { detail: d }));
  };

  const canvas = document.createElement('canvas');
  canvas.style.cssText = `position:absolute;inset:0;width:100%;height:100%;display:block;touch-action:${o.touch};cursor:crosshair`;
  canvas.setAttribute('role', 'button');
  canvas.tabIndex = 0;
  canvas.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      api.finish();
    }
  });
  const sealEl = new Image();
  sealEl.crossOrigin = 'anonymous';
  sealEl.onerror = () => (sealEl.style.visibility = 'hidden'); // a missing seal is no seal, not a broken picture
  sealEl.alt = '';
  sealEl.style.cssText = 'position:absolute;pointer-events:none;opacity:0;mix-blend-mode:multiply;will-change:transform,opacity';
  const placed = getComputedStyle(el).position === 'static';
  if (placed) el.style.position = 'relative';
  el.append(canvas, sealEl);

  let gl,
    P,
    T,
    quad,
    scene,
    dead = false,
    raf = 0,
    last = 0,
    time = 0,
    W = 0,
    H = 0,
    dpr = 1,
    size = [1, 1],
    rect = [0, 0, 1, 1];
  let wetFor = 0,
    flood = 0,
    from = 0,
    to = 1,
    done = false,
    covered = 0,
    lastTouch = -9,
    ghost = null,
    started = false,
    dirty = true,
    drawn = 0,
    ema = 16,
    slow = 0,
    visible = true,
    fill = 0,
    fading = false,
    keep = 1,
    dropped = null;
  const segs = [],
    tex = new Map(),
    imgs = new Map(),
    GRID = 40;
  let grid = new Uint8Array(GRID * GRID);
  const layers = () => [{ id: 'photo', photo: true, file: scene.photo, ground: '#ffffff' }, ...scene.paintings];
  const PAPER = () => hexRGB(o.paper || scene.paper || '#f3ecdd');

  // ---------- WebGL plumbing
  const compile = (src) => {
    const mk = (t, s) => {
      const x = gl.createShader(t);
      gl.shaderSource(x, s);
      gl.compileShader(x);
      return x;
    };
    const p = gl.createProgram(),
      v = mk(gl.VERTEX_SHADER, VS),
      f = mk(gl.FRAGMENT_SHADER, src);
    gl.attachShader(p, v);
    gl.attachShader(p, f);
    gl.bindAttribLocation(p, 0, 'p');
    gl.linkProgram(p);
    return { p, f };
  };
  const finish = (q, name) => {
    if (!gl.getProgramParameter(q.p, gl.LINK_STATUS))
      throw new Error(`ink-bloom shader ${name}: ${gl.getShaderInfoLog(q.f) || gl.getProgramInfoLog(q.p)}`);
    q.u = {};
    for (let i = 0, n = gl.getProgramParameter(q.p, gl.ACTIVE_UNIFORMS); i < n; i++) {
      const a = gl.getActiveUniform(q.p, i).name.replace('[0]', '');
      q.u[a] = gl.getUniformLocation(q.p, a);
    }
  };
  const target = (w, h, int, fmt, type) => {
    const t = gl.createTexture();
    gl.activeTexture(gl.TEXTURE7);
    gl.bindTexture(gl.TEXTURE_2D, t);
    for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.LINEAR);
    for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
    gl.texImage2D(gl.TEXTURE_2D, 0, int, w, h, 0, fmt, type, null);
    const f = gl.createFramebuffer();
    gl.bindFramebuffer(gl.FRAMEBUFFER, f);
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, t, 0);
    const ok = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE;
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);
    return { t, f, w, h, ok };
  };
  const half = (w, h, n) =>
    target(w, h, [0, gl.R16F, gl.RG16F, 0, gl.RGBA16F][n], [0, gl.RED, gl.RG, 0, gl.RGBA][n], gl.HALF_FLOAT);
  const pair = (...a) => {
    const p = {
      a: half(...a),
      b: half(...a),
      swap() {
        [p.a, p.b] = [p.b, p.a];
      },
    };
    return p;
  };
  const drop = (x) => {
    for (const q of x ? (x.a ? [x.a, x.b] : [x]) : []) {
      gl.deleteTexture(q.t);
      gl.deleteFramebuffer(q.f);
    }
  };
  const pass = (name, to, inputs = {}, nums = {}) => {
    const q = P[name];
    gl.useProgram(q.p);
    gl.bindFramebuffer(gl.FRAMEBUFFER, to ? to.f : null);
    const w = to ? to.w : W,
      h = to ? to.h : H;
    gl.viewport(0, 0, w, h);
    gl.uniform2f(q.u.uPx, 1 / w, 1 / h);
    gl.uniform2f(q.u.uSize, size[0], size[1]);
    let unit = 0;
    for (const k in inputs) {
      gl.activeTexture(gl.TEXTURE0 + unit);
      gl.bindTexture(gl.TEXTURE_2D, inputs[k].t || inputs[k]);
      gl.uniform1i(q.u[k], unit++);
    }
    for (const k in nums) {
      const v = nums[k],
        l = q.u[k];
      if (l == null) continue;
      if (typeof v === 'number') gl.uniform1f(l, v);
      else gl['uniform' + v.length + 'f'](l, ...v);
    }
    gl.drawArrays(gl.TRIANGLES, 0, 3);
  };

  function initGL() {
    gl = canvas.getContext('webgl2', {
      alpha: false,
      antialias: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: !!o.manual,
    });
    if (!gl || (!gl.getExtension('EXT_color_buffer_float') && !gl.getExtension('EXT_color_buffer_half_float'))) return false;
    gl.getExtension('EXT_color_buffer_half_float');
    gl.getExtension('OES_texture_float_linear');
    const t = half(4, 4, 4),
      ok = t.ok;
    drop(t);
    if (!ok) return false;
    quad = gl.createBuffer();
    gl.bindBuffer(gl.ARRAY_BUFFER, quad);
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW);
    gl.enableVertexAttribArray(0);
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);
    gl.disable(gl.BLEND);
    P = {};
    for (const k in F) P[k] = compile(F[k]); // all start compiling together, then are collected
    for (const k in F) finish(P[k], k);
    return true;
  }

  // ---------- layout
  function layout() {
    const r = el.getBoundingClientRect(),
      w = Math.max(2, el.clientWidth || r.width),
      h = Math.max(2, el.clientHeight || r.height);
    dpr = Math.min(window.devicePixelRatio || 1, o.maxDpr) * (slow > 1 ? 0.7 : 1);
    const cap = Math.sqrt(4.2e6 / (w * h * dpr * dpr));
    if (cap < 1) dpr *= cap;
    const nw = Math.round(w * dpr),
      nh = Math.round(h * dpr),
      ar = scene.width / scene.height;
    let rw,
      rh,
      cx = 0.5,
      cy = 0.5;
    if (o.fit === 'cover') {
      if (w / h > ar) {
        rw = w;
        rh = w / ar;
      } else {
        rh = h;
        rw = h * ar;
      }
      const f = scene.focus || [0.5, 0.5];
      cx = 0.5 + (((0.5 - f[0]) * Math.max(0, rw - w)) / w) * 0.9;
      cy = 0.5 + (((0.5 - f[1]) * Math.max(0, rh - h)) / h) * 0.9;
    } else {
      const m = o.margin || (w < 640 ? [0.045, 0.15] : [0.07, 0.1]);
      rw = Math.min(w * (1 - 2 * m[0]), h * (1 - 2 * m[1]) * ar);
      rh = rw / ar;
      cy = w < h ? 0.46 : 0.48;
    }
    const oldRect = T && rect;
    rect = [cx - rw / w / 2, 1 - (cy + rh / h / 2), rw / w, rh / h]; // y up
    const s = Math.min(w, h);
    size = [w / s, h / s];
    placeFlat();
    if (!gl || gl.isContextLost()) return placeSeal(); // a lost GPU: laid out again when it is back
    if (nw === W && nh === H && T) return placeSeal();
    const aspectChanged = !T || Math.abs(W / H - nw / nh) > 0.01;
    W = canvas.width = nw;
    H = canvas.height = nh;
    if (aspectChanged) {
      const was = T,
        wasRect = oldRect;
      const phone = Math.min(w, h) < 560,
        L = phone ? 560 : slow ? 600 : 800,
        V = phone ? 144 : 224,
        k = Math.max(size[0], size[1]);
      const ww = Math.max(2, Math.round((L * size[0]) / k)),
        wh = Math.max(2, Math.round((L * size[1]) / k)),
        vw = Math.max(2, Math.round((V * size[0]) / k)),
        vh = Math.max(2, Math.round((V * size[1]) / k));
      T = {
        wet: pair(ww, wh, 4),
        reach: pair(ww, wh, 2),
        soak: half(ww, wh, 4),
        vel: pair(vw, vh, 2),
        prs: pair(vw, vh, 1),
        div: half(vw, vh, 1),
        curl: half(vw, vh, 1),
        disp: pair(vw, vh, 2),
      };
      pass('soak', T.soak);
      clear(['wet', 'reach', 'vel', 'disp', 'prs']);
      if (was && wasRect)
        for (const k of ['wet', 'reach'])
          for (const q of [T[k].a, T[k].b]) pass('copy', q, { uSrc: was[k].a }, { uOld: wasRect, uNew: rect });
      for (const k in was || {}) drop(was[k]);
    } else drop(T.paper);
    T.paper = target(W, H, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE);
    pass('paper', T.paper, {}, { uPaper: PAPER(), uDpr: dpr });
    dirty = true;
    placeSeal();
  }
  const clear = (names) => {
    for (const k of names)
      for (const q of [T[k].a, T[k].b]) {
        gl.bindFramebuffer(gl.FRAMEBUFFER, q.f);
        gl.clearColor(0, 0, 0, 0);
        gl.clear(gl.COLOR_BUFFER_BIT);
      }
  };
  function clearInk() {
    if (T) clear(['wet', 'reach', 'vel', 'disp', 'prs']);
    fill = 0;
    fading = false;
    keep = 1;
    grid.fill(0);
    covered = 0;
    flood = 0;
    segs.length = 0;
  }

  // ---------- pictures
  const tierOf = () => {
    if (scene.tiers.includes(o.tier)) return o.tier;
    const px = Math.max(rect[2] * W, rect[3] * H);
    return px > 1400 && scene.tiers.includes('lg') ? 'lg' : scene.tiers[0];
  };
  let loaded = ''; // the size in use
  const url = (i) => base + (loaded ||= tierOf()) + '-' + layers()[i].file;
  async function picture(i) {
    if (tex.has(i)) return tex.get(i);
    if (!imgs.has(i)) {
      imgs.set(
        i,
        loadImage(url(i)).catch((e) => {
          imgs.delete(i); // the next call tries again
          throw e;
        }),
      );
    }
    const im = await imgs.get(i);
    if (dead || !gl || gl.isContextLost()) return im; // when the GPU is back, what is needed is loaded again
    return tex.get(i) || upload(i, im);
  }
  // the element has grown: what was loaded for a small sheet comes again in the large size
  let later = 0;
  function sharpen() {
    if (loaded === 'lg' || tierOf() !== 'lg') return;
    loaded = 'lg';
    imgs.clear();
    for (const i of tex.keys())
      loadImage(url(i)).then(
        (im) => {
          if (dead || !T || gl.isContextLost()) return;
          const old = tex.get(i);
          upload(i, im);
          gl.deleteTexture(old);
          dirty = true;
          draw();
        },
        () => {}, // the small one stays
      );
  }
  function upload(i, im) {
    const t = gl.createTexture();
    gl.activeTexture(gl.TEXTURE7);
    gl.bindTexture(gl.TEXTURE_2D, t);
    gl.pixelStorei(gl.UNPACK_COLORSPACE_CONVERSION_WEBGL, gl.NONE);
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGB8, gl.RGB, gl.UNSIGNED_BYTE, im);
    gl.generateMipmap(gl.TEXTURE_2D);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR_MIPMAP_LINEAR);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
    tex.set(i, t);
    return t;
  }

  // ---------- the seal (the painter's red stamp, put down when the painting is finished)
  function placeSeal() {
    const s = scene && scene.seal;
    if (!s || !o.seal) return;
    if (!sealEl.src) sealEl.src = base + s.file; // ready before the painting is
    const w = el.clientWidth,
      h = el.clientHeight,
      k = Math.max(Math.min(rect[2] * w * s.size, w * 0.16), 26),
      kh = k * (s.ratio || 1);
    const spot = ([x, y]) => [(rect[0] + rect[2] * x) * w, (1 - rect[1] - rect[3] + rect[3] * y) * h];
    const seen = ([x, y]) => x > k * 0.9 && x < w - k * 0.9 && y > kh * 0.8 && y < h - kh * 0.8;
    // when the picture is cropped, its best corner may be out of sight: take the next quiet place that is not
    let [x, y] = [[s.x, s.y], ...(s.spots || [])].map(spot).find(seen) || spot([s.x, s.y]);
    if (o.fit === 'cover') {
      x = clamp(x, k * 0.9, Math.max(k * 0.9, w - k * 0.9));
      y = clamp(y, kh * 0.8, Math.max(kh * 0.8, h - kh * 0.8));
    }
    sealEl.style.width = k + 'px';
    sealEl.style.left = x - k / 2 + 'px';
    sealEl.style.top = y - kh / 2 + 'px';
  }
  let anim = null;
  const play = (k, t) => {
    anim = sealEl.animate(k, t);
    if (o.manual) anim.pause();
  }; // with a manual clock the seal waits for tick() too
  const stamp = (quiet = still) => {
    if (!scene.seal || !o.seal) return;
    sealEl.style.opacity = 0.93;
    if (!quiet)
      play(
        [
          { opacity: 0, transform: 'scale(1.55) rotate(-5deg)' },
          { opacity: 1, transform: 'scale(.965) rotate(.6deg)', offset: 0.55 },
          { opacity: 0.93, transform: 'none' },
        ],
        { duration: 420, easing: 'cubic-bezier(.5,0,.75,.4)' },
      );
  };
  const lift = () => {
    if (+sealEl.style.opacity) {
      sealEl.style.opacity = 0;
      if (!still)
        play(
          [
            { opacity: 0.93, filter: 'blur(0)' },
            { opacity: 0, filter: 'blur(5px)' },
          ],
          { duration: 900 },
        );
    }
  };

  // ---------- the hand
  // x, y in stage units (short side = 1, y up); ink 0..1 is how loaded the brush is
  let pen = null;
  function dab(x, y, ms, ink, kind = 1) {
    if (!T || dropped || fading) return;
    if (done && kind < 2) {
      if (pen) ripple(x, y, ms);
      pen = { x, y, r: 0.05 };
      return;
    }
    if (done && !beginNext()) return; // the last painting, and no way round
    const p = pen && kind ? pen : { x, y, r: 0.018, first: true },
      d = Math.hypot(x - p.x, y - p.y),
      sp = (d / Math.max(ms, 8)) * 1000;
    const way = (p.way || 0) + d,
      press = 1 + 0.26 * Math.sin(way * 8.3 + 0.8) * Math.sin(way * 3.1 + 2); // a hand is never even
    const want = clamp(0.078 - 0.02 * Math.min(sp, 2.4), 0.03, 0.078) * press * o.bloom * (0.82 + 0.18 * ink),
      r = p.r + (want - p.r) * 0.25;
    const k = Math.min(1, (ms / 1000) * 60),
      dry = clamp((sp - 1.5) / 2.5, 0, 0.85),
      len = Math.min(1, 0.25 + d / r);
    begun();
    if (segs.length >= 60) segs.shift();
    segs.push({
      a: [p.x, p.y, x, y],
      v: [((x - p.x) / Math.max(ms, 8)) * 1000 * 0.45, ((y - p.y) / Math.max(ms, 8)) * 1000 * 0.45],
      r,
      water: (p.first ? 0.9 : 0.4) * Math.max(k, 0.4) * len,
      ink: (p.first ? 1.0 : 0.46) * Math.max(k, 0.4) * len * ink,
      dry,
    });
    if (sp > 1.9 && Math.random() < 0.3) {
      const a = Math.atan2(y - p.y, x - p.x) + (Math.random() - 0.5) * 1.5,
        q = r * (1.3 + Math.random() * 2.2),
        dx = x + Math.cos(a) * q,
        dy = y + Math.sin(a) * q;
      segs.push({ a: [dx, dy, dx, dy], v: [0, 0], r: 0.005 + 0.013 * Math.random() ** 2, water: 1.1, ink: 1.2 * ink, dry: 0 });
    }
    pen = { x, y, r, way };
    lastTouch = clock();
    started = true;
    if (!ghost) mine = true;
    mark(p.x, p.y, x, y, r);
    wake();
  }
  const ripple = (x, y, ms) => {
    if (segs.length < 20)
      segs.push({
        a: [pen.x, pen.y, x, y],
        v: [((x - pen.x) / Math.max(ms, 8)) * 160, ((y - pen.y) / Math.max(ms, 8)) * 160],
        r: 0.05,
        water: 0,
        ink: 0,
        dry: 0,
      });
    wake(1.2);
  };
  function mark(x0, y0, x1, y1, r) {
    // how much of the photo has been painted over
    const n = 1 + Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 0.02);
    for (let i = 0; i <= n; i++) {
      const u = (x0 + ((x1 - x0) * i) / n) / size[0],
        v = (y0 + ((y1 - y0) * i) / n) / size[1],
        R = r * 1.7;
      const gx = ((u - rect[0]) / rect[2]) * GRID,
        gy = ((v - rect[1]) / rect[3]) * GRID,
        rx = (R / size[0] / rect[2]) * GRID,
        ry = (R / size[1] / rect[3]) * GRID;
      for (let b = Math.max(0, Math.floor(gy - ry)); b <= Math.min(GRID - 1, gy + ry); b++)
        for (let a = Math.max(0, Math.floor(gx - rx)); a <= Math.min(GRID - 1, gx + rx); a++)
          if (!grid[b * GRID + a] && ((a + 0.5 - gx) / rx) ** 2 + ((b + 0.5 - gy) / ry) ** 2 < 1) {
            grid[b * GRID + a] = 1;
            covered += 1 / (GRID * GRID);
          }
    }
    if (!flood && covered > o.finishAt) startFlood();
  }
  let floodT = 0;
  const startFlood = () => {
    if (!flood && !done && !dropped) {
      begun();
      flood = 1;
      fading = still; // with reduced motion the painting fades in, nothing runs
      floodT = 0;
      emit('flood');
      wake();
    }
  };
  // what comes after a finished sheet; -1: nothing, it was the last one and loop is off
  const after = (i) => (i + 1 < layers().length ? i + 1 : o.loop ? 0 : -1);
  function beginNext(i) {
    i ??= after(to);
    if (i < 0 || i === to) return false;
    from = to;
    to = i;
    done = false;
    clearInk();
    lift();
    dirty = true;
    picture(to).then(
      () => {
        dirty = true;
        wake();
      },
      (error) => notThere(i, error),
    );
    return true;
  }
  // a picture did not arrive: the sheet that was there comes back, and can be turned again
  function notThere(i, error) {
    if (dead || to !== i) return;
    ghost = dropped = null;
    flood = 0;
    to = from;
    clearInk();
    done = true;
    fill = doneK = 1;
    if (!layers()[to].photo) stamp(true);
    draw();
    emit('error', { id: layers()[i].id, error });
  }
  // the first ink on a sheet
  let told = '';
  function begun() {
    const way = layers()[from].id + '>' + layers()[to].id;
    if (done || told === way) return;
    told = way;
    emit('begin', { from: layers()[from].id, to: layers()[to].id });
  }
  function complete() {
    if (!tex.has(to)) return; // still on its way
    done = true;
    told = '';
    flood = 0;
    segs.length = 0;
    pen = null;
    if (!layers()[to].photo) stamp();
    emit('complete', { id: layers()[to].id });
    if (after(to) >= 0) picture(after(to)).catch(() => {});
  }

  const at = (e) => {
    const r = canvas.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * size[0], (1 - (e.clientY - r.top) / r.height) * size[1]];
  };
  // every finger, and every stroke painted by code, has a brush of its own
  const hands = new Map(),
    strokes = new Set(); // under way, with a manual clock
  const using = (hand, paint) => {
    pen = hand.pen || null;
    paint();
    hand.pen = pen;
    pen = null;
  };
  const pressed = () => [...hands.values()].some((h) => h.down);
  const settle = (hand) => {
    if (!hand.start) return;
    clearTimeout(hand.rest);
    const [x, y] = hand.start;
    hand.start = null;
    if (!dead && T && !done) using(hand, () => dab(x, y, 16, 1));
    else hand.pen = { x, y, r: 0.05 };
  };
  const onDown = (e) => {
    if (e.button) return;
    letGo();
    if (o.touch === 'none') canvas.setPointerCapture?.(e.pointerId);
    const [x, y] = at(e),
      hand = { down: true, travel: 0, time: e.timeStamp, pen: null };
    hands.set(e.pointerId, hand);
    if (e.pointerType === 'touch' && o.touch !== 'none' && !done) {
      // it may be a visitor who scrolls past: no ink until the finger rests, or goes across
      hand.start = [x, y];
      hand.rest = setTimeout(() => settle(hand), 130);
      return;
    }
    if (done) hand.pen = { x, y, r: 0.05 };
    else using(hand, () => dab(x, y, 16, 1));
  };
  const onMove = (e) => {
    const mouse = e.pointerType === 'mouse';
    let hand = hands.get(e.pointerId);
    if (!hand?.down && !(mouse && o.hover && !still && !ghost?.sweep)) return;
    if (!hand?.down && !started && e.timeStamp - born < 400) return;
    if (ghost && mouse && !hand?.down) {
      if (e.movementX ** 2 + e.movementY ** 2 < 9) return;
    }
    letGo();
    if (!hand) hands.set(e.pointerId, (hand = { down: false, travel: 0, time: e.timeStamp, last: 0, pen: null }));
    if (hand.start) {
      const [x, y] = at(e),
        [dx, dy] = [Math.abs(x - hand.start[0]), Math.abs(y - hand.start[1])];
      if (dx + dy < 0.012) return;
      if (dy > dx) {
        // up or down: if it is a scroll the browser takes it now, but a busy page hears of that late
        clearTimeout(hand.rest);
        if (dy < 0.09 || e.timeStamp - hand.time < 250) return;
      }
      settle(hand);
    }
    const { down } = hand,
      ev = e.getCoalescedEvents?.() || [],
      list = ev.length ? ev.filter((_, i) => i === ev.length - 1 || i % 3 === 2) : [e];
    for (const c of list) {
      const [x, y] = at(c),
        ms = clamp(c.timeStamp - hand.time, 1, 60);
      hand.time = c.timeStamp;
      if (!hand.pen || (!down && e.timeStamp - hand.last > 220)) {
        hand.pen = { x, y, r: down ? 0.05 : 0.03 };
        continue;
      }
      if (done && down) {
        hand.travel += Math.hypot(x - hand.pen.x, y - hand.pen.y);
        if (hand.travel < 0.05) {
          using(hand, () => ripple(x, y, ms));
          hand.pen = { x, y, r: 0.05 };
          continue;
        }
      }
      using(hand, () => dab(x, y, ms, down ? 1 : 0.62, down && done ? 2 : 1));
    }
    hand.last = e.timeStamp;
  };
  const born = performance.now(); // a mouse that already lay there when the page opened is not a stroke
  const onUp = (e) => {
    const hand = hands.get(e.pointerId);
    if (!hand) return;
    if (e.type === 'pointerup') settle(hand);
    clearTimeout(hand.rest);
    hands.delete(e.pointerId);
    if (hand.down && !done && covered) wake(0.1); // the ink may have dried under a hand that kept still: `rest` counts again
  };
  canvas.addEventListener('pointerdown', onDown);
  canvas.addEventListener('pointermove', onMove);
  canvas.addEventListener('pointerleave', (e) => {
    if (!hands.get(e.pointerId)?.down) hands.delete(e.pointerId);
  });
  addEventListener('pointerup', onUp);
  addEventListener('pointercancel', onUp);

  // before anyone touches it, one stroke paints itself: that is the instruction
  const ghostPath = (k) => {
    const e = k < 0.5 ? 2 * k * k : 1 - (2 - 2 * k) ** 2 / 2,
      f = scene.focus || [0.5, 0.5],
      cx = clamp(f[0], 0.38, 0.62),
      cy = 1 - clamp(f[1], 0.38, 0.62);
    const u = cx + (e - 0.5) * 0.62,
      v = cy + Math.sin(e * 5.4 + 0.5) * 0.13 - (e - 0.5) * 0.1;
    return [(rect[0] + rect[2] * u) * size[0], (rect[1] + rect[3] * v) * size[1]];
  };
  // and when it is asked to paint a sheet, a hand goes over what can be seen of it, there and back
  const sweepPath = (k) => {
    const l = Math.max(rect[0], 0),
      b = Math.max(rect[1], 0),
      w = Math.min(rect[0] + rect[2], 1) - l,
      h = Math.min(rect[1] + rect[3], 1) - b;
    const { side, lean, sway } = ghost; // no two sweeps alike, or the ink that meets in the middle draws the same ring each time
    const x = 0.5 - side * (0.4 - 0.06 * k) * Math.cos(k * Math.PI * (2 + 0.25 * lean)),
      y = 0.28 + 0.44 * k * k * (3 - 2 * k) + 0.07 * Math.sin(k * 9 + sway) + 0.05 * lean * (x - 0.5);
    return [(l + w * x) * size[0], (b + h * (1 - y)) * size[1]];
  };
  function letGo() {
    // a real hand takes over
    const s = ghost?.sweep;
    ghost = null;
    if (s) startFlood();
  }
  function stepGhost(dt) {
    if (!ghost) return;
    const k0 = ghost.k;
    ghost.k += dt / (ghost.sweep ? 1.5 : 1.9);
    if (ghost.k < 0) {
      wake();
      return;
    }
    const n = 3;
    for (let i = 1; i <= n; i++) {
      const k = Math.max(k0, 0) + ((Math.min(1, ghost.k) - Math.max(k0, 0)) * i) / n;
      const g = ghost;
      if (!g) return;
      const [x, y] = (g.sweep ? sweepPath : ghostPath)(k);
      using(g, () => dab(x, y, (dt * 1000) / n, 1));
    }
    if (ghost.sweep && ghost.k > 0.7) startFlood();
    if (ghost.k >= 1) {
      const hint = !ghost.sweep;
      ghost = null;
      pen = null;
      if (hint) emit('hint');
    }
  }

  // `rest` is in real seconds: on a slow device the ink runs slower, but a hand is not away for longer
  const clock = () => (o.manual ? time : performance.now() / 1000);
  // ---------- one step of time
  function simulate(dt) {
    time += dt;
    wetFor -= dt;
    doneK = clamp(doneK + (done ? dt / 1.8 : -dt * 4), 0, 1);
    stepGhost(dt);
    if (dropped) {
      keep = Math.max(0, keep - dt / 0.35);
      if (!keep) {
        const f = dropped;
        dropped = null;
        clearInk();
        f();
      }
      return;
    }
    if (fading) {
      fill = Math.min(1, fill + dt / 0.7);
      wetFor = 1;
      if (fill >= 1) {
        fading = false;
        complete();
      }
      return;
    }
    if (flood) {
      floodT += dt;
      wetFor = 3;
      if (floodT > 9 || (floodT > 2 && Math.floor(floodT * 4) !== Math.floor((floodT - dt) * 4) && allDone())) complete();
    } else if (!done && mine && covered > 0.22 && clock() - lastTouch > (o.rest ?? 3.5) && o.finishAt <= 1 && !pressed())
      startFlood();
    const n = Math.min(MAXSEG, segs.length),
      use = segs.splice(0, n),
      A = new Float32Array(40),
      B = new Float32Array(40),
      C = new Float32Array(40);
    use.forEach((s, i) => {
      A.set(s.a, i * 4);
      B.set([clamp(s.v[0], -1.4, 1.4), clamp(s.v[1], -1.4, 1.4), s.r, s.ink || !s.water ? 0.42 : 0.2], i * 4);
      C.set([s.r, s.water, s.ink, s.dry], i * 4);
    });
    const seg = (q, b) => {
      gl.useProgram(P[q].p);
      gl.uniform4fv(P[q].u.uA, A);
      gl.uniform4fv(P[q].u[b], b === 'uB' ? B : C);
      gl.uniform1i(P[q].u.uN, n);
    };
    const t = { uDt: dt, uT: time % 500, uH: size[1] / T.vel.a.h };
    pass('curl', T.curl, { uVel: T.vel.a });
    const cu = { uVel: T.vel.a, uCurl: T.curl, uWet: T.wet.a };
    seg('vel', 'uB');
    pass('vel', T.vel.b, cu, t);
    T.vel.swap();
    pass('div', T.div, { uVel: T.vel.a }, t);
    for (let i = slow ? 8 : 14; i--;) {
      pass('prs', T.prs.b, { uPrs: T.prs.a, uDiv: T.div });
      T.prs.swap();
    }
    pass('grad', T.vel.b, { uVel: T.vel.a, uPrs: T.prs.a }, t);
    T.vel.swap();
    pass('disp', T.disp.b, { uVel: T.vel.a, uDisp: T.disp.a, uWet: T.wet.a }, t);
    T.disp.swap();
    const steps = Math.max(1, Math.round(dt * 60 * (T.wet.a.w / size[0] / 500) * (flood ? 2.6 : 2.0))); // fixed speed on paper, whatever the screen
    for (let i = 0; i < steps; i++) {
      seg('reach', 'uC');
      pass(
        'reach',
        T.reach.b,
        { uReach: T.reach.a, uSoak: T.soak },
        {
          ...t,
          uDt: dt / steps,
          uT: (time * 60 + i * 13.7) % 900,
          uFresh: i ? 0 : 1,
          uDiag: parity++ & 1,
          uFlood: flood,
          uRect: rect,
          uStep: size[0] / T.wet.a.w / (0.3 * o.bloom),
        },
      );
      T.reach.swap();
    }
    seg('pour', 'uC');
    pass('pour', T.wet.b, { uWet: T.wet.a, uVel: T.vel.a, uSoak: T.soak, uReach: T.reach.a }, { ...t, uRate: 0.62 });
    T.wet.swap();
    for (let i = slow ? 2 : 4; i--;) {
      pass('seep', T.wet.b, { uWet: T.wet.a, uSoak: T.soak });
      T.wet.swap();
    }
  }
  function allDone() {
    // a few pixels, four times a second, only while finishing
    const q = T.wet.a,
      px = new Float32Array(4);
    gl.bindFramebuffer(gl.FRAMEBUFFER, q.f);
    for (let j = 0; j < 4; j++)
      for (let i = 0; i < 4; i++) {
        const x = rect[0] + rect[2] * (0.04 + (0.92 * i) / 3),
          y = rect[1] + rect[3] * (0.04 + (0.92 * j) / 3);
        gl.readPixels(
          clamp(Math.floor(x * q.w), 0, q.w - 1),
          clamp(Math.floor(y * q.h), 0, q.h - 1),
          1,
          1,
          gl.RGBA,
          gl.FLOAT,
          px,
        );
        if (px[2] < 0.97) return false;
      }
    return true;
  }
  // a half-painted sheet dries away and leaves what was there before
  const giveUp = () =>
    new Promise((r) => {
      const before = dropped;
      told = '';
      ghost = null;
      flood = 0;
      dropped = () => {
        before?.();
        r();
      };
      wake();
    });
  let asked = 0,
    doneK = 0,
    parity = 0,
    mine = false; // mine: a person (or your code) has painted, not only the demo stroke
  function draw() {
    if (!T || !tex.has(from)) return;
    const L = layers(),
      has = tex.has(to) ? to : from, // until the next picture has arrived the ink runs over the old one
      a = L[from],
      b = L[has],
      calm = clamp(wetFor / 1.0, 0, 1);
    const photoTo = b.photo,
      ga = a.photo ? PAPER() : hexRGB(a.ground),
      gb = photoTo ? PAPER() : hexRGB(b.ground);
    pass(
      'show',
      null,
      { uWet: T.wet.a, uDisp: T.disp.a, uPaperT: T.paper, uFrom: tex.get(from), uTo: tex.get(has) },
      {
        uRect: rect,
        uPaper: PAPER(),
        uGroundA: ga,
        uGroundB: gb,
        uFromPhoto: a.photo ? 1 : 0,
        uBleed: o.fit === 'cover' ? -1 : -0.01,
        uCalm: done && wetFor <= 0 ? 0 : calm,
        uDone: doneK,
        uOut: done ? 0 : flood ? clamp(1.35 - floodT / 1.5, 0, 1) : 1,
        uFill: fill,
        uKeep: keep,
      },
    );
    dirty = false;
    drawn++;
  }
  let resting = 0;
  function wake(s = 6.5) {
    wetFor = Math.max(wetFor, s);
    if (!raf && !dead && !o.manual && gl && visible) {
      last = 0;
      raf = requestAnimationFrame(frame);
    }
  }
  function frame(now) {
    raf = 0;
    if (dead || !T) return;
    if (last && now - last < 3.5) return void (raf = requestAnimationFrame(frame)); // a clock faster than any screen: the ink keeps its own pace
    const gap = last ? now - last : 16.7;
    last = now;
    if (gap < 200 && started) {
      ema += (Math.min(gap, 34) - ema) * 0.015; // one long frame says nothing about the device: half a second of them does
      if (drawn > 60 && ema > 20 && slow < 2) {
        slow++;
        ema = 16;
        drawn = 0;
        if (slow > 1) layoutSoft();
      }
    }
    const dt = clamp(gap / 1000, 0.004, 0.034);
    if (visible && !document.hidden) {
      if (wetFor > 0 || flood) simulate(dt);
      draw();
    }
    if (!visible) return; // comes back with the IntersectionObserver
    if (wetFor > 0 || flood || segs.length)
      raf ||= requestAnimationFrame(frame); // a stroke may have asked for it already: one loop, never two
    else {
      if (dirty) draw();
      // everything stands still, but a sheet left half painted finishes itself after `rest`: no need to draw until then
      const left = lastTouch + (o.rest ?? 3.5) - clock(),
        touch = lastTouch;
      clearTimeout(resting);
      if (left < 2e6 && !done && mine && covered > 0.22 && o.finishAt <= 1)
        resting = setTimeout(
          () => {
            if (dead || touch !== lastTouch || pressed()) return;
            wake(0.1);
          },
          Math.max(0, left) * 1000 + 30,
        );
    }
  }
  function layoutSoft() {
    const w = el.clientWidth,
      h = el.clientHeight;
    dpr *= 0.7;
    W = canvas.width = Math.round(w * dpr);
    H = canvas.height = Math.round(h * dpr);
    drop(T.paper);
    T.paper = target(W, H, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE);
    pass('paper', T.paper, {}, { uPaper: PAPER(), uDpr: dpr });
  }

  // ---------- without WebGL2: the same pictures on the same paper, one tap apart
  let flat = null,
    leaf = '',
    before = null,
    turns = 0;
  async function fallback() {
    canvas.style.display = 'none';
    before = el.style.background;
    el.style.background = o.paper || scene.paper || '#f3ecdd';
    flat = new Image();
    flat.alt = scene.alt || '';
    flat.style.cssText = 'position:absolute;cursor:pointer;transition:opacity .4s';
    const frame = document.createElement('div');
    frame.style.cssText = 'position:absolute;inset:0;overflow:hidden'; // with fit: 'cover' the picture is larger than the element
    frame.append(flat);
    el.insertBefore(frame, sealEl);
    flat.tabIndex = 0;
    flat.setAttribute('role', 'button');
    flat.setAttribute('aria-label', canvas.getAttribute('aria-label'));
    const next = () => turn().catch((error) => emit('error', { id: layers()[after(to)].id, error }));
    flat.addEventListener('click', next);
    flat.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        next();
      }
    });
    const i = layers().findIndex((l) => l.id === o.start);
    from = to = Math.max(0, i);
    layout();
    ro.observe(el);
    await turn(to, true);
  }
  function placeFlat() {
    if (flat)
      Object.assign(flat.style, {
        left: rect[0] * 100 + '%',
        top: (1 - rect[1] - rect[3]) * 100 + '%',
        width: rect[2] * 100 + '%',
        height: rect[3] * 100 + '%',
      });
  }
  // a painting without the paper it came on: its ground becomes white, and white multiplied on paper is paper
  async function onPaper(im, ground) {
    const c = document.createElement('canvas'),
      x = c.getContext('2d');
    c.width = im.naturalWidth;
    c.height = im.naturalHeight;
    x.drawImage(im, 0, 0);
    x.globalCompositeOperation = 'color-dodge'; // divides by the ground
    x.fillStyle = `rgb(${hexRGB(ground).map((v) => Math.round(255 * (1 - v)))})`;
    x.fillRect(0, 0, c.width, c.height);
    x.globalCompositeOperation = 'destination-in';
    if (o.fit !== 'cover')
      for (const [w, h] of [
        [c.width, 0],
        [0, c.height],
      ]) {
        const g = x.createLinearGradient(0, 0, w, h);
        for (const [at, a] of [
          [0, 0],
          [0.05, 1],
          [0.95, 1],
          [1, 0],
        ])
          g.addColorStop(at, `rgba(0,0,0,${a})`);
        x.fillStyle = g;
        x.fillRect(0, 0, c.width, c.height);
      }
    return URL.createObjectURL(await new Promise((r) => c.toBlob(r, 'image/png')));
  }
  async function turn(i = after(to), first = false) {
    if (i < 0) return;
    const l = layers()[i];
    const mine = ++turns,
      im = await loadImage(base + scene.tiers[0] + '-' + l.file); // when it fails, what is shown stays
    if (dead || mine !== turns) return;
    const src = l.photo ? im.src : await onPaper(im, l.ground);
    if (dead || mine !== turns) return;
    from = to;
    to = i;
    lift();
    if (!first && from !== to) emit('begin', { from: layers()[from].id, to: l.id });
    URL.revokeObjectURL(leaf);
    flat.src = leaf = src;
    await flat.decode().catch(() => {});
    if (dead || mine !== turns) return;
    flat.style.opacity = 1;
    flat.style.mixBlendMode = l.photo ? 'normal' : 'multiply';
    done = true;
    if (!l.photo) stamp();
    if (!first) emit('complete', { id: l.id });
  }

  // ---------- life cycle
  const ro = new ResizeObserver(() => {
    if (!scene || o.manual) return;
    layout();
    if (gl) {
      clearTimeout(later);
      later = setTimeout(() => dead || sharpen(), 300);
      draw();
      wake(0.1);
    }
  });
  const io = new IntersectionObserver((e) => {
    visible = e[0].isIntersecting;
    if (visible) {
      if (scene && ghostWaiting) startGhost();
      wake(0.2);
    }
  });
  let ghostWaiting = false;
  const startGhost = () => {
    ghostWaiting = false;
    ghost = { k: -0.45 };
    wake();
  };
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    cancelAnimationFrame(raf);
    raf = 0;
    T = null;
    tex.clear();
  });
  canvas.addEventListener('webglcontextrestored', async () => {
    W = H = 0;
    T = null;
    tex.clear();
    if (!initGL()) return await fallback();
    const half = { grid: grid.slice(), covered, flood };
    layout();
    clearInk();
    if (done) fill = 1;
    else if (half.covered) {
      // what was painted is known only roughly: enough to lay it down again
      grid = half.grid;
      covered = half.covered;
      flood = half.flood;
      const t = gl.createTexture();
      for (const [name, colour] of [
        ['wet', [0, 0, 255, 0]],
        ['reach', [40, 0, 0, 0]],
      ]) {
        gl.activeTexture(gl.TEXTURE7);
        gl.bindTexture(gl.TEXTURE_2D, t);
        gl.texImage2D(
          gl.TEXTURE_2D,
          0,
          gl.RGBA8,
          GRID,
          GRID,
          0,
          gl.RGBA,
          gl.UNSIGNED_BYTE,
          Uint8Array.from({ length: GRID * GRID * 4 }, (_, i) => grid[i >> 2] * colour[i & 3]),
        );
        for (const k of [gl.TEXTURE_MIN_FILTER, gl.TEXTURE_MAG_FILTER]) gl.texParameteri(gl.TEXTURE_2D, k, gl.LINEAR);
        for (const k of [gl.TEXTURE_WRAP_S, gl.TEXTURE_WRAP_T]) gl.texParameteri(gl.TEXTURE_2D, k, gl.CLAMP_TO_EDGE);
        for (const q of [T[name].a, T[name].b]) pass('copy', q, { uSrc: t }, { uOld: [0, 0, 1, 1], uNew: rect });
      }
      gl.deleteTexture(t);
    }
    await Promise.all([picture(from), picture(to)]);
    dirty = true;
    draw();
    wake();
    emit('restored');
  });

  const ready = (async () => {
    const res = await fetch(base + 'scene.json');
    if (!res.ok) throw new Error(`ink-bloom: no scene.json in ${base} (${res.status}); src is the folder build.py made`);
    scene = await res.json();
    canvas.setAttribute(
      'aria-label',
      (scene.alt ? scene.alt + '. ' : '') +
        (navigator.language?.startsWith('zh') ? '按回车，让墨晕开成中国画' : 'Press Enter to paint it'),
    );
    if (dead) return api; // gone before it began: it must not take one of the few GPU contexts of the page
    let ok = false;
    try {
      ok = initGL();
    } catch (e) {
      console.warn(e);
    }
    if (dead) return api;
    if (!ok) {
      gl = null;
      await fallback();
      emit('ready', { webgl: false });
      return api;
    }
    layout();
    // a canvas without a frame is black in some browsers: bare paper until the photo is there
    gl.bindFramebuffer(gl.FRAMEBUFFER, null);
    gl.clearColor(...PAPER(), 1);
    gl.clear(gl.COLOR_BUFFER_BIT);
    const first = picture(1); // both at once, but the photo does not wait for the painting
    first.catch(() => {});
    try {
      await picture(0);
    } catch (error) {
      emit('error', { id: layers()[0].id, error });
      throw error;
    }
    if (dead) return api;
    draw();
    await first.catch((error) => notThere(1, error));
    if (dead) return api;
    if (o.start && o.start !== 'photo') {
      const i = layers().findIndex((l) => l.id === o.start);
      if (i < 0) console.warn(`ink-bloom: no style '${o.start}' to start with`);
      else {
        to = i;
        await picture(to);
        done = true;
        fill = doneK = 1;
        stamp(true);
      }
    }
    draw();
    if (!o.manual) {
      ro.observe(el);
      io.observe(el);
    }
    if (o.demo && !done && !still && !started) {
      if (o.manual) ghost = { k: -0.2 };
      else if (visible) startGhost();
      else ghostWaiting = true;
    }
    emit('ready', { webgl: true });
    return api;
  })();

  const brush = {}; // for dab() and lift()
  const api = {
    ready,
    canvas,
    element: el,
    get state() {
      return {
        rect: [rect[0], 1 - rect[1] - rect[3], rect[2], rect[3]],
        from: scene && layers()[from].id,
        to: scene && layers()[to].id,
        done,
        covered,
        busy: visible && (wetFor > 0 || !!flood),
        frameMs: +ema.toFixed(1),
        quality: ['high', 'medium', 'low'][slow],
        webgl: !!gl,
      };
    },
    get styles() {
      return scene ? scene.paintings.map((p) => ({ id: p.id, name: p.name, title: p.title })) : [];
    },
    on(n, f) {
      (subs[n] ||= []).push(f);
      return () => {
        subs[n] = subs[n].filter((x) => x !== f);
      };
    },
    /** Paint a stroke by code. Points are [x, y] in 0..1 of the photo, y down. */
    stroke(points, { ms = 900, ink = 1 } = {}) {
      if (!scene)
        return void ready.then(
          () => api.stroke(points, { ms, ink }),
          () => {},
        );
      if (!gl || !points?.length) return;
      if (done && !beginNext()) return;
      letGo(); // a sheet that was finishing itself goes on doing so
      const S = points.map(([x, y]) => [(rect[0] + rect[2] * x) * size[0], (rect[1] + rect[3] * (1 - y)) * size[1]]);
      const hand = {};
      let t = 0,
        before = performance.now();
      // one step of the stroke; true when the brush is lifted
      const step = (dt) => {
        t += dt;
        const k = ms > 0 ? Math.min(1, t / ms) : 1,
          i = Math.max(0, Math.min(S.length - 2, Math.floor(k * (S.length - 1)))),
          f = k * (S.length - 1) - i;
        const [x, y] = S.length > 1 ? [0, 1].map((c) => S[i][c] + (S[i + 1][c] - S[i][c]) * f) : S[0];
        using(hand, () => dab(x, y, Math.max(dt, 8), ink));
        return k >= 1;
      };
      if (!(ms > 0)) return void S.forEach(([x, y]) => using(hand, () => dab(x, y, 16, ink))); // all at once
      step(0);
      if (o.manual) return void strokes.add(step); // time passes only in tick()
      const run = () => {
        if (dead) return;
        const now = performance.now(),
          dt = now - before;
        before = now;
        if (!step(dt)) requestAnimationFrame(run);
      };
      requestAnimationFrame(run);
    },
    dab(x, y, ms = 16, ink = 1) {
      if (!T) return;
      using(brush, () => dab((rect[0] + rect[2] * x) * size[0], (rect[1] + rect[3] * (1 - y)) * size[1], ms, ink, done ? 2 : 1));
    },
    lift() {
      brush.pen = null;
    },
    /** Let the ink finish the sheet by itself. On a finished sheet: go on to the next painting. */
    finish() {
      if (!scene)
        return void ready.then(
          () => api.finish(),
          () => {},
        );
      if (!gl) return void turn().catch((error) => emit('error', { id: layers()[after(to)].id, error }));
      if (done && !beginNext()) return;
      if (dropped) return void giveUp().then(() => api.finish());
      if (ghost?.sweep || flood) return;
      ghost = null;
      started = true;
      if (still || covered > 0.02) startFlood();
      else {
        ghost = { k: 0, sweep: true, side: Math.random() < 0.5 ? -1 : 1, lean: Math.random() * 2 - 1, sway: Math.random() * 6 };
        wake();
      }
    },
    /** Go to a style (or 'photo'), by ink. When it is called again before it got there, the last call wins. */
    async show(id) {
      await ready;
      const i = layers().findIndex((l) => l.id === id);
      if (i < 0)
        throw new Error(
          `ink-bloom: no style '${id}'; there are ${layers()
            .map((l) => l.id)
            .join(', ')}`,
        );
      const call = ++asked, // a name that does not exist must not cancel the call before it
        late = () => dead || call !== asked;
      if (late()) return;
      try {
        if (!gl) return await turn(i);
        await picture(i);
      } catch (error) {
        emit('error', { id, error });
        throw error;
      }
      if (late()) return;
      if (dropped) await giveUp(); // an earlier call is still clearing the sheet
      if (late()) return;
      const untouched = () => !covered && !fill && !ghost?.sweep;
      if (i === (done ? to : from)) {
        if (!done && !untouched()) await giveUp(); // already there; a half-painted sheet goes back
        ghost = null;
        return;
      }
      if (done) beginNext(i);
      else if (i !== to) {
        if (!untouched()) await giveUp();
        if (late()) return;
        to = i;
        dirty = true;
      }
      api.finish();
    },
    /** The finished sheet with its seal, as a Blob. */
    async toBlob(type = 'image/png', q = 0.92) {
      await ready;
      if (gl?.isContextLost())
        await new Promise((r) => {
          const off = api.on('restored', go),
            t = setTimeout(go, 4000);
          function go() {
            clearTimeout(t);
            off();
            r();
          }
        });
      if (dead || gl?.isContextLost()) return null; // the GPU did not come back: no picture is better than a black one
      const c = document.createElement('canvas'),
        x = c.getContext('2d'),
        w = el.clientWidth;
      let k;
      if (gl) {
        draw();
        c.width = W;
        c.height = H;
        k = W / w;
        x.drawImage(canvas, 0, 0);
      } else {
        k = flat.naturalWidth / (rect[2] * w);
        c.width = w * k;
        c.height = el.clientHeight * k;
        x.fillStyle = el.style.background;
        x.fillRect(0, 0, c.width, c.height);
        x.globalCompositeOperation = flat.style.mixBlendMode === 'normal' ? 'source-over' : 'multiply';
        x.drawImage(flat, rect[0] * c.width, (1 - rect[1] - rect[3]) * c.height, rect[2] * c.width, rect[3] * c.height);
      }
      if (+sealEl.style.opacity) await sealEl.decode().catch(() => {});
      if (+sealEl.style.opacity && sealEl.naturalWidth) {
        x.globalCompositeOperation = 'multiply';
        x.drawImage(
          sealEl,
          parseFloat(sealEl.style.left) * k,
          parseFloat(sealEl.style.top) * k,
          sealEl.clientWidth * k,
          sealEl.clientHeight * k,
        );
      }
      return new Promise((r) => c.toBlob(r, type, q));
    },
    /** For films and tests, with { manual: true }: advance time by hand and draw. */
    tick(dt = 1 / 60) {
      if (!T) return;
      for (const step of strokes) if (step(dt * 1000)) strokes.delete(step);
      simulate(dt);
      draw();
      if (anim && o.manual) anim.currentTime = (anim.currentTime || 0) + dt * 1000;
    },
    redraw() {
      if (!scene) return;
      W = 0;
      layout();
      draw();
    },
    destroy() {
      dead = true;
      cancelAnimationFrame(raf);
      clearTimeout(later);
      clearTimeout(resting);
      ro.disconnect();
      for (const hand of hands.values()) clearTimeout(hand.rest);
      io.disconnect();
      removeEventListener('pointerup', onUp);
      removeEventListener('pointercancel', onUp);
      gl?.getExtension('WEBGL_lose_context')?.loseContext();
      canvas.remove();
      sealEl.remove();
      flat?.parentNode.remove();
      URL.revokeObjectURL(leaf);
      if (before !== null) el.style.background = before;
      if (placed) el.style.position = '';
      if ('inkReady' in el.dataset) el.dataset.inkReady = 'gone'; // put back into the page, it starts again
    },
  };
  return api;
}

// <div data-ink-bloom="path/to/out" data-fit="cover" data-finish-at="0.4">: every option, written with dashes
if (typeof document !== 'undefined') {
  const value = (v) =>
    v === '' || v === 'true'
      ? true
      : v === 'false'
        ? false
        : /^-?[\d.]+$/.test(v)
          ? +v
          : /^-?[\d.]+\s*,\s*-?[\d.]+$/.test(v)
            ? v.split(',').map(Number)
            : v;
  const boot = (changes) => {
    for (const c of changes || [])
      for (const n of c.addedNodes)
        if (n.nodeType === 1)
          for (const e of [n, ...n.querySelectorAll('[data-ink-ready=gone]')])
            if (e.dataset?.inkReady === 'gone') delete e.dataset.inkReady;
    for (const el of document.querySelectorAll('[data-ink-bloom]:not([data-ink-ready])')) {
      const { inkBloom: src, ...rest } = el.dataset;
      el.dataset.inkReady = '';
      el.inkBloom = createInkBloom(el, {
        src: src || '.',
        ...Object.fromEntries(Object.entries(rest).map(([k, v]) => [k, value(v)])),
      });
    }
  };
  boot();
  new MutationObserver(boot).observe(document, { childList: true, subtree: true }); // and those that a script adds later
}
