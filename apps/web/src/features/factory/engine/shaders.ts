// GLSL 3 sources from the factory-workbench design demo (docs/design/factory-workbench), hosted by three.js
// RawShaderMaterials (which prepend `#version 300 es`). Per-draw values arrive as instance attributes.
// FIGURE: a batched figure (glbLoader batchFigure). Each vertex carries its slot and material; each figure's six
// slot matrices sit in one row of uSlots (aParams.z), four texels (columns) per matrix.
const FIGURE_VS = `#ifdef FIGURE
in float aSlot;
in vec3 aVColor;
in vec3 aVEmissive;
in float aVMat;
uniform highp sampler2D uSlots;
mat4 slotMatrix(float row) {
  ivec2 at = ivec2(int(aSlot + 0.5) * 4, int(row + 0.5));
  return mat4(
    texelFetch(uSlots, at, 0),
    texelFetch(uSlots, at + ivec2(1, 0), 0),
    texelFetch(uSlots, at + ivec2(2, 0), 0),
    texelFetch(uSlots, at + ivec2(3, 0), 0)
  );
}
#endif
`

export const SHADOW_VS = `in vec3 position;
in mat4 aModel;
in vec4 aParams;
uniform mat4 uLightVP;
#ifdef EVERY_INSTANCE
// The camera depth pass also marks the floors that take screen-space reflections.
flat out float vReflect;
#endif
${FIGURE_VS}
void main() {
#ifdef FIGURE
  mat4 model = slotMatrix(aParams.z);
#else
  mat4 model = aModel;
#endif
#ifdef EVERY_INSTANCE
#ifdef FIGURE
  vReflect = 0.0;
#else
  int mat = int(aParams.x + 0.5);
  vReflect = mat == 1 || mat == 22 ? 1.0 : 0.0;
#endif
#endif
  // aParams.w: casts a shadow; others are moved outside the clip volume. EVERY_INSTANCE (the camera depth pass
  // for SSAO, uLightVP then being the camera's) keeps them all.
#ifdef EVERY_INSTANCE
  gl_Position = uLightVP * model * vec4(position, 1.0);
#else
  gl_Position = aParams.w > 0.5 ? uLightVP * model * vec4(position, 1.0) : vec4(2.0, 2.0, 2.0, 1.0);
#endif
}
`

// three.js render targets always carry a color attachment, which WebGL requires an output for.
export const SHADOW_FS = `precision highp float;
#ifdef EVERY_INSTANCE
flat in float vReflect;
#endif
out vec4 fragColor;
void main() {
#ifdef EVERY_INSTANCE
  fragColor = vec4(vReflect, 0.0, 0.0, 1.0);
#else
  fragColor = vec4(0.0);
#endif
}
`

export const MAIN_VS = `in vec3 position;
in vec3 normal;
in vec3 aLocal;
in mat4 aModel;
in vec3 aColor;
in vec3 aEmissive;
// x: material id, y: alpha, z: extra, w: casts a shadow
in vec4 aParams;

uniform mat4 uVP;
uniform mat4 uLightVP;

out vec3 vWorldPos;
out vec3 vNormal;
out vec3 vLocalPos;
out vec4 vShadowCoord;
flat out vec3 vBaseColor;
flat out vec3 vEmissive;
flat out int vMatType;
flat out float vAlpha;
flat out float vExtra;
#ifdef USE_MAP
in vec2 uv;
out vec2 vUv;
#endif
${FIGURE_VS}
void main() {
#ifdef USE_MAP
  vUv = uv;
#endif
#ifdef FIGURE
  mat4 model = slotMatrix(aParams.z);
  vBaseColor = aVColor;
  vEmissive = aVEmissive;
  vMatType = int(aVMat + 0.5);
  vExtra = 0.0;
#else
  mat4 model = aModel;
  vBaseColor = aColor;
  vEmissive = aEmissive;
  vMatType = int(aParams.x + 0.5);
  vExtra = aParams.z;
#endif
  vAlpha = aParams.y;
  vec4 wp = model * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vLocalPos = aLocal;
  vNormal = normalize(mat3(model) * normal);
  vShadowCoord = uLightVP * wp;
  gl_Position = uVP * wp;
}
`

export const MAIN_FS = `precision highp float;

in vec3 vWorldPos;
in vec3 vNormal;
in vec3 vLocalPos;
in vec4 vShadowCoord;

uniform vec3 uCamPos;
uniform vec3 uCamTarget;
uniform vec3 uLightDir;
uniform vec3 uBgColor;
uniform float uNight;
uniform float uGolden;
uniform float uDawn;
uniform float uDusk;
uniform float uSunSide;
uniform float uRimBoost;
uniform float uTime;
uniform float uFogRange;
uniform float uExposure;
uniform vec3 uKeyRadiance;
uniform float uShadowSoft;

flat in vec3 vBaseColor;
flat in vec3 vEmissive;
flat in int vMatType;
flat in float vAlpha;
flat in float vExtra;
#define uBaseColor vBaseColor
#define uEmissive vEmissive
#define uMatType vMatType
#define uAlpha vAlpha
#define uExtra vExtra

uniform highp sampler2DShadow uShadowMap;
#ifdef USE_ENV
// Image-based light from a real HDRI (env.ts): prefiltered cube for reflections, SH9 for diffuse.
uniform samplerCube uEnvMap;
uniform vec3 uSH[9];
uniform mat3 uEnvRot;
uniform float uEnvScale;
uniform float uEnvMaxLod;

vec3 shIrradiance(vec3 n) {
  return max(uSH[0] + uSH[1] * n.y + uSH[2] * n.z + uSH[3] * n.x + uSH[4] * (n.x * n.y) + uSH[5] * (n.y * n.z)
    + uSH[6] * (3.0 * n.z * n.z - 1.0) + uSH[7] * (n.x * n.z) + uSH[8] * (n.x * n.x - n.y * n.y), vec3(0.0));
}

vec3 envRadiance(vec3 dir, float roughness) {
  float r = clamp(roughness, 0.0, 1.0);
  return textureLod(uEnvMap, uEnvRot * dir, uEnvMaxLod * r * (2.0 - r) * 0.8).rgb * uEnvScale;
}

// Split-sum DFG term (Karis, "Physically Based Shading on Mobile").
vec2 envBRDF(float NdotV, float roughness) {
  vec4 c0 = vec4(-1.0, -0.0275, -0.572, 0.022);
  vec4 c1 = vec4(1.0, 0.0425, 1.04, -0.04);
  vec4 r = roughness * c0 + c1;
  float a004 = min(r.x * r.x, exp2(-9.28 * NdotV)) * r.x + r.y;
  return vec2(-1.04, 1.04) * a004 + r.zw;
}
#endif
#ifdef USE_SURF
// Scanned surfaces (surfaces.ts): albedo ratio (mean 0.5) and detail (normal x/y, roughness) per layer.
uniform highp sampler2DArray uSurfAlbedo;
uniform highp sampler2DArray uSurfDetail;
#define SURF_CONCRETE 0.0
#define SURF_OAK 1.0
#define SURF_WOOL 2.0
#define SURF_PLASTER 3.0

// Triplanar: albedo ratio (1 = the material's own color), roughness, and the normal bent by the map.
vec3 surface(float layer, vec3 p, inout vec3 n, float bump, out float rough) {
  vec3 w = pow(abs(n), vec3(8.0));
  w /= w.x + w.y + w.z;
  vec3 tint = vec3(0.0), nb = vec3(0.0);
  rough = 0.0;
  if (w.y > 0.02) {
    vec3 d = texture(uSurfDetail, vec3(p.xz, layer)).rgb;
    vec2 t = (d.xy * 2.0 - 1.0) * bump;
    tint += texture(uSurfAlbedo, vec3(p.xz, layer)).rgb * w.y;
    rough += d.z * w.y;
    nb += vec3(t.x, 0.0, -t.y) * w.y;
  }
  if (w.x > 0.02) {
    vec2 uv = vec2(p.z, -p.y);
    vec3 d = texture(uSurfDetail, vec3(uv, layer)).rgb;
    vec2 t = (d.xy * 2.0 - 1.0) * bump;
    tint += texture(uSurfAlbedo, vec3(uv, layer)).rgb * w.x;
    rough += d.z * w.x;
    nb += vec3(0.0, t.y, t.x) * w.x;
  }
  if (w.z > 0.02) {
    vec2 uv = vec2(p.x, -p.y);
    vec3 d = texture(uSurfDetail, vec3(uv, layer)).rgb;
    vec2 t = (d.xy * 2.0 - 1.0) * bump;
    tint += texture(uSurfAlbedo, vec3(uv, layer)).rgb * w.z;
    rough += d.z * w.z;
    nb += vec3(t.x, t.y, 0.0) * w.z;
  }
  n = normalize(n + nb);
  return tint * 2.0;
}
#endif
#ifdef USE_MAP
// A prop's base-color texture (sRGB values, linearized below like every base color).
uniform sampler2D uMap;
in vec2 vUv;
#endif

out vec4 fragColor;

float hash21(vec2 p) {
  p = fract(p * vec2(234.34, 435.345));
  p += dot(p, p + 34.23);
  return fract(p.x * p.y);
}

const vec2 POISSON[16] = vec2[](
  vec2(-0.94201624, -0.39906216), vec2(0.94558609, -0.76890725),
  vec2(-0.09418410, -0.92938870), vec2(0.34495938, 0.29387760),
  vec2(-0.91588581, 0.45771432), vec2(-0.81544232, -0.87912464),
  vec2(-0.38277543, 0.27676845), vec2(0.97484398, 0.75648379),
  vec2(0.44323325, -0.97511554), vec2(0.53742981, -0.47373420),
  vec2(-0.26496911, -0.41893023), vec2(0.79197514, 0.19090188),
  vec2(-0.24188840, 0.99706507), vec2(-0.81409955, 0.91437590),
  vec2(0.19984126, 0.78641367), vec2(0.14383161, -0.14100790)
);

float calcShadow(vec4 sc, vec3 N, vec3 L) {
  vec3 proj = sc.xyz / sc.w;
  proj = proj * 0.5 + 0.5;
  if (proj.z > 0.998 || proj.x < 0.002 || proj.x > 0.998 || proj.y < 0.002 || proj.y > 0.998) return 1.0;
  float bias = max(0.0018 * (1.0 - dot(N, L)), 0.0006);
  vec2 texel = 1.0 / vec2(textureSize(uShadowMap, 0));
  float sum = 0.0;
  for (int i = 0; i < 16; i++) {
    sum += texture(uShadowMap, vec3(proj.xy + POISSON[i] * texel * uShadowSoft, proj.z - bias));
  }
  return sum / 16.0;
}

float vnoise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  float a = hash21(i), b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0)), d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

float fbm(vec2 p) {
  float v = 0.0, amp = 0.5;
  for (int i = 0; i < 4; i++) {
    v += vnoise(p) * amp;
    p = p * 2.03 + 17.1;
    amp *= 0.5;
  }
  return v;
}

// Inverse of acesFilm: lets fog/background land exactly on the CSS-matched backdrop after post tonemapping.
vec3 invAces(vec3 y) {
  y = clamp(y, 0.0, 0.985);
  vec3 A = 2.51 - 2.43 * y;
  vec3 B = 0.03 - 0.59 * y;
  vec3 C = -0.14 * y;
  return (-B + sqrt(B * B - 4.0 * A * C)) / (2.0 * A);
}

vec3 acesFilm(vec3 x) {
  float a = 2.51;
  float b = 0.03;
  float c = 2.43;
  float d = 0.59;
  float e = 0.14;
  return clamp((x * (a * x + b)) / (x * (c * x + d) + e), 0.0, 1.0);
}

void main() {
  if (uMatType == 11) {
    // Soft radial Gaussian contact shadow / ambient occlusion disc
    float r2 = dot(vLocalPos.xz, vLocalPos.xz) * 4.0;
    float falloff = exp(-r2 * 3.8) * smoothstep(1.0, 0.45, r2);
    vec3 shCol = mix(vec3(0.004, 0.005, 0.008), vec3(0.0005, 0.0007, 0.001), uNight);
    fragColor = vec4(shCol, falloff * uAlpha * 0.85);
    return;
  }
  if (uMatType == 12) {
    // Soft radial emissive light-spill pool — soft-clamped below bloom threshold so floor textures remain crisp
    float r2 = dot(vLocalPos.xz, vLocalPos.xz) * 4.0;
    float falloff = exp(-r2 * 2.8) * smoothstep(1.0, 0.08, r2);
    vec3 poolCol = uEmissive / (vec3(1.0) + uEmissive * 0.85) * 0.88;
    fragColor = vec4(poolCol, falloff * uAlpha * mix(0.55, 1.0, uNight));
    return;
  }

  vec3 N = normalize(vNormal);
#ifdef USE_MAP
  // Props are double-sided (leaves): light the back of a face from its own side.
  if (!gl_FrontFacing) N = -N;
#endif
  vec3 V = normalize(uCamPos - vWorldPos);
  vec3 L = normalize(uLightDir);
  vec3 H = normalize(V + L);

#ifdef USE_MAP
  vec3 albedo = pow(uBaseColor * texture(uMap, vUv).rgb, vec3(2.2));
#else
  vec3 albedo = pow(uBaseColor, vec3(2.2));
#endif
  float metallic = 0.05;
  float roughness = 0.45;
  float clearcoat = 0.0;
  float wrapDiffuse = 0.0;
  // Cloth: fibres standing off the surface scatter light back at grazing angles (Charlie sheen).
  float clothSheen = 0.0;
  // Vinyl / PVC: light scattering inside the plastic tints the terminator with the body color.
  float subsurface = 0.0;
  vec3 emissive = uEmissive;

  if (uMatType == 1) {
    // Seamless Infinite Cleanroom Anti-Static Terrazzo + Multi-Scale Architectural Grid
    vec2 uv = vWorldPos.xz;
    float distCam = length(vWorldPos.xz - uCamTarget.xz);
    float fleckFade = 1.0 - smoothstep(12.0, 36.0, distCam);

    // Polished micro-topping concrete: large trowel clouds + fine aggregate, darker at night
    float cloud = fbm(uv * 0.21) * 0.62 + fbm(uv * 1.7 + 3.1) * 0.28 + fbm(uv * 9.0) * 0.10;
#ifdef USE_SURF
    // Scanned concrete at two scales and angles so the 2.4 m tile never repeats visibly.
    float r1, r2;
    vec3 n2 = N;
    vec3 t1 = surface(SURF_CONCRETE, vec3(uv.x, 0.0, uv.y) * 0.3, N, 0.35, r1);
    vec2 uv2 = mat2(0.8, -0.6, 0.6, 0.8) * uv * 0.11 + 0.37;
    vec3 t2 = surface(SURF_CONCRETE, vec3(uv2.x, 0.0, uv2.y), n2, 0.0, r2);
    vec3 tint = t1 * mix(vec3(1.0), t2, 0.6);
    // Ground and sealed: the scan's aggregate shows only faintly through the trowelled cream.
    albedo = clamp(albedo * mix(vec3(1.0), tint, 0.38) * mix(0.9, 1.04, cloud), 0.008, 0.9);
    float texRough = mix(r1, r2, 0.35);
#else
    float c1 = hash21(floor(uv * 64.0));
    float fleck = (step(0.93, c1) * 0.05 - step(0.965, hash21(floor(uv * 41.0 + 7.3))) * 0.06) * fleckFade;
    albedo = clamp(albedo * (mix(0.84, 1.07, cloud) + fleck * mix(1.0, 0.3, uNight)), 0.008, 0.9);
#endif

    // Saw-cut joints every 2m (hairline) and 10m expansion joints (wider, darker)
    vec2 g2 = abs(fract(uv / 2.0 - 0.5) - 0.5) / max(fwidth(uv / 2.0), vec2(0.0005));
    float line2 = 1.0 - clamp(min(g2.x, g2.y) * 1.6, 0.0, 1.0);
    vec2 g10 = abs(fract(uv / 10.0 - 0.5) - 0.5) / max(fwidth(uv / 10.0), vec2(0.0005));
    float line10 = 1.0 - clamp(min(g10.x, g10.y) * 0.8, 0.0, 1.0);
    float gridFade = 1.0 - smoothstep(uFogRange * 0.30, uFogRange * 0.80, distCam);
    float joint = max(line2 * 0.38, line10 * 0.62) * gridFade;
    albedo *= 1.0 - joint * 0.55;
    metallic = 0.0;
#ifdef USE_SURF
    // Sealed, power-troweled concrete: the scan's roughness compressed toward a satin sheen.
    roughness = clamp(mix(0.22, 0.62, texRough) + joint * 0.4, 0.18, 0.9);
#else
    roughness = clamp(mix(0.30, 0.46, cloud) + joint * 0.4, 0.22, 0.9);
#endif

    // Diagonal morning/dusk sunbeams flipping east/west with uSunSide (strictly 0 at noon & night)
    float goldMask = uGolden * smoothstep(0.35, 0.0, uNight);
    if (goldMask > 0.005) {
      float sx = uv.x * uSunSide;
      float beam1 = 0.5 + 0.5 * sin(sx * 0.24 - uv.y * 0.17 + 0.6);
      float beam2 = 0.5 + 0.5 * sin(sx * 0.11 - uv.y * 0.08 - 0.9);
      float softSun = smoothstep(0.28, 0.88, beam1 * 0.65 + beam2 * 0.35);
      float sunFade = 1.0 - smoothstep(14.0, 44.0, distCam);
      float duskRatio = uDusk / max(uDawn + uDusk, 0.001);
      vec3 beamCol = mix(vec3(0.105, 0.082, 0.040), vec3(0.125, 0.060, 0.022), duskRatio);
      emissive += beamCol * softSun * sunFade * goldMask;
    }
  } else if (uMatType == 2) {
    // Satin Collectible Figurine Shell (Clawd) with subtle studio rim polish
    metallic = 0.05;
    roughness = 0.42 + (vnoise(vLocalPos.xy * 90.0 + vLocalPos.z * 60.0) - 0.5) * 0.06;
    wrapDiffuse = 0.12;
  } else if (uMatType == 3) {
    // Brushed Anodized Aluminum
    metallic = 0.9;
    roughness = 0.28 + (vnoise(vec2(vLocalPos.x * 400.0, vLocalPos.y * 6.0)) - 0.5) * 0.08;
  } else if (uMatType == 4) {
    // Dark Gunmetal Titanium
    metallic = 0.85;
    roughness = 0.36 + (vnoise(vLocalPos.xz * 30.0) - 0.5) * 0.08;
  } else if (uMatType == 5) {
    // Smoked Obsidian Eye Screen with Expressive States
    metallic = 0.12;
    roughness = 0.06;
    if (vLocalPos.z > 0.0) {
      if (uExtra > 8.5) {
        // 9: Reading / workspace_confirm — horizontal cyan scan bar
        float sweep = sin(uTime * 3.8) * 0.32;
        float bar = smoothstep(0.18, 0.02, abs(vLocalPos.y - sweep));
        emissive += vec3(0.15, 1.75, 2.55) * (0.25 + 0.85 * bar);
      } else if (uExtra > 7.5) {
        // 8: Auth expired — dim pulsing red lock bar
        float p = 0.45 + 0.55 * sin(uTime * 5.2);
        if (abs(vLocalPos.y) < 0.14) emissive += vec3(2.8, 0.22, 0.18) * p;
      } else if (uExtra > 6.5) {
        // 7: Celebrate done — emerald happy chevron ^
        float v = abs(vLocalPos.y - (0.14 - abs(vLocalPos.x) * 0.9));
        if (v < 0.09) emissive += vec3(0.20, 2.85, 1.05);
      } else if (uExtra > 5.5) {
        // 6: Recharge nap — calm sleepy horizontal slit
        if (abs(vLocalPos.y + 0.06) < 0.055) emissive += vec3(0.25, 1.45, 0.95) * 0.7;
      } else if (uExtra > 4.5) {
        // 5: Question ask — warm amber-gold curious pip
        float p = 0.7 + 0.3 * sin(uTime * 4.5);
        if (abs(vLocalPos.y - 0.05) < 0.15 && abs(vLocalPos.x) < 0.22) emissive += vec3(2.5, 1.75, 0.25) * p;
      } else if (uExtra > 3.5) {
        // 4: Thinking — pulsing indigo-violet neural dot
        float p = 0.5 + 0.5 * sin(uTime * 3.6 + vLocalPos.y * 6.0);
        emissive += vec3(0.55, 0.48, 2.65) * (0.35 + 0.65 * p);
      } else if (uExtra > 2.5) {
        // 3: Error spark — red X eyes
        float cross1 = abs(vLocalPos.x * 1.9 - vLocalPos.y);
        float cross2 = abs(vLocalPos.x * 1.9 + vLocalPos.y);
        if (min(cross1, cross2) < 0.065) emissive += vec3(3.4, 0.25, 0.20);
      } else if (uExtra > 1.5) {
        // 2: Approval raise — amber alert pip
        float p = 0.65 + 0.35 * sin(uTime * 6.0);
        if (abs(vLocalPos.y) < 0.12 && abs(vLocalPos.x) < 0.14) emissive += vec3(3.0, 1.45, 0.15) * p;
      } else if (uExtra > 0.5) {
        // 1: Typing / running — cyan terminal scanlines
        float scan = step(0.3, sin(vLocalPos.y * 45.0 - uTime * 8.0));
        emissive += vec3(0.15, 1.35, 2.2) * (0.35 + 0.45 * scan);
      }
    }
  } else if (uMatType == 6) {
    roughness = 0.20;
    metallic = 0.0;
  } else if (uMatType == 7) {
    metallic = 0.08;
    roughness = 0.14;
  } else if (uMatType == 8) {
    // Warm Light Oak Lounge Furniture
    metallic = 0.02;
#ifdef USE_SURF
    float r;
    albedo = clamp(albedo * surface(SURF_OAK, vWorldPos * 1.4, N, 0.35, r), 0.02, 0.95);
    // Oiled oak: satin, with the pores rougher than the flats.
    roughness = mix(0.32, 0.62, r);
#else
    roughness = 0.50;
    float grain = sin(vLocalPos.x * 40.0 + sin(vLocalPos.z * 12.0) * 2.0) * 0.025;
    albedo = clamp(albedo + vec3(grain, grain * 0.7, 0.0), 0.02, 0.95);
#endif
  } else if (uMatType == 9) {
    // Minimalist Matte Botanical Foliage
    metallic = 0.0;
    roughness = 0.68;
  } else if (uMatType == 10) {
    // Matte Cleanroom Ceramic (Mugs, Planters, Recharge Pods)
    metallic = 0.02;
    roughness = 0.28;
  } else if (uMatType == 13) {
    // Vertical Warm Oak Acoustic Slat Paneling with Deep Felt Groove Shading
    float uAxis = abs(N.z) > 0.5 ? vWorldPos.x : vWorldPos.z;
    float slatCoord = uAxis * 11.5;
    float slatIdx = floor(slatCoord);
    float slatF = fract(slatCoord);
    float fw = max(fwidth(slatCoord), 0.02);
    // 68% oak slat, 32% recessed dark charcoal acoustic felt groove
    float slatMask = smoothstep(0.16 - fw, 0.16 + fw, slatF) * (1.0 - smoothstep(0.84 - fw, 0.84 + fw, slatF));
    float edgeBevel = smoothstep(0.16, 0.24, slatF) * (1.0 - smoothstep(0.76, 0.84, slatF));
    float slatTone = 0.90 + hash21(vec2(slatIdx, 3.7)) * 0.20;
#ifdef USE_SURF
    float slatR;
    // Each slat takes its own stretch of the scan, grain running up the slat.
    vec3 sp = (vWorldPos + vec3(slatIdx * 0.37, slatIdx * 0.71, slatIdx * 0.53)) * 1.6;
    vec3 sn = N;
    vec3 oakTex = surface(SURF_OAK, sp, sn, 0.0, slatR);
    vec3 oakFace = clamp(albedo * slatTone * mix(0.76, 1.04, edgeBevel) * oakTex, 0.02, 0.95);
#else
    float grain = sin(vWorldPos.y * 22.0 + sin(uAxis * 42.0 + slatIdx) * 1.5) * 0.032;
    vec3 oakFace = clamp(albedo * slatTone * mix(0.76, 1.04, edgeBevel) + vec3(grain, grain * 0.68, 0.0), 0.02, 0.95);
#endif
    vec3 feltGroove = vec3(0.022, 0.024, 0.028);
    albedo = mix(feltGroove, oakFace, slatMask);
    metallic = 0.02;
    roughness = mix(0.92, 0.46, slatMask);
  } else if (uMatType == 14) {
    // Woven Wool Area Rug & Boucle Upholstery Fabric
    vec2 uv = vWorldPos.xz;
    float fw = max(fwidth(uv.x), fwidth(uv.y));
    float weaveFade = 1.0 - smoothstep(0.004, 0.02, fw);
    float border = smoothstep(0.41, 0.44, max(abs(vLocalPos.x), abs(vLocalPos.z)));
#ifdef USE_SURF
    float woolR;
    vec3 wool = surface(SURF_WOOL, vWorldPos * 1.8, N, 0.8 * weaveFade + 0.2, woolR);
    albedo = clamp(albedo * mix(vec3(1.0), wool, 0.8) * mix(1.0, 0.88, border), 0.015, 0.95);
    roughness = mix(0.82, 1.0, woolR);
#else
    float weave = sin(uv.x * 86.0) * sin(uv.y * 86.0) * 0.042 * weaveFade;
    float crossThread = sin((uv.x + uv.y) * 52.0) * 0.020 * weaveFade;
    float tuft = (vnoise(uv * 22.0) - 0.5) * 0.06;
    albedo = clamp(albedo * (1.0 + weave + crossThread + tuft) * mix(1.0, 0.88, border), 0.015, 0.95);
    roughness = 0.90;
#endif
    metallic = 0.0;
    // Soft wool/velvet grazing sheen
    clothSheen = 1.0;
    // Subtle diagonal morning/dusk sunlight sheen across woven rugs flipping with uSunSide (strictly 0 in Night Mode)
    float rugGold = uGolden * smoothstep(0.35, 0.0, uNight);
    if (rugGold > 0.005) {
      float beam = smoothstep(0.25, 0.85, 0.5 + 0.5 * sin(uv.x * uSunSide * 0.28 - uv.y * 0.20 + 0.4));
      float duskRatio = uDusk / max(uDawn + uDusk, 0.001);
      vec3 rugTint = mix(vec3(0.085, 0.064, 0.030), vec3(0.10, 0.048, 0.018), duskRatio);
      emissive += rugTint * beam * rugGold;
    }
  } else if (uMatType == 15) {
    // Realistic Dark IDE Monitor Screen with Scrolling Syntax-Colored Code Lines
    vec3 statusTint = uEmissive;
    emissive = vec3(0.0);
    albedo = vec3(0.012, 0.016, 0.024);
    metallic = 0.08;
    roughness = 0.08;
    if (vLocalPos.z > -0.15) {
      vec2 sp = vLocalPos.xy; // [-0.5, 0.5]
      // Base IDE dark chrome panel glow
      vec3 screenGlow = vec3(0.028, 0.036, 0.054);
      // Top macOS title / tab bar
      if (sp.y > 0.37) {
        screenGlow = vec3(0.055, 0.068, 0.095);
        // 3 window dots on top-left
        float d1 = length((sp - vec2(-0.43, 0.435)) * vec2(1.0, 1.8));
        float d2 = length((sp - vec2(-0.38, 0.435)) * vec2(1.0, 1.8));
        float d3 = length((sp - vec2(-0.33, 0.435)) * vec2(1.0, 1.8));
        if (d1 < 0.024) screenGlow = vec3(1.5, 0.35, 0.30);
        else if (d2 < 0.024) screenGlow = vec3(1.5, 1.05, 0.22);
        else if (d3 < 0.024) screenGlow = vec3(0.28, 1.35, 0.55);
        // Active editor tab highlight
        if (sp.x > -0.22 && sp.x < 0.08 && sp.y < 0.46) {
          screenGlow = vec3(0.11, 0.14, 0.20);
        }
      } else if (sp.y < -0.39) {
        // Bottom IDE status bar subtly tinted by agent status color
        vec3 barCol = length(statusTint) > 0.05 ? normalize(statusTint) * 0.65 : vec3(0.10, 0.48, 0.85);
        screenGlow = barCol * mix(0.85, 1.15, uNight);
      } else if (sp.x < -0.28) {
        // Left file-tree sidebar
        screenGlow = vec3(0.022, 0.028, 0.042);
        float rowIdx = floor((0.36 - sp.y) * 16.0);
        float rowF = fract((0.36 - sp.y) * 16.0);
        float fLen = 0.07 + hash21(vec2(rowIdx, 5.1 + uExtra)) * 0.09;
        if (rowF > 0.30 && rowF < 0.68 && sp.x > -0.44 && sp.x < -0.44 + fLen) {
          screenGlow = vec3(0.26, 0.34, 0.46);
        }
      } else {
        // Main scrolling code editor pane
        float scroll = uTime * 0.55 + uExtra * 3.7;
        float lineCoord = (0.35 - sp.y) * 18.0 + scroll;
        float lineIdx = floor(lineCoord);
        float lineF = fract(lineCoord);
        if (lineF > 0.26 && lineF < 0.72) {
          float h1 = hash21(vec2(lineIdx, 1.3));
          float h2 = hash21(vec2(lineIdx, 7.9));
          float h3 = hash21(vec2(lineIdx, 13.7));
          float indent = floor(h1 * 3.5) * 0.055;
          float xStart = -0.23 + indent;
          float seg1End = xStart + 0.07 + h2 * 0.09;
          float seg2End = seg1End + 0.025 + 0.08 + h3 * 0.16;
          float seg3End = seg2End + 0.025 + (h1 > 0.35 ? 0.06 + h2 * 0.14 : 0.0);
          if (sp.x > xStart && sp.x < min(0.45, seg1End)) {
            // Keyword: violet or coral
            screenGlow = h3 > 0.45 ? vec3(0.85, 0.48, 1.35) : vec3(1.25, 0.52, 0.42);
          } else if (sp.x > seg1End + 0.02 && sp.x < min(0.45, seg2End)) {
            // Identifier / function: bright cyan-blue
            screenGlow = vec3(0.28, 1.15, 1.55);
          } else if (sp.x > seg2End + 0.02 && sp.x < min(0.45, seg3End)) {
            // String / constant: emerald or warm amber
            screenGlow = h2 > 0.42 ? vec3(0.32, 1.28, 0.72) : vec3(1.45, 0.96, 0.32);
          }
          // Subtle blinking cursor near middle line
          if (abs(sp.y - 0.04) < 0.032 && abs(sp.x - (xStart + 0.22)) < 0.014) {
            float blink = step(0.45, fract(uTime * 1.4));
            screenGlow = mix(screenGlow, vec3(1.4, 1.6, 1.8), blink);
          }
        }
      }
      emissive = screenGlow * mix(1.05, 1.35, uNight);
    }
  } else if (uMatType == 16) {
    // Warm Porous Architectural Travertine Stone
    metallic = 0.02;
#ifdef USE_SURF
    // Honed stone: the scanned concrete, rotated and finer, reads as sawn travertine with its pits.
    float stoneR;
    vec3 sp = vec3(vWorldPos.z * 0.9 + 7.3, vWorldPos.y * 0.9, vWorldPos.x * 0.9 + 2.1);
    vec3 stone = surface(SURF_CONCRETE, sp, N, 0.45, stoneR);
    albedo = clamp(albedo * mix(vec3(1.0), stone, 0.55), 0.03, 0.96);
    roughness = mix(0.5, 0.85, stoneR);
#else
    float vein = sin(vWorldPos.y * 26.0 + sin(vWorldPos.x * 5.5 + vWorldPos.z * 5.5) * 1.35) * 0.042;
    float band = sin(vWorldPos.y * 9.0 + vWorldPos.x * 2.2) * 0.025;
    float pore = step(0.86, hash21(floor(vWorldPos.xy * 34.0 + vWorldPos.z * 17.0))) * 0.075;
    albedo = clamp(albedo * (1.0 + vein + band - pore), 0.03, 0.96);
    roughness = clamp(0.64 + pore * 1.8, 0.55, 0.88);
#endif
  } else if (uMatType == 17) {
    // Rich Deep-Green Botanical Foliage: forest-emerald core -> sunlit olive -> fresh shoot tips
    float upMask = clamp(N.y * 0.5 + 0.5, 0.0, 1.0);
    float dapple = sin(vWorldPos.x * 16.0 + vWorldPos.z * 15.0 + uExtra * 4.0) * cos(vWorldPos.y * 18.0);
    vec3 coreGreen = albedo * vec3(0.48, 0.66, 0.44);
    vec3 midOlive = albedo * vec3(0.95, 1.15, 0.78);
    vec3 shootTip = albedo * vec3(1.28, 1.48, 0.88);
    float hMix = clamp(upMask * 0.78 + dapple * 0.16 + 0.10, 0.0, 1.0);
    albedo = hMix < 0.65
      ? mix(coreGreen, midOlive, hMix / 0.65)
      : mix(midOlive, shootTip, (hMix - 0.65) / 0.35);
    albedo = clamp(albedo, vec3(0.012, 0.028, 0.010), vec3(0.55, 0.72, 0.38));
    // Subtle AC breeze shimmer
    float shimmer = sin(uTime * 2.1 + vWorldPos.x * 2.8 + vWorldPos.z * 2.4 + uExtra) * 0.032;
    albedo = clamp(albedo * (1.0 + shimmer), 0.01, 0.85);
    // Warm sunlit chlorophyll subsurface translucency (no washed-out silver reflection)
    float backLit = pow(clamp(dot(-L, V), 0.0, 1.0), 2.2) * 0.30 + max(dot(N, L), 0.0) * 0.14;
    emissive += vec3(0.10, 0.24, 0.04) * backLit * (1.0 - uNight * 0.72);
    metallic = 0.0;
    roughness = 0.70;
  } else if (uMatType == 18) {
    // IP 2.0 Matte Soft-Gummy Vinyl: zero greasy plastic glare, velvety wrap diffuse, crisp dark-shell rim
    float stipple = hash21(floor(vLocalPos.xy * 180.0 + vLocalPos.z * 115.0)) - 0.5;
    metallic = 0.01;
    // Soft-touch matte gumdrop: micro-grain + subtle molding softness + generous subsurface wrap
    float pvc = vnoise(vLocalPos.xy * 14.0 + vLocalPos.z * 9.0);
    roughness = clamp(0.52 + stipple * 0.05 + (pvc - 0.5) * 0.06, 0.44, 0.62);
    albedo *= 0.97 + pvc * 0.05;
    wrapDiffuse = 0.24;
    subsurface = 1.05;
    // Velvety Charlie sheen replaces harsh glossy clearcoat glare on matte figurines
    clearcoat = 0.025;
    clothSheen = 0.28;
    vec3 peel = vec3(vnoise(vLocalPos.xy * 520.0), vnoise(vLocalPos.yz * 520.0 + 3.1), vnoise(vLocalPos.zx * 520.0 + 7.7)) - 0.5;
    N = normalize(N + peel * 0.022);
    // Subtle grazing edge lift for dark shells so dark-bodied roles stay readable day and night
    float shellLuma = dot(albedo, vec3(0.299, 0.587, 0.114));
    float darkShell = 1.0 - smoothstep(0.03, 0.20, shellLuma);
    float fresRim = pow(1.0 - max(dot(N, V), 0.0), 3.0);
    emissive += mix(vec3(0.10, 0.13, 0.18), vec3(0.16, 0.22, 0.34), uNight) * darkShell * fresRim * 0.42;
  } else if (uMatType == 19) {
    // High-Gloss Clearcoat Porcelain Glaze (Dual-Lobe Specular + Crisp Studio Softbox Reflection)
    metallic = 0.02;
    roughness = 0.14;
    clearcoat = 1.0;
    wrapDiffuse = 0.08;
    roughness = 0.14 + (vnoise(vLocalPos.xy * 40.0) - 0.5) * 0.04;
  } else if (uMatType == 20) {
    // Translucent Colored Frosted / Faceted Crystal Glass with Rich Prism Dispersion & Specular Sparkle
    metallic = 0.10;
    roughness = 0.042;
    clearcoat = 1.0;
    float fres = pow(1.0 - abs(dot(N, V)), 1.9);
    float backScatter = pow(clamp(dot(-L, V), 0.0, 1.0), 1.8);
    float glint = pow(max(dot(N, H), 0.0), 96.0);
    vec3 prismDisp = vec3(1.24, 1.08, 1.48) * fres;
    albedo = clamp(albedo * 1.18, vec3(0.03), vec3(0.96));
    emissive += albedo * (0.14 + 0.22 * backScatter)
      + mix(albedo, vec3(0.88, 0.98, 1.0), 0.52) * prismDisp * 0.35
      + vec3(1.45, 1.52, 1.65) * glint * 0.6;
  } else if (uMatType == 21) {
    // Warm Champagne Brushed Brass with Crisp Anisotropic Micro-Brush Sheen & Studio Specular Pop
    float brush = sin(vLocalPos.x * 160.0 + vLocalPos.y * 24.0 + vLocalPos.z * 80.0) * 0.5 + 0.5;
    float micro = (hash21(floor(vec2(vLocalPos.x * 120.0, vLocalPos.y * 32.0))) - 0.5) * 0.05;
    metallic = 0.95;
    roughness = clamp(0.18 + (brush - 0.5) * 0.06 + micro, 0.12, 0.27);
    clearcoat = 0.35;
    float sheen = pow(1.0 - max(dot(N, V), 0.0), 2.8) * (0.68 + 0.32 * brush);
    float brassGlint = pow(max(dot(N, H), 0.0), 42.0) * (0.7 + 0.3 * brush);
    emissive += albedo * vec3(1.18, 0.96, 0.62) * (sheen * 0.04 + brassGlint * 0.12);
  } else if (uMatType == 22) {
    // Matte architectural epoxy microcement / honed stone floor pad (zero specular blow-out)
    metallic = 0.0;
#ifdef USE_SURF
    float mr;
    vec3 mt = surface(SURF_CONCRETE, vec3(vWorldPos.z, 0.0, vWorldPos.x) * 0.7 + 3.1, N, 0.3, mr);
    albedo = clamp(albedo * mix(vec3(1.0), mt, 0.45), 0.015, 0.92);
    roughness = mix(0.55, 0.8, mr);
#else
    float mc = fbm(vWorldPos.xz * 1.4) * 0.6 + fbm(vWorldPos.xz * 7.5 + 4.2) * 0.4;
    albedo = clamp(albedo * mix(0.95, 1.04, mc), 0.015, 0.92);
    roughness = clamp(0.72 + (mc - 0.5) * 0.06, 0.68, 0.78);
#endif
  } else if (uMatType == 24) {
    // Hand-troweled lime plaster walls.
    metallic = 0.0;
#ifdef USE_SURF
    float pr;
    albedo = clamp(albedo * mix(vec3(1.0), surface(SURF_PLASTER, vWorldPos * 0.45, N, 0.5, pr), 0.7), 0.02, 0.92);
    roughness = mix(0.7, 0.95, pr);
#else
    roughness = 0.85;
#endif
  } else if (uMatType == 23) {
    // Textured prop: its texture carries the detail; uExtra sets the roughness (default matte).
    metallic = 0.0;
    roughness = uExtra > 0.0 ? uExtra : 0.7;
    wrapDiffuse = 0.2;
  }

  float NdotL = max(dot(N, L), 0.0);
  float NdotL_diff = wrapDiffuse > 0.001
    ? max((dot(N, L) + wrapDiffuse) / (1.0 + wrapDiffuse), 0.0)
    : NdotL;
  float NdotV = max(dot(N, V), 0.001);
  float NdotH = max(dot(N, H), 0.0);
  float VdotH = max(dot(V, H), 0.0);

  vec3 F0 = mix(vec3(0.04), albedo, metallic);
  vec3 F = F0 + (1.0 - F0) * pow(1.0 - VdotH, 5.0);

  float a = roughness * roughness;
  float a2 = a * a;
  float denom = NdotH * NdotH * (a2 - 1.0) + 1.0;
  float D = a2 / max(3.14159265 * denom * denom, 0.0001);

  float k = (roughness + 1.0) * (roughness + 1.0) / 8.0;
  float G = (NdotV / (NdotV * (1.0 - k) + k)) * (NdotL / (NdotL * (1.0 - k) + k));

  vec3 specular = (D * G * F) / max(4.0 * NdotV * NdotL, 0.001);
  if (roughness > 0.08) {
    specular = min(specular, vec3(6.0));
  }
  if (clearcoat > 0.01) {
    float ccR = 0.042;
    float ccA = ccR * ccR;
    float ccA2 = ccA * ccA;
    float ccDen = NdotH * NdotH * (ccA2 - 1.0) + 1.0;
    float ccD = ccA2 / max(3.14159265 * ccDen * ccDen, 0.0001);
    float ccF = 0.05 + (1.0 - 0.05) * pow(1.0 - VdotH, 5.0);
    float ccK = (ccR + 1.0) * (ccR + 1.0) / 8.0;
    float ccG = (NdotV / (NdotV * (1.0 - ccK) + ccK)) * (NdotL / (NdotL * (1.0 - ccK) + ccK));
    vec3 ccSpec = vec3((ccD * ccG * ccF) / max(4.0 * NdotV * NdotL, 0.001)) * clearcoat * 1.42;
    specular += min(ccSpec, vec3(10.0));
  }
  if (clearcoat < 0.5 && roughness > 0.08) {
    specular = min(specular, vec3(6.0));
  }
  vec3 kD = (vec3(1.0) - F) * (1.0 - metallic);

  float shadow = calcShadow(vShadowCoord, N, L);
  float shadowFactor = shadow;

  vec3 keyRadiance = mix(uKeyRadiance, vec3(0.46, 0.56, 0.78), uNight);
  vec3 Lo = (kD * albedo * NdotL_diff / 3.14159265 + specular * NdotL) * keyRadiance * shadowFactor;
  if (subsurface > 0.0) {
    float scatter = clamp((dot(N, L) + 0.5) / 1.5, 0.0, 1.0);
    Lo += albedo * albedo * max(scatter * scatter - NdotL, 0.0) * subsurface * 0.9 / 3.14159265 * keyRadiance * mix(shadowFactor, 1.0, 0.35);
  }
  if (clothSheen > 0.0) {
    // Charlie distribution (Estevez & Kulla 2017), sheen roughness 0.5, Neubelt visibility.
    float sin2h = max(1.0 - NdotH * NdotH, 0.0078125);
    float Dc = (2.0 + 2.0) * pow(sin2h, 1.0) / (2.0 * 3.14159265);
    float Vc = 1.0 / (4.0 * (NdotL + NdotV - NdotL * NdotV) + 0.001);
    Lo += sqrt(albedo) * 0.45 * clothSheen * Dc * Vc * NdotL * keyRadiance * shadowFactor;
  }

  vec3 L2 = normalize(vec3(-0.65, 0.55, -0.52));
  vec3 H2 = normalize(V + L2);
  float NdotL2 = max(dot(N, L2), 0.0);
  float NdotH2 = max(dot(N, H2), 0.0);
  float denom2 = NdotH2 * NdotH2 * (a2 - 1.0) + 1.0;
  float D2 = a2 / max(3.14159265 * denom2 * denom2, 0.0001);
  float noonW = max(0.0, 1.0 - (uDawn + uDusk));
  vec3 dayRim = vec3(0.86, 0.93, 1.06) * noonW
              + vec3(1.02, 0.94, 0.80) * uDawn
              + vec3(0.76, 0.72, 1.12) * uDusk;
  vec3 rimRad = mix(dayRim, vec3(0.30, 0.42, 0.66), uNight) * uRimBoost;
  Lo += (kD * albedo * 0.10 + F * min(D2, 40.0) * 0.10) * rimRad * NdotL2;

#ifdef USE_ENV
  vec3 envTint = (vec3(1.0) * noonW + vec3(1.10, 0.98, 0.84) * uDawn + vec3(0.78, 0.74, 1.02) * uDusk);
  envTint = mix(envTint, vec3(0.085, 0.105, 0.16), uNight);
  // The HDRI's lower hemisphere is the studio it was shot in; swap it for this campus's pale floor, lit from above
  // (radiance = albedo · E/π), so undersides pick up the floor's bounce instead.
  vec3 floorRadiance = vec3(0.6, 0.59, 0.57) * shIrradiance(vec3(0.0, 1.0, 0.0));
  vec3 hdriGround = shIrradiance(vec3(0.0, -1.0, 0.0));
  vec3 irradiance = max(shIrradiance(N) + (floorRadiance - hdriGround) * (0.5 - 0.5 * N.y), vec3(0.0)) * envTint;
  vec3 R = reflect(-V, N);
  // Rough lobes lean toward the normal (dominant direction), as in Frostbite.
  vec3 Rd = normalize(mix(R, N, roughness * roughness));
  vec2 dfg = envBRDF(NdotV, roughness);
  vec3 specIbl = envRadiance(Rd, roughness) * envTint * (F0 * dfg.x + dfg.y);
  // Energy the single-scatter lobe loses comes back as multiple scattering (Fdez-Agüera 2019).
  vec3 Ess = F0 * dfg.x + dfg.y;
  vec3 kDibl = (1.0 - Ess) * (1.0 - metallic);
  vec3 ccIbl = vec3(0.0);
  if (clearcoat > 0.01) {
    vec2 ccDfg = envBRDF(NdotV, 0.04);
    float ccF = 0.04 * ccDfg.x + ccDfg.y;
    ccIbl = envRadiance(R, 0.04) * envTint * ccF * clearcoat;
    specIbl *= 1.0 - ccF * clearcoat;
    kDibl *= 1.0 - ccF * clearcoat;
  }
  vec3 ambient = kDibl * albedo * irradiance + specIbl + ccIbl;
#else
  float skyUp = N.y * 0.5 + 0.5;
  vec3 daySky = vec3(0.96, 0.97, 1.00) * noonW
              + vec3(1.04, 0.97, 0.88) * uDawn
              + vec3(0.66, 0.69, 0.96) * uDusk;
  vec3 skyCol = mix(daySky, vec3(0.08, 0.10, 0.15), uNight);
  vec3 dayGround = vec3(0.52, 0.50, 0.48) * noonW
                 + vec3(0.60, 0.53, 0.43) * uDawn
                 + vec3(0.52, 0.37, 0.34) * uDusk;
  vec3 groundCol = mix(dayGround, vec3(0.038, 0.045, 0.064), uNight);
  vec3 irradiance = mix(groundCol, skyCol, skyUp);

  vec3 R = reflect(-V, N);
  float softbox1 = smoothstep(0.55, 0.92, R.y) * smoothstep(0.65, 0.15, abs(R.x * 0.5)) * smoothstep(0.65, 0.15, abs(R.z * 0.5));
  vec3 envSpec = mix(groundCol, skyCol * 1.25, clamp(R.y * 0.5 + 0.5, 0.0, 1.0));
  envSpec += vec3(1.75, 1.78, 1.85) * softbox1 * (1.0 - roughness * 0.82) * mix(1.0, 0.35, uNight);

  vec3 F_ibl = F0 + (max(vec3(1.0 - roughness), F0) - F0) * pow(1.0 - NdotV, 5.0);
  vec3 ccIbl = vec3(0.0);
  if (clearcoat > 0.01) {
    float softboxCC = smoothstep(0.68, 0.94, R.y) * smoothstep(0.46, 0.10, abs(R.x * 0.58)) * smoothstep(0.46, 0.10, abs(R.z * 0.58));
    float sideBoxCC = smoothstep(0.60, 0.92, R.x) * smoothstep(0.48, 0.10, abs(R.y - 0.36));
    float ccFres = 0.05 + (1.0 - 0.05) * pow(1.0 - NdotV, 5.0);
    ccIbl = (vec3(2.95, 2.98, 3.05) * softboxCC + vec3(1.65, 1.72, 1.85) * sideBoxCC * 0.65) * (0.30 + 0.70 * ccFres) * clearcoat * mix(1.0, 0.45, uNight);
  }
  vec3 ambient = ((1.0 - F_ibl) * (1.0 - metallic) * albedo * irradiance + F_ibl * envSpec * (1.0 - roughness * 0.45)) * 0.55 + ccIbl;

#endif
  float groundAO = mix(0.72, 1.0, clamp(vWorldPos.y * 2.4, 0.0, 1.0));
  if (uMatType == 1) groundAO = 1.0;

  vec3 mapped = (Lo + ambient) * groundAO + emissive;
  vec3 bgLin = invAces(pow(uBgColor, vec3(2.2))) / uExposure;

  // Seamless studio horizon fog for the infinite cleanroom floor & distant objects
  float horzDist = length(vWorldPos.xz - uCamTarget.xz);
  float fogStart = uFogRange * 0.45;
  float fogEnd = uFogRange * 0.96;
  float fogAmt = smoothstep(fogStart, fogEnd, horzDist);
  if (uMatType == 1) {
    mapped = mix(mapped, bgLin, fogAmt);
  } else {
    mapped = mix(mapped, bgLin, fogAmt * 0.65);
  }

  float outAlpha = uAlpha;
  if (uMatType == 7) {
    float fres = pow(1.0 - abs(dot(N, V)), 3.0);
    outAlpha = clamp(uAlpha + fres * 0.36, 0.0, 0.88);
    mapped = mix(mapped, vec3(0.95, 0.98, 1.0) * mix(0.8, 0.06, uNight), fres * 0.30);
    // Apple-Park delicate frosted privacy manifestation band when uExtra > 0.5
    if (uExtra > 0.5) {
      float band = 1.0 - smoothstep(0.075, 0.095, abs(vLocalPos.y - 0.04));
      float dotPattern = 0.78 + 0.22 * sin(vWorldPos.x * 58.0 + vWorldPos.z * 58.0);
      outAlpha = clamp(outAlpha + band * 0.24 * dotPattern, 0.0, 0.88);
      mapped = mix(mapped, mix(vec3(0.85, 0.87, 0.9), vec3(0.18, 0.23, 0.3), uNight), band * 0.52 * dotPattern);
    }
  } else if (uMatType == 20) {
    float fres = pow(1.0 - abs(dot(N, V)), 2.5);
    if (uAlpha < 0.99) {
      outAlpha = clamp(uAlpha * 0.78 + fres * 0.42, 0.32, 0.96);
    }
    mapped = mix(mapped, vec3(0.92, 0.97, 1.0) * 0.8, fres * 0.30);
  }
#ifdef LDR_OUTPUT
  // No float render targets: tonemap here, the post chain (AO, bloom, grade) is skipped.
  mapped = pow(acesFilm(mapped * uExposure), vec3(1.0 / 2.2));
#endif
  fragColor = vec4(mapped, outAlpha);
}
`
