import {
  BufferAttribute,
  BufferGeometry,
  Camera,
  CustomBlending,
  DataTexture,
  DepthTexture,
  DoubleSide,
  DynamicDrawUsage,
  FloatType,
  FrontSide,
  GLSL3,
  HalfFloatType,
  InstancedBufferGeometry,
  InstancedInterleavedBuffer,
  InterleavedBufferAttribute,
  LessDepth,
  LessEqualCompare,
  LinearFilter,
  Mesh,
  NearestFilter,
  OneMinusSrcAlphaFactor,
  type PixelFormat,
  RawShaderMaterial,
  RedFormat,
  RGBAFormat,
  RGBFormat,
  RGFormat,
  Scene,
  SrcAlphaFactor,
  type Texture,
  Color as ThreeColor,
  UnsignedByteType,
  UnsignedInt101111Type,
  UnsignedIntType,
  WebGLRenderer,
  WebGLRenderTarget,
} from 'three'
import type { SpringCamera } from './camera'
import {
  createBroadLeaf,
  createChamferBox,
  createCylinder,
  createFoliageCanopy,
  createLeafBlade,
  createOctahedron,
  createPlane,
  createSphere,
  createTaperedPot,
  createTorus,
  type MeshData,
} from './geometry'
import { type EnvLight, loadEnv } from './lightProbe'
import { type Mat4, mat4Identity, mat4LookAt, mat4Mul, mat4Ortho, type Vec3 } from './math'
import {
  AO_BLUR_FS,
  BLUR_FS,
  BRIGHT_FS,
  COMPOSITE_FS,
  COPY_FS,
  DOF_FS,
  FS_VS,
  SSAO_FS,
  SSR_FS,
} from './postShaders'
import { MAIN_FS, MAIN_VS, SHADOW_FS, SHADOW_VS } from './shaders'
import { loadSurfaces } from './surfaces'

/** Material ids understood by MAIN_FS (`uMatType`). */
export const MAT = {
  TERRAZZO: 1,
  FIGURINE: 2,
  ALUMINUM: 3,
  TITANIUM: 4,
  OBSIDIAN: 5,
  EMISSIVE: 6,
  GLASS: 7,
  OAK_WOOD: 8,
  FOLIAGE: 9,
  CERAMIC: 10,
  SHADOW_BLOB: 11,
  GLOW_POOL: 12,
  WOOD_SLAT: 13,
  FABRIC_RUG: 14,
  CODE_SCREEN: 15,
  TRAVERTINE: 16,
  LEAF_RICH: 17,
  VINYL_MATTE: 18,
  CERAMIC_GLAZE: 19,
  CRYSTAL_GLASS: 20,
  BRUSHED_BRASS: 21,
  WORKSHOP_FLOOR: 22,
  /** A textured prop (see props.ts); `extra` sets its roughness. */
  PROP: 23,
  WALL_PLASTER: 24,
} as const

export type MatType = (typeof MAT)[keyof typeof MAT]

/** Linear RGB triple; scene code builds them inline, so any 3-number array is accepted. */
export type Color = readonly number[]

/** What the scene draws with: the renderer only needs `add`, so scene code stays testable without GL. */
export interface DrawSink {
  add(
    mesh: string,
    model: Mat4,
    color: Color,
    matType: MatType,
    emissive?: Color,
    alpha?: number,
    extra?: number,
    castShadow?: boolean,
  ): void
  /** Stores a figure's slot matrices (FIGURE_SLOTS order) for this frame; its batched meshes get the row as `extra`. */
  figureRow(slots: readonly Mat4[]): number
}

interface DrawItem {
  mesh: string
  model: Mat4
  color: Color
  matType: MatType
  emissive: Color
  alpha: number
  extra: number
  castShadow: boolean
}

/** Light rig: one studio key for both themes; `night` darkens the scene and turns lamps on. */
export interface Lighting {
  night: number
  background: Vec3
}

export const LIGHTING: Record<'light' | 'dark', Lighting> = {
  light: { night: 0, background: [0.885, 0.887, 0.893] },
  dark: { night: 1, background: [0.068, 0.078, 0.102] },
}

const KEY_DIR: Vec3 = [0.52, 0.86, 0.44]
const KEY_RADIANCE: Vec3 = [2.55, 2.5, 2.42]
const EXPOSURE = 0.88
const SHADOW_SIZE = 2048

function invAcesScalar(y: number) {
  const v = Math.min(Math.max(y, 0), 0.985)
  const A = 2.51 - 2.43 * v
  const B = 0.03 - 0.59 * v
  const C = -0.14 * v
  return (-B + Math.sqrt(B * B - 4 * A * C)) / (2 * A)
}

/** Floats per instance: model matrix, color, emissive, then material id, alpha, extra, casts a shadow. */
const STRIDE = 26

/** The draws of one mesh in one frame, as a single instanced draw. */
interface Batch {
  geo: InstancedBufferGeometry
  obj: Mesh
  cap: number
  data: InstancedInterleavedBuffer
  count: number
}

interface MeshEntry {
  base: BufferGeometry
  /** [0] for the opaque draws, then one per run of transparent draws. */
  batches: Batch[]
  used: number
  /** A prop part's textured, double-sided materials. */
  opaque?: RawShaderMaterial
  shadow?: RawShaderMaterial
  depth?: RawShaderMaterial
  /** Extra per-vertex attributes a batch shares with the base (a batched figure's slots and materials). */
  perVertex?: string[]
}

/** One textured part of a prop. */
export interface PropPart {
  geo: MeshData & { uvs: Float32Array }
  /** Base color, uploaded as sRGB values (NoColorSpace): the shader linearizes it like every base color. */
  map: Texture
}

/** Texels per figure row: six slot matrices of four columns. */
const SLOT_TEXELS = 24

function slotTexture(data: Float32Array) {
  const t = new DataTexture(data, SLOT_TEXELS, data.length / (SLOT_TEXELS * 4), RGBAFormat, FloatType)
  t.minFilter = t.magFilter = NearestFilter
  t.generateMipmaps = false
  return t
}

function slotRows() {
  const texture = slotTexture(new Float32Array(SLOT_TEXELS * 4 * 32))
  return { texture, uniform: { value: texture as unknown }, rows: 0 }
}

function baseGeometry(geo: MeshData) {
  const base = new BufferGeometry()
  base.setAttribute('position', new BufferAttribute(geo.positions, 3))
  base.setAttribute('normal', new BufferAttribute(geo.normals, 3))
  base.setAttribute('aLocal', geo.locals ? new BufferAttribute(geo.locals, 3) : base.getAttribute('position'))
  base.setIndex(new BufferAttribute(geo.indices, 1))
  return base
}

type PostName = 'ssao' | 'ssr' | 'dof' | 'aoBlur' | 'bright' | 'blur' | 'composite' | 'copy'

interface Targets {
  w: number
  h: number
  /** MSAA scene (HDR when float targets exist), resolved into its texture. */
  scene: WebGLRenderTarget
  /** HDR only: AO and the two-level bloom chain. */
  post: Record<
    'depth' | 'ao' | 'aoTmp' | 'ssr' | 'ssrTmp' | 'bA' | 'bAt' | 'bB' | 'bBt',
    WebGLRenderTarget
  > | null
}

/**
 * Shadow-mapped PBR renderer on three.js: every mesh's draws of a frame go out as one instanced draw. With float
 * color buffers it renders HDR into an MSAA target and runs SSAO + bloom + ACES; without them (`hdr` false) it
 * tonemaps in the main shader into an RGBA8 target.
 */
export class CleanroomRenderer implements DrawSink {
  readonly three: WebGLRenderer
  readonly hdr: boolean
  private readonly meshes = new Map<string, MeshEntry>()
  private readonly props = new Map<string, string[]>()
  private readonly opaque: DrawItem[] = []
  private readonly transparent: DrawItem[] = []
  private readonly scene = new Scene()
  private readonly quadScene = new Scene()
  private readonly quad: Mesh
  private readonly camera = new Camera()
  private readonly uniforms: Record<string, { value: unknown }>
  private readonly opaqueMat: RawShaderMaterial
  private readonly transparentMat: RawShaderMaterial
  private readonly shadowMat: RawShaderMaterial
  private readonly depthMat: RawShaderMaterial
  private readonly depthVP: { value: unknown } = { value: mat4Identity() }
  /** This frame's figure slot matrices, one figure per row. */
  private readonly slots = slotRows()
  private readonly shadow: WebGLRenderTarget
  private readonly post: Record<PostName, RawShaderMaterial>
  private targets: Targets | null = null
  /** Every lit material, so the HDRI's define reaches them once it has loaded. */
  private readonly lit: RawShaderMaterial[] = []
  private env: EnvLight | null = null
  private surfaces: Texture[] = []
  /** Shader features whose assets have loaded (USE_ENV, USE_SURF). */
  private readonly features = new Set<string>()
  private disposed = false

  /** Throws when WebGL2 is unavailable; the page then shows the 2D list. */
  constructor(readonly canvas: HTMLCanvasElement) {
    const three = new WebGLRenderer({
      canvas,
      antialias: false,
      alpha: false,
      powerPreference: 'high-performance',
    })
    three.autoClear = false
    three.sortObjects = false
    three.setPixelRatio(1)
    this.three = three
    this.hdr = three.extensions.has('EXT_color_buffer_float')
    this.scene.matrixWorldAutoUpdate = false
    this.quadScene.matrixWorldAutoUpdate = false

    const depth = new DepthTexture(SHADOW_SIZE, SHADOW_SIZE, UnsignedIntType)
    depth.compareFunction = LessEqualCompare
    depth.minFilter = depth.magFilter = LinearFilter
    this.shadow = new WebGLRenderTarget(SHADOW_SIZE, SHADOW_SIZE, {
      depthTexture: depth,
      generateMipmaps: false,
    })

    this.uniforms = {
      uVP: { value: mat4Identity() },
      uLightVP: { value: mat4Identity() },
      uCamPos: { value: [0, 0, 0] },
      uCamTarget: { value: [0, 0, 0] },
      uLightDir: { value: [0, 1, 0] },
      uBgColor: { value: [0, 0, 0] },
      uNight: { value: 0 },
      uGolden: { value: 0 },
      uDawn: { value: 0 },
      uDusk: { value: 0 },
      uSunSide: { value: 1 },
      uRimBoost: { value: 1 },
      uKeyRadiance: { value: KEY_RADIANCE },
      uShadowSoft: { value: 1.15 },
      uTime: { value: 0 },
      uFogRange: { value: 68 },
      uExposure: { value: EXPOSURE },
      uShadowMap: { value: depth },
      uEnvMap: { value: null },
      uSH: { value: new Array(27).fill(0) },
      uEnvRot: { value: [1, 0, 0, 0, 1, 0, 0, 0, 1] },
      uEnvScale: { value: 1 },
      uEnvMaxLod: { value: 0 },
      uSurfAlbedo: { value: null },
      uSurfDetail: { value: null },
    }
    this.opaqueMat = this.mainMaterial(false)
    this.transparentMat = this.mainMaterial(true)
    this.shadowMat = this.shadowMaterial(false)
    this.depthMat = this.shadowMaterial(false, true)

    const pass = (fs: string, uniforms: Record<string, unknown>) =>
      new RawShaderMaterial({
        glslVersion: GLSL3,
        vertexShader: FS_VS,
        fragmentShader: fs,
        uniforms: Object.fromEntries(Object.entries(uniforms).map(([k, value]) => [k, { value }])),
        depthTest: false,
        depthWrite: false,
      })
    this.post = {
      ssao: pass(SSAO_FS, {
        uDepth: null,
        uProj: [1, 1, -1, -1],
        uRes: [1, 1],
        uProjScale: 1,
        uRadius: 0.3,
        uIntensity: 0.55,
        uBias: 0.03,
      }),
      ssr: pass(SSR_FS, {
        uDepth: null,
        uMask: null,
        uScene: null,
        uProj: [1, 1, -1, -1],
        uViewUp: [0, 1, 0],
        uReach: 6,
      }),
      dof: pass(DOF_FS, { uScene: null, uAO: null, uFocus: 10, uAperture: 0, uMaxCoC: 8, uPx: [0, 0] }),
      aoBlur: pass(AO_BLUR_FS, { uSrc: null, uDir: [0, 0] }),
      bright: pass(BRIGHT_FS, { uSrc: null, uTexel: [0, 0], uThreshold: 1.45 }),
      blur: pass(BLUR_FS, { uSrc: null, uDir: [0, 0] }),
      composite: pass(COMPOSITE_FS, {
        uScene: null,
        uAO: null,
        uBloomA: null,
        uBloomB: null,
        uSSR: null,
        uDof: null,
        uBgDisplay: [1, 1, 1],
        uFocus: 10,
        uAperture: 0,
        uMaxCoC: 8,
        uAOStrength: 0,
        uBloom: 0,
        uTime: 0,
        uNight: 0,
        uExposure: EXPOSURE,
      }),
      copy: pass(COPY_FS, { uSrc: null }),
    }
    // FS_VS builds its triangle from gl_VertexID; the attribute only sets the vertex count.
    const tri = new BufferGeometry()
    tri.setAttribute('position', new BufferAttribute(new Float32Array(9), 3))
    this.quad = new Mesh(tri, this.post.copy)
    this.quad.frustumCulled = false
    this.quadScene.add(this.quad)
    this.initMeshes()
    // Prefiltering needs float render targets: the RGBA8 tier keeps the analytic sky.
    const env = this.hdr
      ? loadEnv(three, KEY_DIR).then(
          (e) => this.useEnv(e),
          (err: Error) => console.warn('env light failed to load:', err),
        )
      : Promise.resolve()
    const surfaces = loadSurfaces(three.capabilities.getMaxAnisotropy()).then(
      (t) => this.useSurfaces(t.albedo, t.detail),
      (err: Error) => console.warn('surfaces failed to load:', err),
    )
    this.envReady = Promise.all([env, surfaces]).then(() => undefined)
  }

  /** Resolves once the HDRI and the scanned surfaces are in use (or failed). */
  readonly envReady: Promise<void>

  private enable(feature: string) {
    this.features.add(feature)
    for (const mat of this.lit) {
      mat.defines[feature] = ''
      mat.needsUpdate = true
    }
  }

  private useSurfaces(albedo: Texture, detail: Texture) {
    if (this.disposed) {
      albedo.dispose()
      detail.dispose()
      return
    }
    this.surfaces = [albedo, detail]
    ;(this.uniforms.uSurfAlbedo as { value: unknown }).value = albedo
    ;(this.uniforms.uSurfDetail as { value: unknown }).value = detail
    this.enable('USE_SURF')
  }

  private useEnv(env: EnvLight) {
    if (this.disposed) return env.cube.dispose()
    this.env = env
    const set = (k: string, value: unknown) => {
      ;(this.uniforms[k] as { value: unknown }).value = value
    }
    set('uEnvMap', env.cube)
    set('uSH', env.sh)
    set('uEnvRot', env.rot)
    set('uEnvScale', env.scale)
    set('uEnvMaxLod', env.maxLod)
    this.enable('USE_ENV')
  }

  /** A prop adds its texture, a batched figure the slot matrices; the shared uniform objects keep them in step. */
  private mainMaterial(transparent: boolean, map?: Texture, figure = false) {
    const mat = new RawShaderMaterial({
      glslVersion: GLSL3,
      vertexShader: MAIN_VS,
      fragmentShader: MAIN_FS,
      uniforms: {
        ...this.uniforms,
        ...(map && { uMap: { value: map } }),
        ...(figure && { uSlots: this.slots.uniform }),
      },
      defines: {
        ...(!this.hdr && { LDR_OUTPUT: '' }),
        ...(map && { USE_MAP: '' }),
        ...(figure && { FIGURE: '' }),
        ...Object.fromEntries([...this.features].map((f) => [f, ''])),
      },
      depthFunc: LessDepth,
      side: transparent || map ? DoubleSide : FrontSide,
      transparent,
      depthWrite: !transparent,
      ...(transparent && {
        blending: CustomBlending,
        blendSrc: SrcAlphaFactor,
        blendDst: OneMinusSrcAlphaFactor,
      }),
    })
    this.lit.push(mat)
    return mat
  }

  /** Depth only: from the light (shadow casters), or from the camera (`camera`: every opaque draw). */
  private shadowMaterial(doubleSided: boolean, camera = false, figure = false) {
    return new RawShaderMaterial({
      glslVersion: GLSL3,
      vertexShader: SHADOW_VS,
      fragmentShader: SHADOW_FS,
      uniforms: {
        uLightVP: camera ? this.depthVP : (this.uniforms.uLightVP as { value: unknown }),
        ...(figure && { uSlots: this.slots.uniform }),
      },
      defines: { ...(camera && { EVERY_INSTANCE: '' }), ...(figure && { FIGURE: '' }) },
      depthFunc: LessDepth,
      side: doubleSided ? DoubleSide : FrontSide,
    })
  }

  private initMeshes() {
    this.uploadMesh('plane', createPlane(1, 1))
    this.uploadMesh('slab', createChamferBox(1, 1, 1, 0.012))
    this.uploadMesh('bevelBox', createChamferBox(1, 1, 1, 0.042))
    this.uploadMesh('fastBox', createChamferBox(1, 1, 1, 0.0))
    this.uploadMesh('softBox', createChamferBox(1, 1, 1, 0.11))
    this.uploadMesh('pillBox', createChamferBox(1, 1, 1, 0.22))
    this.uploadMesh('sharpBox', createChamferBox(1, 1, 1, 0.0))
    this.uploadMesh('cyl', createCylinder(0.5, 0.5, 1, 24))
    this.uploadMesh('cone', createCylinder(0.18, 0.5, 1, 20))
    this.uploadMesh('ribbedPot', createTaperedPot(0.5, 0.38, 1, 32, 16, 0.022))
    this.uploadMesh('leafBlade', createLeafBlade(0.34, 0.78, 0.22, 6))
    this.uploadMesh('broadLeaf', createBroadLeaf(0.56, 0.72, 0.24, 6))
    this.uploadMesh('foliageCluster', createFoliageCanopy(0.5, 9, 14))
    this.uploadMesh('torus', createTorus(0.5, 0.075, 28, 10))
    this.uploadMesh('thinTorus', createTorus(0.5, 0.032, 32, 8))
    this.uploadMesh('sphere', createSphere(0.5, 10, 16))
    this.uploadMesh('octa', createOctahedron(0.5))
  }

  uploadMesh(name: string, geo: MeshData) {
    this.deleteMesh(name)
    const base = baseGeometry(geo)
    const fig = geo.figure
    if (!fig) {
      this.meshes.set(name, { base, batches: [], used: 0 })
      return
    }
    base.setAttribute('aSlot', new BufferAttribute(fig.slots, 1))
    base.setAttribute('aVColor', new BufferAttribute(fig.colors, 3))
    base.setAttribute('aVEmissive', new BufferAttribute(fig.emissive, 3))
    base.setAttribute('aVMat', new BufferAttribute(fig.mats, 1))
    this.meshes.set(name, {
      base,
      batches: [],
      used: 0,
      opaque: this.mainMaterial(false, undefined, true),
      shadow: this.shadowMaterial(false, false, true),
      depth: this.shadowMaterial(false, true, true),
      perVertex: ['aSlot', 'aVColor', 'aVEmissive', 'aVMat'],
    })
  }

  figureRow(slots: readonly Mat4[]) {
    const s = this.slots
    const row = s.rows++
    if (row >= s.texture.image.height) {
      const grown = new Float32Array(SLOT_TEXELS * 4 * s.texture.image.height * 2)
      grown.set(s.texture.image.data as Float32Array)
      s.texture.dispose()
      s.texture = slotTexture(grown)
      s.uniform.value = s.texture
    }
    const data = s.texture.image.data as Float32Array
    slots.forEach((m, i) => {
      data.set(m, (row * SLOT_TEXELS + i * 4) * 4)
    })
    return row
  }

  /** A textured prop drawn by its name (`add('prop:…', …)`): one mesh per textured part. */
  uploadProp(name: string, parts: PropPart[]) {
    for (const part of this.props.get(name) ?? []) this.deleteMesh(part)
    const names = parts.map(({ geo, map }, i) => {
      const part = `${name}#${i}`
      const base = baseGeometry(geo)
      base.setAttribute('uv', new BufferAttribute(geo.uvs, 2))
      this.meshes.set(part, {
        base,
        batches: [],
        used: 0,
        opaque: this.mainMaterial(false, map),
        shadow: this.shadowMaterial(true),
        depth: this.shadowMaterial(true, true),
      })
      return part
    })
    this.props.set(name, names)
  }

  private deleteMesh(name: string) {
    const entry = this.meshes.get(name)
    if (!entry) return
    for (const b of entry.batches) b.geo.dispose()
    entry.base.dispose()
    entry.opaque?.dispose()
    entry.shadow?.dispose()
    entry.depth?.dispose()
    ;(entry.opaque?.uniforms.uMap?.value as Texture | undefined)?.dispose()
    this.meshes.delete(name)
  }

  beginFrame() {
    this.opaque.length = 0
    this.transparent.length = 0
    this.slots.rows = 0
  }

  add(
    mesh: string,
    model: Mat4,
    color: Color,
    matType: MatType,
    emissive: Color = [0, 0, 0],
    alpha = 1,
    extra = 0,
    castShadow = true,
  ) {
    const parts = this.props.get(mesh)
    if (parts) {
      for (const part of parts) this.add(part, model, color, matType, emissive, alpha, extra, castShadow)
      return
    }
    const item = { mesh, model, color, matType, emissive, alpha, extra, castShadow }
    if (alpha < 0.99) this.transparent.push(item)
    else this.opaque.push(item)
  }

  private batch(entry: MeshEntry, n: number): Batch {
    const i = entry.used++
    let b = entry.batches[i]
    if (b && b.cap >= n) return b
    b?.geo.dispose()
    let cap = 8
    while (cap < n) cap *= 2
    const geo = new InstancedBufferGeometry()
    geo.setIndex(entry.base.index)
    geo.setAttribute('position', entry.base.getAttribute('position'))
    geo.setAttribute('normal', entry.base.getAttribute('normal'))
    geo.setAttribute('aLocal', entry.base.getAttribute('aLocal'))
    for (const name of entry.perVertex ?? []) geo.setAttribute(name, entry.base.getAttribute(name))
    const data = new InstancedInterleavedBuffer(new Float32Array(cap * STRIDE), STRIDE).setUsage(
      DynamicDrawUsage,
    )
    geo.setAttribute('aModel', new InterleavedBufferAttribute(data, 16, 0))
    geo.setAttribute('aColor', new InterleavedBufferAttribute(data, 3, 16))
    geo.setAttribute('aEmissive', new InterleavedBufferAttribute(data, 3, 19))
    geo.setAttribute('aParams', new InterleavedBufferAttribute(data, 4, 22))
    const obj = new Mesh(geo, this.opaqueMat)
    obj.frustumCulled = false
    obj.matrixAutoUpdate = false
    b = { geo, obj, cap, data, count: 0 }
    entry.batches[i] = b
    return b
  }

  /** Adds one instanced draw of `items` (all of one mesh) to the frame's scene, in order. */
  private push(items: DrawItem[], transparent: boolean) {
    const first = items[0]
    const entry = first && this.meshes.get(first.mesh)
    if (!entry) return
    const b = this.batch(entry, items.length)
    const a = b.data.array as Float32Array
    // Most of the campus stands still: an unchanged batch keeps its GPU copy (an upload stalls the next draw).
    let changed = b.count !== items.length
    const put = (o: number, v: number) => {
      if (a[o] !== v) {
        a[o] = v
        changed = true
      }
    }
    items.forEach((it, i) => {
      const o = i * STRIDE
      for (let k = 0; k < 16; k++) put(o + k, it.model[k] ?? 0)
      for (let k = 0; k < 3; k++) {
        put(o + 16 + k, it.color[k] ?? 0)
        put(o + 19 + k, it.emissive[k] ?? 0)
      }
      put(o + 22, it.matType)
      put(o + 23, it.alpha)
      put(o + 24, it.extra)
      put(o + 25, it.castShadow ? 1 : 0)
    })
    if (changed) {
      b.data.clearUpdateRanges()
      b.data.addUpdateRange(0, items.length * STRIDE)
      b.data.needsUpdate = true
    }
    b.count = items.length
    b.geo.instanceCount = items.length
    b.obj.material = transparent ? this.transparentMat : (entry.opaque ?? this.opaqueMat)
    b.obj.userData.shadow = entry.shadow ?? this.shadowMat
    b.obj.userData.depth = entry.depth ?? this.depthMat
    b.obj.visible = true
    this.scene.add(b.obj)
  }

  /** Opaque draws grouped by mesh in first-use order; transparent ones back to front, a run of one mesh per draw. */
  private buildScene(eye: Vec3) {
    this.scene.clear()
    for (const entry of this.meshes.values()) entry.used = 0
    const groups = new Map<string, DrawItem[]>()
    for (const it of this.opaque) {
      const g = groups.get(it.mesh)
      if (g) g.push(it)
      else groups.set(it.mesh, [it])
    }
    for (const g of groups.values()) this.push(g, false)
    const opaqueCount = this.scene.children.length
    if (this.transparent.length > 0) {
      const [ex, ey, ez] = eye
      const d2 = (mm: Mat4) =>
        ((mm[12] ?? 0) - ex) ** 2 + ((mm[13] ?? 0) - ey) ** 2 + ((mm[14] ?? 0) - ez) ** 2
      this.transparent.sort((a, b) => d2(b.model) - d2(a.model))
      // Floor decals (contact shadows, light pools) go first: whatever shares a pixel with the floor and lies
      // farther is under it, so nothing see-through needs drawing before them. In their own back-to-front order
      // they are one run of planes, one draw.
      const decal = (it: DrawItem) => it.matType === MAT.SHADOW_BLOB || it.matType === MAT.GLOW_POOL
      let run: DrawItem[] = []
      for (const it of [...this.transparent.filter(decal), ...this.transparent.filter((it) => !decal(it))]) {
        if (run.length && run[0]?.mesh !== it.mesh) {
          this.push(run, true)
          run = []
        }
        run.push(it)
      }
      this.push(run, true)
    }
    return opaqueCount
  }

  private resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const w = Math.max(1, Math.floor(this.canvas.clientWidth * dpr))
    const h = Math.max(1, Math.floor(this.canvas.clientHeight * dpr))
    if (this.canvas.width !== w || this.canvas.height !== h) this.three.setSize(w, h, false)
    return { width: w, height: h }
  }

  private ensureTargets(w: number, h: number): Targets {
    if (this.targets && this.targets.w === w && this.targets.h === h) return this.targets
    this.deleteTargets()
    // On a 2x screen 2 samples already give 8 per CSS pixel; 4 would double the costliest buffer for no visible gain.
    const samples = Math.min(window.devicePixelRatio >= 2 ? 2 : 4, this.three.capabilities.maxSamples)
    const color = (tw: number, th: number, format: PixelFormat = RGBAFormat) =>
      new WebGLRenderTarget(tw, th, {
        type: HalfFloatType,
        format,
        minFilter: LinearFilter,
        magFilter: LinearFilter,
        depthBuffer: false,
        generateMipmaps: false,
      })
    let post: Targets['post'] = null
    if (this.hdr) {
      const half = (n: number, s: number) => Math.max(1, n >> s)
      // AO at the CSS pixel's half on any screen: a 2x screen's own half resolution would be twice the work.
      const aoShift = window.devicePixelRatio >= 2 ? 2 : 1
      // SSAO reads its own half-resolution depth pass: resolving the MSAA depth costs far more (~5 ms at 2560 px).
      const depthTexture = new DepthTexture(half(w, aoShift), half(h, aoShift), UnsignedIntType)
      depthTexture.minFilter = depthTexture.magFilter = NearestFilter
      post = {
        depth: new WebGLRenderTarget(half(w, aoShift), half(h, aoShift), {
          format: RedFormat,
          depthTexture,
          generateMipmaps: false,
        }),
        ao: color(half(w, aoShift), half(h, aoShift), RGFormat),
        aoTmp: color(half(w, aoShift), half(h, aoShift), RGFormat),
        ssr: color(half(w, aoShift), half(h, aoShift)),
        ssrTmp: color(half(w, aoShift), half(h, aoShift)),
        bA: color(half(w, 2), half(h, 2)),
        bAt: color(half(w, 2), half(h, 2)),
        bB: color(half(w, 3), half(h, 3)),
        bBt: color(half(w, 3), half(h, 3)),
      }
    }
    // HDR in R11G11B10F: half the bandwidth of RGBA16F (~30% of the frame at 2x), within 6/255 after grading.
    const scene = new WebGLRenderTarget(w, h, {
      type: this.hdr ? UnsignedInt101111Type : UnsignedByteType,
      format: this.hdr ? RGBFormat : RGBAFormat,
      samples,
      minFilter: this.hdr ? LinearFilter : NearestFilter,
      magFilter: this.hdr ? LinearFilter : NearestFilter,
      generateMipmaps: false,
    })
    scene.resolveDepthBuffer = false
    this.targets = { w, h, scene, post }
    return this.targets
  }

  private deleteTargets() {
    const t = this.targets
    if (!t) return
    t.scene.dispose()
    for (const target of Object.values(t.post ?? {})) {
      target.depthTexture?.dispose()
      target.dispose()
    }
    this.targets = null
  }

  draw(camera: SpringCamera, lighting: Lighting, time: number, shadowExtent: number) {
    const three = this.three
    const { width, height } = this.resize()
    const night = lighting.night
    const lLen = Math.hypot(...KEY_DIR)
    const [lx, ly, lz] = KEY_DIR.map((v) => v / lLen) as Vec3
    const center = camera.target
    const lightDist = Math.max(30, shadowExtent * 1.4)
    const lightEye: Vec3 = [
      center[0] + lx * lightDist,
      center[1] + ly * lightDist,
      center[2] + lz * lightDist,
    ]
    const lightVP = mat4Mul(
      mat4Ortho(-shadowExtent, shadowExtent, -shadowExtent, shadowExtent, 2.0, lightDist * 2.4),
      mat4LookAt(lightEye, center),
    )
    const opaqueCount = this.buildScene(camera.eye)
    if (this.slots.rows) this.slots.texture.needsUpdate = true
    const u = this.uniforms
    const set = (k: string, value: unknown) => {
      ;(u[k] as { value: unknown }).value = value
    }
    set('uVP', camera.vp)
    set('uLightVP', lightVP)
    set('uCamPos', camera.eye)
    set('uCamTarget', center)
    set('uLightDir', [lx, ly, lz])
    set('uBgColor', lighting.background)
    set('uNight', night)
    set('uTime', time)
    set('uFogRange', Math.max(68, camera.dist * 3.8))

    const targets = this.ensureTargets(width, height)
    this.depthOnly('shadow', this.shadow, opaqueCount)
    if (targets.post) {
      ;(this.depthVP.value as unknown) = camera.vp
      this.depthOnly('depth', targets.post.depth, opaqueCount)
    }

    three.setRenderTarget(targets.scene)
    const bg = this.hdr
      ? lighting.background.map((v) => invAcesScalar(v ** 2.2) / EXPOSURE)
      : lighting.background
    three.setClearColor(new ThreeColor(bg[0] ?? 0, bg[1] ?? 0, bg[2] ?? 0), 1)
    three.clear(true, true, false)
    three.render(this.scene, this.camera)

    if (targets.post)
      this.postProcess(camera, targets.scene, targets.post, width, height, time, night, lighting.background)
    else
      this.pass('copy', null, (u) => {
        ;(u.uSrc as { value: unknown }).value = targets.scene.texture
      })
  }

  /** Renders the opaque draws' depth into `target` with each draw's `userData[kind]` material. */
  private depthOnly(kind: 'shadow' | 'depth', target: WebGLRenderTarget, opaqueCount: number) {
    const children = this.scene.children
    const lit = children.map((o) => (o as Mesh).material)
    children.forEach((o, i) => {
      o.visible = i < opaqueCount
      ;(o as Mesh).material = o.userData[kind]
    })
    this.three.setRenderTarget(target)
    this.three.clear(false, true, false)
    this.three.render(this.scene, this.camera)
    children.forEach((o, i) => {
      ;(o as Mesh).material = lit[i] as RawShaderMaterial
      o.visible = true
    })
  }

  private pass(
    name: PostName,
    target: WebGLRenderTarget | null,
    setup: (u: Record<string, { value: unknown }>) => void,
  ) {
    const mat = this.post[name]
    setup(mat.uniforms)
    this.quad.material = mat
    this.three.setRenderTarget(target)
    this.three.render(this.quadScene, this.camera)
  }

  private postProcess(
    camera: SpringCamera,
    scene: WebGLRenderTarget,
    t: NonNullable<Targets['post']>,
    width: number,
    height: number,
    time: number,
    night: number,
    background: Vec3,
  ) {
    const tex = (target: WebGLRenderTarget): Texture => target.texture
    const projScale = t.ao.height / (2 * Math.tan((camera.fovDeg * Math.PI) / 360))
    const radius = Math.min(0.65, Math.max(0.18, camera.dist * 0.015))
    const v = (u: Record<string, { value: unknown }>, k: string, value: unknown) => {
      ;(u[k] as { value: unknown }).value = value
    }
    this.pass('ssao', t.ao, (u) => {
      v(u, 'uDepth', t.depth.depthTexture)
      const P = camera.proj
      v(u, 'uProj', [P[0], P[5], P[10], P[14]])
      v(u, 'uRes', [t.ao.width, t.ao.height])
      v(u, 'uProjScale', projScale)
      v(u, 'uRadius', radius)
      v(u, 'uBias', radius * 0.12)
    })
    const blurAO = (src: WebGLRenderTarget, dst: WebGLRenderTarget, dir: [number, number]) =>
      this.pass('aoBlur', dst, (u) => {
        v(u, 'uSrc', tex(src))
        v(u, 'uDir', dir)
      })
    blurAO(t.ao, t.aoTmp, [1 / t.ao.width, 0])
    blurAO(t.aoTmp, t.ao, [0, 1 / t.ao.height])
    this.pass('ssr', t.ssr, (u) => {
      v(u, 'uDepth', t.depth.depthTexture)
      v(u, 'uMask', tex(t.depth))
      v(u, 'uScene', tex(scene))
      const P = camera.proj
      v(u, 'uProj', [P[0], P[5], P[10], P[14]])
      const V = camera.view
      v(u, 'uViewUp', [V[4], V[5], V[6]])
      v(u, 'uReach', Math.min(14, Math.max(4, camera.dist * 0.35)))
    })
    this.pass('bright', t.bA, (u) => {
      v(u, 'uSrc', tex(scene))
      v(u, 'uTexel', [1 / width, 1 / height])
    })
    const blur = (src: WebGLRenderTarget, dst: WebGLRenderTarget, dir: [number, number]) =>
      this.pass('blur', dst, (u) => {
        v(u, 'uSrc', tex(src))
        v(u, 'uDir', dir)
      })
    const blur2 = (src: WebGLRenderTarget, tmp: WebGLRenderTarget) => {
      blur(src, tmp, [1 / src.width, 0])
      blur(tmp, src, [0, 1 / src.height])
    }
    blur2(t.ssr, t.ssrTmp)
    // A shorter camera distance reads as a closer, smaller subject: the lens opens up like a macro shot.
    const lens = {
      uFocus: camera.dist,
      uAperture: Math.min(0.9, 4 / camera.dist),
      uMaxCoC: 7 * Math.min(window.devicePixelRatio || 1, 2),
    }
    // ssrTmp is free once the reflections are blurred: it holds the defocused scene.
    this.pass('dof', t.ssrTmp, (u) => {
      v(u, 'uScene', tex(scene))
      v(u, 'uAO', tex(t.ao))
      v(u, 'uPx', [1 / width, 1 / height])
      for (const [k, val] of Object.entries(lens)) v(u, k, val)
    })
    blur2(t.bA, t.bAt)
    blur(t.bA, t.bB, [0.5 / t.bA.width, 0.5 / t.bA.height])
    blur2(t.bB, t.bBt)
    blur2(t.bB, t.bBt)
    this.pass('composite', null, (u) => {
      v(u, 'uScene', tex(scene))
      v(u, 'uAO', tex(t.ao))
      v(u, 'uBloomA', tex(t.bA))
      v(u, 'uBloomB', tex(t.bB))
      v(u, 'uSSR', tex(t.ssr))
      v(u, 'uDof', tex(t.ssrTmp))
      for (const [k, val] of Object.entries(lens)) v(u, k, val)
      v(u, 'uAOStrength', 0.62 + night * 0.16)
      v(u, 'uBloom', 0.28 + night * 0.22)
      v(u, 'uTime', time)
      v(u, 'uNight', night)
      v(u, 'uBgDisplay', background)
    })
  }

  /** Frees every GPU object and releases the context. */
  dispose() {
    this.disposed = true
    this.env?.cube.dispose()
    for (const t of this.surfaces) t.dispose()
    this.deleteTargets()
    for (const name of [...this.meshes.keys()]) this.deleteMesh(name)
    this.shadow.depthTexture?.dispose()
    this.shadow.dispose()
    this.slots.texture.dispose()
    for (const m of [
      this.opaqueMat,
      this.transparentMat,
      this.shadowMat,
      this.depthMat,
      ...Object.values(this.post),
    ])
      m.dispose()
    this.quad.geometry.dispose()
    this.three.dispose()
    this.three.forceContextLoss()
  }
}
