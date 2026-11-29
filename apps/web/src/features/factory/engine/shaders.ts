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
${FIGURE_VS}
void main() {
#ifdef FIGURE
  mat4 model = slotMatrix(aParams.z);
#else
  mat4 model = aModel;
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
out vec4 fragColor;
void main() {
  fragColor = vec4(0.0);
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
  vec3 emissive = uEmissive;

  if (uMatType == 1) {
    // Seamless Infinite Cleanroom Anti-Static Terrazzo + Multi-Scale Architectural Grid
    vec2 uv = vWorldPos.xz;
    float distCam = length(vWorldPos.xz - uCamTarget.xz);
    float fleckFade = 1.0 - smoothstep(12.0, 36.0, distCam);

    // Polished micro-topping concrete: large trowel clouds + fine aggregate, darker at night
    float cloud = fbm(uv * 0.21) * 0.62 + fbm(uv * 1.7 + 3.1) * 0.28 + fbm(uv * 9.0) * 0.10;
    float c1 = hash21(floor(uv * 64.0));
    float fleck = (step(0.93, c1) * 0.05 - step(0.965, hash21(floor(uv * 41.0 + 7.3))) * 0.06) * fleckFade;
    albedo = clamp(albedo * (mix(0.84, 1.07, cloud) + fleck * mix(1.0, 0.3, uNight)), 0.008, 0.9);

    // Saw-cut joints every 2m (hairline) and 10m expansion joints (wider, darker)
    vec2 g2 = abs(fract(uv / 2.0 - 0.5) - 0.5) / max(fwidth(uv / 2.0), vec2(0.0005));
    float line2 = 1.0 - clamp(min(g2.x, g2.y) * 1.6, 0.0, 1.0);
    vec2 g10 = abs(fract(uv / 10.0 - 0.5) - 0.5) / max(fwidth(uv / 10.0), vec2(0.0005));
    float line10 = 1.0 - clamp(min(g10.x, g10.y) * 0.8, 0.0, 1.0);
    float gridFade = 1.0 - smoothstep(uFogRange * 0.30, uFogRange * 0.80, distCam);
    float joint = max(line2 * 0.38, line10 * 0.62) * gridFade;
    albedo *= 1.0 - joint * 0.55;
    metallic = 0.0;
    roughness = clamp(mix(0.30, 0.46, cloud) + joint * 0.4, 0.22, 0.9);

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
    roughness = 0.50;
    float grain = sin(vLocalPos.x * 40.0 + sin(vLocalPos.z * 12.0) * 2.0) * 0.025;
    albedo = clamp(albedo + vec3(grain, grain * 0.7, 0.0), 0.02, 0.95);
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
    float grain = sin(vWorldPos.y * 22.0 + sin(uAxis * 42.0 + slatIdx) * 1.5) * 0.032;
    vec3 oakFace = clamp(albedo * slatTone * mix(0.76, 1.04, edgeBevel) + vec3(grain, grain * 0.68, 0.0), 0.02, 0.95);
    vec3 feltGroove = vec3(0.022, 0.024, 0.028);
    albedo = mix(feltGroove, oakFace, slatMask);
    metallic = 0.02;
    roughness = mix(0.92, 0.46, slatMask);
  } else if (uMatType == 14) {
    // Woven Wool Area Rug & Boucle Upholstery Fabric
    vec2 uv = vWorldPos.xz;
    float fw = max(fwidth(uv.x), fwidth(uv.y));
    float weaveFade = 1.0 - smoothstep(0.004, 0.02, fw);
    float weave = sin(uv.x * 86.0) * sin(uv.y * 86.0) * 0.042 * weaveFade;
    float crossThread = sin((uv.x + uv.y) * 52.0) * 0.020 * weaveFade;
    float tuft = (vnoise(uv * 22.0) - 0.5) * 0.06;
    float border = smoothstep(0.41, 0.44, max(abs(vLocalPos.x), abs(vLocalPos.z)));
    albedo = clamp(albedo * (1.0 + weave + crossThread + tuft) * mix(1.0, 0.88, border), 0.015, 0.95);
    metallic = 0.0;
    roughness = 0.90;
    // Soft wool/velvet grazing sheen
    float sheen = pow(1.0 - max(dot(N, V), 0.0), 4.0);
    emissive += albedo * sheen * 0.03;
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
    float vein = sin(vWorldPos.y * 26.0 + sin(vWorldPos.x * 5.5 + vWorldPos.z * 5.5) * 1.35) * 0.042;
    float band = sin(vWorldPos.y * 9.0 + vWorldPos.x * 2.2) * 0.025;
    float pore = step(0.86, hash21(floor(vWorldPos.xy * 34.0 + vWorldPos.z * 17.0))) * 0.075;
    albedo = clamp(albedo * (1.0 + vein + band - pore), 0.03, 0.96);
    metallic = 0.02;
    roughness = clamp(0.64 + pore * 1.8, 0.55, 0.88);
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
    // Pop Mart / Teenage Engineering Soft-Touch Satin Vinyl
    float stipple = hash21(floor(vLocalPos.xy * 180.0 + vLocalPos.z * 115.0)) - 0.5;
    metallic = 0.03;
    // Soft-touch PVC: satin micro-texture, faint mold-line low-freq variation, slight subsurface wrap
    float pvc = vnoise(vLocalPos.xy * 14.0 + vLocalPos.z * 9.0);
    roughness = clamp(0.48 + stipple * 0.06 + (pvc - 0.5) * 0.08, 0.38, 0.6);
    albedo *= 0.97 + pvc * 0.05;
    wrapDiffuse = 0.18;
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
    float mc = fbm(vWorldPos.xz * 1.4) * 0.6 + fbm(vWorldPos.xz * 7.5 + 4.2) * 0.4;
    albedo = clamp(albedo * mix(0.95, 1.04, mc), 0.015, 0.92);
    metallic = 0.0;
    roughness = clamp(0.72 + (mc - 0.5) * 0.06, 0.68, 0.78);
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
    mapped = mix(mapped, vec3(0.95, 0.98, 1.0) * 0.8, fres * 0.30);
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
  vec3 c = texture(uSrc, vUv).rgb * 0.2270270;
  c += (texture(uSrc, vUv + uDir * 1.3846154).rgb + texture(uSrc, vUv - uDir * 1.3846154).rgb) * 0.3162162;
  c += (texture(uSrc, vUv + uDir * 3.2307692).rgb + texture(uSrc, vUv - uDir * 3.2307692).rgb) * 0.0702703;
  outColor = vec4(c, 1.0);
}
`

export const COMPOSITE_FS = `precision highp float;
in vec2 vUv;
uniform sampler2D uScene;
uniform sampler2D uAO;
uniform sampler2D uBloomA;
uniform sampler2D uBloomB;
uniform float uAOStrength;
uniform float uBloom;
uniform float uTime;
uniform float uNight;
uniform float uExposure;
out vec4 fragColor;

vec3 acesFilm(vec3 x) {
  return clamp((x * (2.51 * x + 0.03)) / (x * (2.43 * x + 0.59) + 0.14), 0.0, 1.0);
}

void main() {
  vec3 c = max(texture(uScene, vUv).rgb, vec3(0.0));
  float ao = clamp(texture(uAO, vUv).r, 0.0, 1.0);
  c *= mix(1.0, ao, uAOStrength);
  c += (texture(uBloomA, vUv).rgb * 0.6 + texture(uBloomB, vUv).rgb * 0.4) * uBloom;
  vec3 m = acesFilm(c * uExposure);
  // Crisp photographic grade: vivid natural daylight (0.97) with neutral toe
  float lum = dot(m, vec3(0.2126, 0.7152, 0.0722));
  m = mix(vec3(lum), m, mix(0.97, 0.96, uNight));
  m = pow(m, vec3(1.0 / 2.2));
  vec2 q = vUv - 0.5;
  m *= 1.0 - dot(q, q) * mix(0.22, 0.38, uNight);
  float g = fract(sin(dot(gl_FragCoord.xy + fract(uTime) * 61.0, vec2(12.9898, 78.233))) * 43758.5453);
  m += (g - 0.5) * (1.6 / 255.0);
  fragColor = vec4(m, 1.0);
}
`
