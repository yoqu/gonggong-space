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
import { type Mat4, mat4Identity, mat4Invert, mat4LookAt, mat4Mul, mat4Ortho, type Vec3 } from './math'
import {
  AO_BLUR_FS,
  BLUR_FS,
  BRIGHT_FS,
  COMPOSITE_FS,
  FS_VS,
  MAIN_FS,
  MAIN_VS,
  SHADOW_FS,
  SHADOW_VS,
  SSAO_FS,
} from './shaders'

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

interface GpuMesh {
  vao: WebGLVertexArrayObject
  buffers: WebGLBuffer[]
  count: number
  indexType: number
}

interface Target {
  tex: WebGLTexture
  fbo: WebGLFramebuffer
  w: number
  h: number
}

interface Targets {
  w: number
  h: number
  msFbo: WebGLFramebuffer
  msColor: WebGLRenderbuffer
  msDepth: WebGLRenderbuffer
  /** Float tier only: resolved scene, depth, AO and bloom chain. */
  post: Record<'scene' | 'depth' | 'ao' | 'aoTmp' | 'bA' | 'bAt' | 'bB' | 'bBt', Target> | null
  /** RGBA8 tier: the MSAA resolve. Resolving straight into the canvas fails, its format (RGB8) differs. */
  resolve: Target | null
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

const MAIN_UNIFORMS = [
  'uVP',
  'uLightVP',
  'uModel',
  'uCamPos',
  'uCamTarget',
  'uLightDir',
  'uBgColor',
  'uNight',
  'uGolden',
  'uDawn',
  'uDusk',
  'uSunSide',
  'uRimBoost',
  'uKeyRadiance',
  'uShadowSoft',
  'uTime',
  'uFogRange',
  'uExposure',
  'uBaseColor',
  'uEmissive',
  'uMatType',
  'uAlpha',
  'uExtra',
  'uShadowMap',
] as const

type Locations<K extends string> = Record<K, WebGLUniformLocation | null>

interface PostPass<K extends string> {
  prog: WebGLProgram
  loc: Locations<K>
}

function compileProgram(gl: WebGL2RenderingContext, vsSrc: string, fsSrc: string): WebGLProgram {
  const compile = (type: number, src: string) => {
    const sh = gl.createShader(type)
    if (!sh) throw new Error('createShader failed')
    gl.shaderSource(sh, src)
    gl.compileShader(sh)
    if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS))
      throw new Error(gl.getShaderInfoLog(sh) ?? 'compile failed')
    return sh
  }
  const prog = gl.createProgram()
  const vs = compile(gl.VERTEX_SHADER, vsSrc)
  const fs = compile(gl.FRAGMENT_SHADER, fsSrc)
  gl.attachShader(prog, vs)
  gl.attachShader(prog, fs)
  gl.linkProgram(prog)
  gl.deleteShader(vs)
  gl.deleteShader(fs)
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS))
    throw new Error(gl.getProgramInfoLog(prog) ?? 'link failed')
  return prog
}

function locations<K extends string>(gl: WebGL2RenderingContext, prog: WebGLProgram, names: readonly K[]) {
  const loc = {} as Locations<K>
  for (const n of names) loc[n] = gl.getUniformLocation(prog, n)
  return loc
}

function invAcesScalar(y: number) {
  const v = Math.min(Math.max(y, 0), 0.985)
  const A = 2.51 - 2.43 * v
  const B = 0.03 - 0.59 * v
  const C = -0.14 * v
  return (-B + Math.sqrt(B * B - 4 * A * C)) / (2 * A)
}

/**
 * WebGL2 shadow-mapped PBR renderer. With float color buffers it renders HDR into an MSAA target and runs
 * SSAO + bloom + ACES; without them (`hdr` false) it tonemaps in the main shader into an RGBA8 target.
 */
export class CleanroomRenderer implements DrawSink {
  readonly gl: WebGL2RenderingContext
  readonly hdr: boolean
  private readonly meshes = new Map<string, GpuMesh>()
  private readonly opaque: DrawItem[] = []
  private readonly transparent: DrawItem[] = []
  private readonly shadowProg: WebGLProgram
  private readonly mainProg: WebGLProgram
  private readonly sLoc: Locations<'uLightVP' | 'uModel'>
  private readonly mLoc: Locations<(typeof MAIN_UNIFORMS)[number]>
  private readonly shadowSize = 2048
  private readonly shadowTex: WebGLTexture
  private readonly shadowFBO: WebGLFramebuffer
  private readonly emptyVao: WebGLVertexArrayObject
  private readonly post: {
    ssao: PostPass<'uDepth' | 'uInvProj' | 'uRes' | 'uProjScale' | 'uRadius' | 'uIntensity' | 'uBias'>
    aoBlur: PostPass<'uSrc' | 'uDir'>
    bright: PostPass<'uSrc' | 'uTexel' | 'uThreshold'>
    blur: PostPass<'uSrc' | 'uDir'>
    composite: PostPass<
      'uScene' | 'uAO' | 'uBloomA' | 'uBloomB' | 'uAOStrength' | 'uBloom' | 'uTime' | 'uNight' | 'uExposure'
    >
  } | null
  private targets: Targets | null = null
  /** An arrow property, not a method: biome reads `gl.useProgram` in a method body as a misplaced React hook. */
  private readonly bindProgram = (p: WebGLProgram) => this.gl.useProgram(p)

  /** Throws when WebGL2 is unavailable; the page then shows the 2D list. */
  constructor(readonly canvas: HTMLCanvasElement) {
    const gl = canvas.getContext('webgl2', {
      antialias: false,
      alpha: false,
      powerPreference: 'high-performance',
    })
    if (!gl) throw new Error('WebGL2 not supported')
    this.gl = gl
    this.hdr = !!gl.getExtension('EXT_color_buffer_float')
    const mainFs = this.hdr
      ? MAIN_FS
      : MAIN_FS.replace('#version 300 es\n', '#version 300 es\n#define LDR_OUTPUT\n')
    this.shadowProg = compileProgram(gl, SHADOW_VS, SHADOW_FS)
    this.mainProg = compileProgram(gl, MAIN_VS, mainFs)
    this.sLoc = locations(gl, this.shadowProg, ['uLightVP', 'uModel'])
    this.mLoc = locations(gl, this.mainProg, MAIN_UNIFORMS)
    this.post = this.hdr ? this.initPost() : null
    this.emptyVao = gl.createVertexArray()
    const shadow = this.initShadow()
    this.shadowTex = shadow.tex
    this.shadowFBO = shadow.fbo
    this.initMeshes()
  }

  private initPost() {
    const gl = this.gl
    const pass = <K extends string>(fs: string, names: readonly K[]): PostPass<K> => {
      const prog = compileProgram(gl, FS_VS, fs)
      return { prog, loc: locations(gl, prog, names) }
    }
    return {
      ssao: pass(SSAO_FS, ['uDepth', 'uInvProj', 'uRes', 'uProjScale', 'uRadius', 'uIntensity', 'uBias']),
      aoBlur: pass(AO_BLUR_FS, ['uSrc', 'uDir']),
      bright: pass(BRIGHT_FS, ['uSrc', 'uTexel', 'uThreshold']),
      blur: pass(BLUR_FS, ['uSrc', 'uDir']),
      composite: pass(COMPOSITE_FS, [
        'uScene',
        'uAO',
        'uBloomA',
        'uBloomB',
        'uAOStrength',
        'uBloom',
        'uTime',
        'uNight',
        'uExposure',
      ]),
    }
  }

  private initShadow() {
    const gl = this.gl
    const size = this.shadowSize
    const tex = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.texImage2D(
      gl.TEXTURE_2D,
      0,
      gl.DEPTH_COMPONENT24,
      size,
      size,
      0,
      gl.DEPTH_COMPONENT,
      gl.UNSIGNED_INT,
      null,
    )
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_MODE, gl.COMPARE_REF_TO_TEXTURE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_COMPARE_FUNC, gl.LEQUAL)
    const fbo = gl.createFramebuffer()
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
    gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.TEXTURE_2D, tex, 0)
    gl.drawBuffers([gl.NONE])
    gl.readBuffer(gl.NONE)
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    return { tex, fbo }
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
    const gl = this.gl
    this.deleteMesh(name)
    const vao = gl.createVertexArray()
    gl.bindVertexArray(vao)
    const attribute = (index: number, data: Float32Array) => {
      const buf = gl.createBuffer()
      gl.bindBuffer(gl.ARRAY_BUFFER, buf)
      gl.bufferData(gl.ARRAY_BUFFER, data, gl.STATIC_DRAW)
      gl.enableVertexAttribArray(index)
      gl.vertexAttribPointer(index, 3, gl.FLOAT, false, 0, 0)
      return buf
    }
    const pos = attribute(0, geo.positions)
    const nrm = attribute(1, geo.normals)
    const idx = gl.createBuffer()
    gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, idx)
    gl.bufferData(gl.ELEMENT_ARRAY_BUFFER, geo.indices, gl.STATIC_DRAW)
    gl.bindVertexArray(null)
    const indexType = geo.indices instanceof Uint32Array ? gl.UNSIGNED_INT : gl.UNSIGNED_SHORT
    this.meshes.set(name, { vao, buffers: [pos, nrm, idx], count: geo.indices.length, indexType })
  }

  private deleteMesh(name: string) {
    const mesh = this.meshes.get(name)
    if (!mesh) return
    this.gl.deleteVertexArray(mesh.vao)
    for (const b of mesh.buffers) this.gl.deleteBuffer(b)
    this.meshes.delete(name)
  }

  beginFrame() {
    this.opaque.length = 0
    this.transparent.length = 0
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
    const item = { mesh, model, color, matType, emissive, alpha, extra, castShadow }
    if (alpha < 0.99) this.transparent.push(item)
    else this.opaque.push(item)
  }

  private resize() {
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    const w = Math.max(1, Math.floor(this.canvas.clientWidth * dpr))
    const h = Math.max(1, Math.floor(this.canvas.clientHeight * dpr))
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w
      this.canvas.height = h
    }
    return { width: w, height: h }
  }

  private makeTarget(
    w: number,
    h: number,
    internal: number,
    format: number,
    type: number,
    filter: number,
  ): Target {
    const gl = this.gl
    const tex = gl.createTexture()
    gl.bindTexture(gl.TEXTURE_2D, tex)
    gl.texImage2D(gl.TEXTURE_2D, 0, internal, w, h, 0, format, type, null)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, filter)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE)
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE)
    const fbo = gl.createFramebuffer()
    gl.bindFramebuffer(gl.FRAMEBUFFER, fbo)
    const attach = format === gl.DEPTH_COMPONENT ? gl.DEPTH_ATTACHMENT : gl.COLOR_ATTACHMENT0
    gl.framebufferTexture2D(gl.FRAMEBUFFER, attach, gl.TEXTURE_2D, tex, 0)
    if (gl.checkFramebufferStatus(gl.FRAMEBUFFER) !== gl.FRAMEBUFFER_COMPLETE) {
      gl.deleteFramebuffer(fbo)
      gl.deleteTexture(tex)
      throw new Error('render target incomplete')
    }
    return { tex, fbo, w, h }
  }

  private deleteTargets() {
    const gl = this.gl
    const t = this.targets
    if (!t) return
    for (const target of [...Object.values(t.post ?? {}), ...(t.resolve ? [t.resolve] : [])]) {
      gl.deleteTexture(target.tex)
      gl.deleteFramebuffer(target.fbo)
    }
    gl.deleteFramebuffer(t.msFbo)
    gl.deleteRenderbuffer(t.msColor)
    gl.deleteRenderbuffer(t.msDepth)
    this.targets = null
  }

  private ensureTargets(w: number, h: number): Targets {
    const gl = this.gl
    if (this.targets && this.targets.w === w && this.targets.h === h) return this.targets
    this.deleteTargets()
    const samples = Math.min(4, gl.getParameter(gl.MAX_SAMPLES) as number)
    const msFbo = gl.createFramebuffer()
    gl.bindFramebuffer(gl.FRAMEBUFFER, msFbo)
    const msColor = gl.createRenderbuffer()
    gl.bindRenderbuffer(gl.RENDERBUFFER, msColor)
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, this.hdr ? gl.RGBA16F : gl.RGBA8, w, h)
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, msColor)
    const msDepth = gl.createRenderbuffer()
    gl.bindRenderbuffer(gl.RENDERBUFFER, msDepth)
    gl.renderbufferStorageMultisample(gl.RENDERBUFFER, samples, gl.DEPTH_COMPONENT24, w, h)
    gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.DEPTH_ATTACHMENT, gl.RENDERBUFFER, msDepth)
    let post: Targets['post'] = null
    if (this.hdr) {
      const half = (n: number, s: number) => Math.max(1, n >> s)
      const color = (tw: number, th: number, internal: number, format: number) =>
        this.makeTarget(tw, th, internal, format, gl.HALF_FLOAT, gl.LINEAR)
      post = {
        scene: color(w, h, gl.RGBA16F, gl.RGBA),
        depth: this.makeTarget(w, h, gl.DEPTH_COMPONENT24, gl.DEPTH_COMPONENT, gl.UNSIGNED_INT, gl.NEAREST),
        ao: color(half(w, 1), half(h, 1), gl.RG16F, gl.RG),
        aoTmp: color(half(w, 1), half(h, 1), gl.RG16F, gl.RG),
        bA: color(half(w, 2), half(h, 2), gl.RGBA16F, gl.RGBA),
        bAt: color(half(w, 2), half(h, 2), gl.RGBA16F, gl.RGBA),
        bB: color(half(w, 3), half(h, 3), gl.RGBA16F, gl.RGBA),
        bBt: color(half(w, 3), half(h, 3), gl.RGBA16F, gl.RGBA),
      }
    }
    const resolve = this.hdr ? null : this.makeTarget(w, h, gl.RGBA8, gl.RGBA, gl.UNSIGNED_BYTE, gl.NEAREST)
    this.targets = { w, h, msFbo, msColor, msDepth, post, resolve }
    gl.bindFramebuffer(gl.FRAMEBUFFER, msFbo)
    const complete = gl.checkFramebufferStatus(gl.FRAMEBUFFER) === gl.FRAMEBUFFER_COMPLETE
    gl.bindFramebuffer(gl.FRAMEBUFFER, null)
    if (!complete) {
      this.deleteTargets()
      throw new Error('scene framebuffer incomplete')
    }
    return this.targets
  }

  draw(camera: SpringCamera, lighting: Lighting, time: number, shadowExtent: number) {
    const gl = this.gl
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

    gl.bindFramebuffer(gl.FRAMEBUFFER, this.shadowFBO)
    gl.viewport(0, 0, this.shadowSize, this.shadowSize)
    gl.enable(gl.DEPTH_TEST)
    gl.depthMask(true)
    gl.enable(gl.CULL_FACE)
    gl.cullFace(gl.BACK)
    gl.clear(gl.DEPTH_BUFFER_BIT)
    this.bindProgram(this.shadowProg)
    gl.uniformMatrix4fv(this.sLoc.uLightVP, false, lightVP)
    let lastVao: WebGLVertexArrayObject | null = null
    for (const item of this.opaque) {
      if (!item.castShadow) continue
      const mesh = this.meshes.get(item.mesh)
      if (!mesh) continue
      if (mesh.vao !== lastVao) {
        gl.bindVertexArray(mesh.vao)
        lastVao = mesh.vao
      }
      gl.uniformMatrix4fv(this.sLoc.uModel, false, item.model)
      gl.drawElements(gl.TRIANGLES, mesh.count, mesh.indexType, 0)
    }

    const targets = this.ensureTargets(width, height)
    gl.bindFramebuffer(gl.FRAMEBUFFER, targets.msFbo)
    gl.viewport(0, 0, width, height)
    const [bgR, bgG, bgB] = lighting.background
    const bgLin = lighting.background.map((v) => invAcesScalar(v ** 2.2) / EXPOSURE)
    if (this.hdr) gl.clearColor(bgLin[0] ?? 0, bgLin[1] ?? 0, bgLin[2] ?? 0, 1)
    else gl.clearColor(bgR, bgG, bgB, 1)
    gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT)

    const m = this.mLoc
    this.bindProgram(this.mainProg)
    gl.uniformMatrix4fv(m.uVP, false, camera.vp)
    gl.uniformMatrix4fv(m.uLightVP, false, lightVP)
    gl.uniform3fv(m.uCamPos, camera.eye)
    gl.uniform3fv(m.uCamTarget, center)
    gl.uniform3f(m.uLightDir, lx, ly, lz)
    gl.uniform3f(m.uBgColor, bgR, bgG, bgB)
    gl.uniform1f(m.uNight, night)
    gl.uniform1f(m.uGolden, 0)
    gl.uniform1f(m.uDawn, 0)
    gl.uniform1f(m.uDusk, 0)
    gl.uniform1f(m.uSunSide, 1)
    gl.uniform1f(m.uRimBoost, 1)
    gl.uniform3fv(m.uKeyRadiance, KEY_RADIANCE)
    gl.uniform1f(m.uShadowSoft, 1.15)
    gl.uniform1f(m.uTime, time)
    gl.uniform1f(m.uFogRange, Math.max(68, camera.dist * 3.8))
    gl.uniform1f(m.uExposure, EXPOSURE)
    gl.activeTexture(gl.TEXTURE0)
    gl.bindTexture(gl.TEXTURE_2D, this.shadowTex)
    gl.uniform1i(m.uShadowMap, 0)
    gl.disable(gl.BLEND)
    gl.depthMask(true)
    lastVao = null
    const draw = (item: DrawItem) => {
      const mesh = this.meshes.get(item.mesh)
      if (!mesh) return
      if (mesh.vao !== lastVao) {
        gl.bindVertexArray(mesh.vao)
        lastVao = mesh.vao
      }
      gl.uniformMatrix4fv(m.uModel, false, item.model)
      gl.uniform3fv(m.uBaseColor, item.color as number[])
      gl.uniform3fv(m.uEmissive, item.emissive as number[])
      gl.uniform1i(m.uMatType, item.matType)
      gl.uniform1f(m.uAlpha, item.alpha)
      gl.uniform1f(m.uExtra, item.extra)
      gl.drawElements(gl.TRIANGLES, mesh.count, mesh.indexType, 0)
    }
    for (const item of this.opaque) draw(item)
    if (this.transparent.length > 0) {
      const [ex, ey, ez] = camera.eye
      const d2 = (mm: Mat4) =>
        ((mm[12] ?? 0) - ex) ** 2 + ((mm[13] ?? 0) - ey) ** 2 + ((mm[14] ?? 0) - ez) ** 2
      this.transparent.sort((a, b) => d2(b.model) - d2(a.model))
      gl.enable(gl.BLEND)
      gl.blendFunc(gl.SRC_ALPHA, gl.ONE_MINUS_SRC_ALPHA)
      gl.depthMask(false)
      gl.disable(gl.CULL_FACE)
      for (const item of this.transparent) draw(item)
      gl.depthMask(true)
      gl.disable(gl.BLEND)
      gl.enable(gl.CULL_FACE)
    }

    if (targets.post && this.post)
      this.postProcess(camera, targets.post, this.post, width, height, time, night)
    else if (targets.resolve) {
      const blit = (from: WebGLFramebuffer, to: WebGLFramebuffer | null) => {
        gl.bindFramebuffer(gl.READ_FRAMEBUFFER, from)
        gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, to)
        gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.NEAREST)
      }
      blit(targets.msFbo, targets.resolve.fbo)
      blit(targets.resolve.fbo, null)
      gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null)
    }
    gl.bindVertexArray(null)
  }

  private postProcess(
    camera: SpringCamera,
    t: NonNullable<Targets['post']>,
    P: NonNullable<CleanroomRenderer['post']>,
    width: number,
    height: number,
    time: number,
    night: number,
  ) {
    const gl = this.gl
    const targets = this.targets as Targets
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, targets.msFbo)
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, t.scene.fbo)
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.COLOR_BUFFER_BIT, gl.LINEAR)
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, t.depth.fbo)
    gl.blitFramebuffer(0, 0, width, height, 0, 0, width, height, gl.DEPTH_BUFFER_BIT, gl.NEAREST)
    gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null)
    gl.bindFramebuffer(gl.DRAW_FRAMEBUFFER, null)
    gl.disable(gl.DEPTH_TEST)
    gl.disable(gl.BLEND)
    gl.disable(gl.CULL_FACE)
    gl.depthMask(false)
    gl.bindVertexArray(this.emptyVao)

    const pass = <K extends string>(
      p: PostPass<K>,
      target: Target | null,
      w: number,
      h: number,
      setup: (l: Locations<K>) => void,
    ) => {
      gl.bindFramebuffer(gl.FRAMEBUFFER, target ? target.fbo : null)
      gl.viewport(0, 0, w, h)
      gl.useProgram(p.prog)
      setup(p.loc)
      gl.drawArrays(gl.TRIANGLES, 0, 3)
    }
    const bind = (unit: number, tex: WebGLTexture, loc: WebGLUniformLocation | null) => {
      gl.activeTexture(gl.TEXTURE0 + unit)
      gl.bindTexture(gl.TEXTURE_2D, tex)
      gl.uniform1i(loc, unit)
    }

    const invProj = mat4Invert(camera.proj) ?? mat4Identity()
    const projScale = t.ao.h / (2 * Math.tan((camera.fovDeg * Math.PI) / 360))
    const radius = Math.min(0.65, Math.max(0.18, camera.dist * 0.015))
    pass(P.ssao, t.ao, t.ao.w, t.ao.h, (l) => {
      bind(0, t.depth.tex, l.uDepth)
      gl.uniformMatrix4fv(l.uInvProj, false, invProj)
      gl.uniform2f(l.uRes, t.ao.w, t.ao.h)
      gl.uniform1f(l.uProjScale, projScale)
      gl.uniform1f(l.uRadius, radius)
      gl.uniform1f(l.uIntensity, 0.55)
      gl.uniform1f(l.uBias, radius * 0.12)
    })
    pass(P.aoBlur, t.aoTmp, t.ao.w, t.ao.h, (l) => {
      bind(0, t.ao.tex, l.uSrc)
      gl.uniform2f(l.uDir, 1 / t.ao.w, 0)
    })
    pass(P.aoBlur, t.ao, t.ao.w, t.ao.h, (l) => {
      bind(0, t.aoTmp.tex, l.uSrc)
      gl.uniform2f(l.uDir, 0, 1 / t.ao.h)
    })
    pass(P.bright, t.bA, t.bA.w, t.bA.h, (l) => {
      bind(0, t.scene.tex, l.uSrc)
      gl.uniform2f(l.uTexel, 1 / width, 1 / height)
      gl.uniform1f(l.uThreshold, 1.45)
    })
    const blur2 = (src: Target, tmp: Target) => {
      pass(P.blur, tmp, src.w, src.h, (l) => {
        bind(0, src.tex, l.uSrc)
        gl.uniform2f(l.uDir, 1 / src.w, 0)
      })
      pass(P.blur, src, src.w, src.h, (l) => {
        bind(0, tmp.tex, l.uSrc)
        gl.uniform2f(l.uDir, 0, 1 / src.h)
      })
    }
    blur2(t.bA, t.bAt)
    pass(P.blur, t.bB, t.bB.w, t.bB.h, (l) => {
      bind(0, t.bA.tex, l.uSrc)
      gl.uniform2f(l.uDir, 0.5 / t.bA.w, 0.5 / t.bA.h)
    })
    blur2(t.bB, t.bBt)
    blur2(t.bB, t.bBt)
    pass(P.composite, null, width, height, (l) => {
      bind(0, t.scene.tex, l.uScene)
      bind(1, t.ao.tex, l.uAO)
      bind(2, t.bA.tex, l.uBloomA)
      bind(3, t.bB.tex, l.uBloomB)
      gl.uniform1f(l.uAOStrength, 0.62 + night * 0.16)
      gl.uniform1f(l.uBloom, 0.28 + night * 0.22)
      gl.uniform1f(l.uTime, time)
      gl.uniform1f(l.uNight, night)
      gl.uniform1f(l.uExposure, EXPOSURE)
    })
    gl.depthMask(true)
    gl.enable(gl.DEPTH_TEST)
  }

  /** Frees every GPU object; the context itself is released by the controller. */
  dispose() {
    const gl = this.gl
    this.deleteTargets()
    for (const name of [...this.meshes.keys()]) this.deleteMesh(name)
    gl.deleteTexture(this.shadowTex)
    gl.deleteFramebuffer(this.shadowFBO)
    gl.deleteVertexArray(this.emptyVao)
    gl.deleteProgram(this.shadowProg)
    gl.deleteProgram(this.mainProg)
    for (const p of Object.values(this.post ?? {})) gl.deleteProgram(p.prog)
  }
}
