// Full-screen post-processing passes (AO, reflections, bloom, grade) over the resolved HDR scene.
export const FS_VS = `out vec2 vUv;
void main() {
  vec2 p = vec2(float((gl_VertexID << 1) & 2), float(gl_VertexID & 2));
  vUv = p;
  gl_Position = vec4(p * 2.0 - 1.0, 0.0, 1.0);
}
`

// RGBA8 tier: the resolved scene, already tonemapped, onto the canvas.
export const COPY_FS = `precision highp float;
in vec2 vUv;
uniform sampler2D uSrc;
out vec4 fragColor;
void main() {
  fragColor = texture(uSrc, vUv);
}
`

// Scalable Ambient Obscurance (McGuire 2012) on the resolved depth buffer. Output: R = AO, G = view depth.
export const SSAO_FS = `precision highp float;
in vec2 vUv;
uniform sampler2D uDepth;
// The symmetric perspective's P[0], P[5], P[10], P[14]: a view position from depth without a matrix product.
uniform vec4 uProj;
uniform vec2 uRes;
uniform float uProjScale;
uniform float uRadius;
uniform float uIntensity;
uniform float uBias;
out vec4 outAO;

// Spiral sample directions, cos / sin of (i + 0.5) / 16 * 43.98; each pixel turns them by its own angle.
const vec2 DIRS[16] = vec2[](
  vec2(0.1951607, 0.9807713),
  vec2(-0.5557493, -0.8313499),
  vec2(0.8316690, 0.5552718),
  vec2(-0.9808832, -0.1945975),
  vec2(0.9806590, -0.1957239),
  vec2(-0.8310306, 0.5562266),
  vec2(0.5547940, -0.8319877),
  vec2(-0.1940341, 0.9809948),
  vec2(-0.1962871, -0.9805465),
  vec2(0.5567038, 0.8307111),
  vec2(-0.8323062, -0.5543162),
  vec2(0.9811061, 0.1934707),
  vec2(-0.9804336, 0.1968502),
  vec2(0.8303912, -0.5571808),
  vec2(-0.5538381, 0.8326244),
  vec2(0.1929072, -0.9812170)
);

vec3 viewPos(vec2 uv) {
  float zn = texture(uDepth, uv).r * 2.0 - 1.0;
  float z = -uProj.w / (zn + uProj.z);
  return vec3((uv * 2.0 - 1.0) * -z / uProj.xy, z);
}

void main() {
  float d0 = texture(uDepth, vUv).r;
  // Store a finite sky sentinel (< fp16 max 65504) so RG16F never overflows to +Inf -> NaN black bars
  if (d0 >= 0.99999) { outAO = vec4(1.0, 1000.0, 0.0, 1.0); return; }
  vec3 C = viewPos(vUv);
  vec2 px = 1.0 / uRes;
  vec3 r = viewPos(vUv + vec2(px.x, 0.0)) - C, l = C - viewPos(vUv - vec2(px.x, 0.0));
  vec3 t = viewPos(vUv + vec2(0.0, px.y)) - C, b = C - viewPos(vUv - vec2(0.0, px.y));
  vec3 n = normalize(cross(abs(r.z) < abs(l.z) ? r : l, abs(t.z) < abs(b.z) ? t : b));

  const int N = 16;
  float R = uRadius;
  float R2 = R * R;
  float ssR = R * uProjScale / -C.z;
  float rnd = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715)))) * 6.2831853;
  mat2 spin = mat2(cos(rnd), sin(rnd), -sin(rnd), cos(rnd));
  float sum = 0.0;
  for (int i = 0; i < N; i++) {
    float a = (float(i) + 0.5) / float(N);
    vec2 off = spin * DIRS[i] * ssR * a;
    vec3 v = viewPos(vUv + off * px) - C;
    float vv = dot(v, v);
    float vn = dot(v, n);
    float f = max(R2 - vv, 0.0);
    sum += f * f * f * max((vn - uBias) / (0.01 + vv), 0.0);
  }
  float ao = max(0.0, 1.0 - sum * uIntensity * 5.0 / (float(N) * R2 * R2 * R2));
  outAO = vec4(ao, -C.z, 0.0, 1.0);
}
`

// Screen-space reflections on the marked floors (flat, facing up): march the mirrored view ray through the
// half-resolution depth, fetch the resolved scene where it lands. Output: Fresnel-weighted color, alpha = weight.
export const SSR_FS = `precision highp float;
in vec2 vUv;
uniform sampler2D uDepth;
uniform sampler2D uMask;
uniform sampler2D uScene;
uniform vec4 uProj;
uniform vec3 uViewUp;
uniform float uReach;
out vec4 outColor;

vec3 viewPos(vec2 uv) {
  float zn = texture(uDepth, uv).r * 2.0 - 1.0;
  float z = -uProj.w / (zn + uProj.z);
  return vec3((uv * 2.0 - 1.0) * -z / uProj.xy, z);
}

vec2 toUv(vec3 v) {
  return (uProj.xy * v.xy / -v.z) * 0.5 + 0.5;
}

void main() {
  outColor = vec4(0.0);
  if (texture(uMask, vUv).r < 0.5 || texture(uDepth, vUv).r >= 0.99999) return;
  vec3 P = viewPos(vUv);
  vec3 V = normalize(P);
  vec3 R = reflect(V, uViewUp);
  float NdotV = max(dot(-V, uViewUp), 0.0);
  // Sealed floor: the clear sealer reflects like a dielectric coat (Schlick, F0 0.04).
  float F = 0.04 + 0.96 * pow(1.0 - NdotV, 5.0);
  const int STEPS = 28;
  float jitter = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))));
  float t = 0.0;
  float dt = uReach / float(STEPS);
  vec2 hitUv = vec2(-1.0);
  float hitT = 0.0;
  for (int i = 0; i < STEPS; i++) {
    float tt = (float(i) + jitter) * dt;
    vec3 Q = P + R * tt;
    if (Q.z > -0.05) break;
    vec2 uv = toUv(Q);
    if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) break;
    float sz = viewPos(uv).z;
    float dz = sz - Q.z;
    if (dz > 0.0 && dz < 0.18 + tt * 0.08) {
      // Refine between the last two samples.
      float lo = max(tt - dt, 0.0), hi = tt;
      for (int k = 0; k < 4; k++) {
        float mid = 0.5 * (lo + hi);
        vec3 M = P + R * mid;
        if (viewPos(toUv(M)).z - M.z > 0.0) hi = mid; else lo = mid;
      }
      hitT = hi;
      hitUv = toUv(P + R * hi);
      break;
    }
  }
  if (hitUv.x < 0.0) return;
  // A hit on another floor pixel is the floor itself seen through the ray's thickness, not an object.
  if (texture(uMask, hitUv).r > 0.5) return;
  vec2 edge = smoothstep(vec2(0.0), vec2(0.08), hitUv) * smoothstep(vec2(0.0), vec2(0.08), 1.0 - hitUv);
  // Rough reflections fade with distance from the contact point.
  float w = edge.x * edge.y * (1.0 - smoothstep(0.2, 1.0, hitT / uReach)) * F;
  outColor = vec4(texture(uScene, hitUv).rgb * w, w);
}
`

export const AO_BLUR_FS = `precision highp float;
in vec2 vUv;
uniform sampler2D uSrc;
uniform vec2 uDir;
out vec4 outAO;
void main() {
  vec2 c = texture(uSrc, vUv).rg;
  if (c.g > 500.0) { outAO = vec4(1.0, c.g, 0.0, 1.0); return; }
  float sum = c.r * 0.2;
  float wsum = 0.2;
  for (int i = -4; i <= 4; i++) {
    if (i == 0) continue;
    vec2 s = texture(uSrc, vUv + uDir * float(i) * 1.5).rg;
    if (s.g > 500.0) continue;
    float w = exp(-float(i * i) * 0.08) * max(0.0, 1.0 - abs(s.g - c.g) / (c.g * 0.04 + 0.02));
    sum += s.r * w;
    wsum += w;
  }
  outAO = vec4(sum / wsum, c.g, 0.0, 1.0);
}
`

export const BRIGHT_FS = `precision highp float;
in vec2 vUv;
uniform sampler2D uSrc;
uniform vec2 uTexel;
uniform float uThreshold;
out vec4 outColor;
void main() {
  vec3 c = texture(uSrc, vUv + uTexel * vec2(-1.0, -1.0)).rgb + texture(uSrc, vUv + uTexel * vec2(1.0, -1.0)).rgb
         + texture(uSrc, vUv + uTexel * vec2(-1.0, 1.0)).rgb + texture(uSrc, vUv + uTexel * vec2(1.0, 1.0)).rgb;
  c *= 0.25;
  float br = max(c.r, max(c.g, c.b));
  float soft = clamp(br - uThreshold + 0.5, 0.0, 1.0);
  soft = soft * soft * 0.5;
  float contrib = max(soft, br - uThreshold) / max(br, 1e-4);
  outColor = vec4(min(c * contrib, vec3(4.5)), 1.0);
}
`

export const BLUR_FS = `precision highp float;
in vec2 vUv;
uniform sampler2D uSrc;
uniform vec2 uDir;
out vec4 outColor;
void main() {
  vec4 c = texture(uSrc, vUv) * 0.2270270;
  c += (texture(uSrc, vUv + uDir * 1.3846154) + texture(uSrc, vUv - uDir * 1.3846154)) * 0.3162162;
  c += (texture(uSrc, vUv + uDir * 3.2307692) + texture(uSrc, vUv - uDir * 3.2307692)) * 0.0702703;
  outColor = c;
}
`

// Depth of field of a real lens focused on the camera target, circle of confusion ∝ |1 − focus / depth|, gathered
// at low resolution over a golden-angle disk. Nearer samples spread over sharper ones only as far as their own circle
// reaches, so a focused figure never smears onto the blurred floor behind it.
export const DOF_FS = `precision highp float;
in vec2 vUv;
uniform sampler2D uScene;
uniform sampler2D uAO;
uniform float uFocus;
uniform float uAperture;
uniform float uMaxCoC;
uniform vec2 uPx;
out vec4 outColor;

float coc(float z) {
  return min(uAperture * abs(1.0 - uFocus / z), 1.0) * uMaxCoC;
}

void main() {
  float zc = texture(uAO, vUv).g;
  float rc = coc(zc);
  vec3 sum = max(texture(uScene, vUv).rgb, vec3(0.0));
  float wsum = 1.0;
  if (rc >= 0.6) {
    for (int i = 0; i < 16; i++) {
      float fi = float(i) + 0.5;
      float d = sqrt(fi / 16.0) * rc;
      float a = fi * 2.39996323;
      vec2 uv = vUv + vec2(cos(a), sin(a)) * d * uPx;
      float zs = texture(uAO, uv).g;
      float rs = coc(zs);
      float reach = zs < zc ? rs : min(rs, rc);
      float w = clamp(reach - d + 1.0, 0.0, 1.0);
      sum += max(texture(uScene, uv).rgb, vec3(0.0)) * w;
      wsum += w;
    }
  }
  outColor = vec4(sum / wsum, 1.0);
}
`

export const COMPOSITE_FS = `precision highp float;
in vec2 vUv;
uniform sampler2D uScene;
uniform sampler2D uAO;
uniform sampler2D uBloomA;
uniform sampler2D uBloomB;
uniform sampler2D uSSR;
uniform float uAOStrength;
uniform float uBloom;
uniform float uTime;
uniform float uNight;
uniform float uExposure;
// The backdrop in display values: the contrast curve pivots on it so the floor's horizon still meets the page.
uniform vec3 uBgDisplay;
uniform sampler2D uDof;
uniform float uFocus;
uniform float uAperture;
uniform float uMaxCoC;
out vec4 fragColor;

vec3 acesFilm(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

void main() {
  vec2 aoz = texture(uAO, vUv).rg;
  vec3 c = max(texture(uScene, vUv).rgb, vec3(0.0));
  // The low-resolution defocused scene takes over where the circle of confusion outgrows a pixel.
  float rc = min(uAperture * abs(1.0 - uFocus / aoz.g), 1.0) * uMaxCoC;
  c = mix(c, texture(uDof, vUv).rgb, smoothstep(0.6, 2.0, rc));
  float ao = clamp(aoz.r, 0.0, 1.0);
  c *= mix(1.0, ao, uAOStrength);
  // Reflections replace the share of the environment reflection they occlude.
  vec4 ssr = texture(uSSR, vUv);
  c = c * (1.0 - ssr.a * 0.5) + ssr.rgb;
  c += (texture(uBloomA, vUv).rgb * 0.6 + texture(uBloomB, vUv).rgb * 0.4) * uBloom;
  vec3 m = acesFilm(c * uExposure);
  // Crisp photographic grade: vivid natural daylight (0.97) with neutral toe
  float lum = dot(m, vec3(0.2126, 0.7152, 0.0722));
  m = mix(vec3(lum), m, mix(0.97, 0.96, uNight));
  m = pow(m, vec3(1.0 / 2.2));
  // Photographic contrast: deeper shadows and occlusion like a real exposure; the backdrop maps onto itself.
  m = uBgDisplay * pow(m / max(uBgDisplay, vec3(1e-3)), vec3(mix(1.12, 1.05, uNight)));
  vec2 q = vUv - 0.5;
  m *= 1.0 - dot(q, q) * mix(0.22, 0.38, uNight);
  float g = fract(sin(dot(gl_FragCoord.xy + fract(uTime) * 61.0, vec2(12.9898, 78.233))) * 43758.5453);
  m += (g - 0.5) * (1.6 / 255.0);
  fragColor = vec4(m, 1.0);
}
`
