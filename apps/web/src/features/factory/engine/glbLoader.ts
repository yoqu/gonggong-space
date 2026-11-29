import type { MeshData } from './geometry'
import { type Mat4, mat4Identity, mat4Mul, type Vec3 } from './math'
import { MAT, type MatType } from './renderer'

/** Binary glTF 2.0 parser for the Blender-exported figurines (POSITION + NORMAL, rigged by node name). */

export const FIGURINE_KEYS = [
  'claude',
  'codex',
  'gemini',
  'codebuddy',
  'pi',
  'deepseek',
  'antigravity',
  'opencode',
  'qwen',
  'kimi',
  'goose',
  'copilot',
  'role-gong',
  'role-hammock',
  'role-braces',
  'role-focus',
  'role-steps',
  'role-blank',
  'role-no',
  'role-abacus',
  'role-invert',
  'role-sentry',
  'role-spring',
  'role-compass',
  'role-loop',
] as const
export type FigurineKey = (typeof FIGURINE_KEYS)[number]

// Bundled so the build emits them under assets/ with content-hashed names: deploys copy that directory, and a new
// export round refetches by itself.
const MODEL_URLS = import.meta.glob<string>('../models/*.glb', {
  query: '?url&no-inline',
  import: 'default',
  eager: true,
})

export const modelUrl = (key: FigurineKey) => MODEL_URLS[`../models/${key}.glb`]
const GLB_MAGIC = 0x46546c67
const CHUNK_JSON = 0x4e4f534a
const CHUNK_BIN = 0x004e4942

export type Slot = 'Body' | 'Arm_L' | 'Arm_R' | 'Leg_L' | 'Leg_R' | 'Accessory'
/** A figure's slot matrices go to the renderer in this order. */
export const FIGURE_SLOTS: readonly Slot[] = ['Body', 'Arm_L', 'Arm_R', 'Leg_L', 'Leg_R', 'Accessory']
/** Which opaque parts cast a shadow: all of them in close view, only the body shell from afar (lod low). */
export type ShadowClass = 'always' | 'high' | 'none'

export interface Box3 {
  minX: number
  minY: number
  minZ: number
  maxX: number
  maxY: number
  maxZ: number
}

export interface GlbMaterial {
  matType: MatType
  color: Vec3
  emissive: Vec3
  alpha: number
  isEyeOrGlow: boolean
  isPrimaryShell: boolean
}

export interface ParsedPart {
  slot: Slot
  worldMatrix: Mat4
  geometry: MeshData
  mat: GlbMaterial
}

export interface ParsedGlb {
  bounds: Box3
  slotPivots: Partial<Record<Slot, Vec3>>
  parts: ParsedPart[]
}

interface GltfAccessor {
  bufferView?: number
  byteOffset?: number
  componentType: number
  count: number
  type: string
  normalized?: boolean
}
interface GltfNode {
  name?: string
  mesh?: number
  children?: number[]
  matrix?: number[]
  translation?: Vec3
  rotation?: [number, number, number, number]
  scale?: Vec3
}
interface GltfMaterial {
  name?: string
  alphaMode?: string
  emissiveFactor?: Vec3
  pbrMetallicRoughness?: { baseColorFactor?: number[]; metallicFactor?: number; roughnessFactor?: number }
  extensions?: { KHR_materials_emissive_strength?: { emissiveStrength?: number } }
}
interface Gltf {
  scene?: number
  scenes?: { nodes?: number[] }[]
  nodes?: GltfNode[]
  meshes?: {
    primitives?: { attributes?: Record<string, number>; indices?: number; material?: number; mode?: number }[]
  }[]
  materials?: GltfMaterial[]
  accessors?: GltfAccessor[]
  bufferViews?: { byteOffset?: number; byteStride?: number }[]
}

const TYPE_COMPONENTS: Record<string, number> = {
  SCALAR: 1,
  VEC2: 2,
  VEC3: 3,
  VEC4: 4,
  MAT2: 4,
  MAT3: 9,
  MAT4: 16,
}
const COMP_BYTES: Record<number, number> = { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 }

const emptyBox = (): Box3 => ({
  minX: Number.POSITIVE_INFINITY,
  minY: Number.POSITIVE_INFINITY,
  minZ: Number.POSITIVE_INFINITY,
  maxX: Number.NEGATIVE_INFINITY,
  maxY: Number.NEGATIVE_INFINITY,
  maxZ: Number.NEGATIVE_INFINITY,
})

function expand(b: Box3, x: number, y: number, z: number) {
  b.minX = Math.min(b.minX, x)
  b.minY = Math.min(b.minY, y)
  b.minZ = Math.min(b.minZ, z)
  b.maxX = Math.max(b.maxX, x)
  b.maxY = Math.max(b.maxY, y)
  b.maxZ = Math.max(b.maxZ, z)
}

function nodeMatrix(node: GltfNode): Mat4 {
  if (node.matrix?.length === 16) return new Float32Array(node.matrix)
  const [tx, ty, tz] = node.translation ?? [0, 0, 0]
  const [x, y, z, w] = node.rotation ?? [0, 0, 0, 1]
  const [sx, sy, sz] = node.scale ?? [1, 1, 1]
  const x2 = x + x
  const y2 = y + y
  const z2 = z + z
  const xx = x * x2
  const xy = x * y2
  const xz = x * z2
  const yy = y * y2
  const yz = y * z2
  const zz = z * z2
  const wx = w * x2
  const wy = w * y2
  const wz = w * z2
  return new Float32Array([
    (1 - (yy + zz)) * sx,
    (xy + wz) * sx,
    (xz - wy) * sx,
    0,
    (xy - wz) * sy,
    (1 - (xx + zz)) * sy,
    (yz + wx) * sy,
    0,
    (xz + wy) * sz,
    (yz - wx) * sz,
    (1 - (xx + yy)) * sz,
    0,
    tx,
    ty,
    tz,
    1,
  ])
}

function readComponent(dv: DataView, offset: number, type: number, normalized: boolean) {
  switch (type) {
    case 5120:
      return normalized ? Math.max(-1, dv.getInt8(offset) / 127) : dv.getInt8(offset)
    case 5121:
      return normalized ? dv.getUint8(offset) / 255 : dv.getUint8(offset)
    case 5122:
      return normalized ? Math.max(-1, dv.getInt16(offset, true) / 32767) : dv.getInt16(offset, true)
    case 5123:
      return normalized ? dv.getUint16(offset, true) / 65535 : dv.getUint16(offset, true)
    case 5125:
      return dv.getUint32(offset, true)
    case 5126:
      return dv.getFloat32(offset, true)
    default:
      return 0
  }
}

function accessorView(gltf: Gltf, index: number) {
  const acc = gltf.accessors?.[index]
  if (!acc || acc.bufferView === undefined) return null
  const bv = gltf.bufferViews?.[acc.bufferView]
  if (!bv) return null
  return { acc, offset: (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0), stride: bv.byteStride }
}

function readFloats(gltf: Gltf, bin: Uint8Array, index: number): Float32Array | null {
  const view = accessorView(gltf, index)
  if (!view) return null
  const { acc, offset } = view
  const comps = TYPE_COMPONENTS[acc.type] ?? 1
  const size = COMP_BYTES[acc.componentType] ?? 4
  const stride = view.stride ?? comps * size
  if (acc.componentType === 5126 && stride === comps * 4 && (bin.byteOffset + offset) % 4 === 0)
    return new Float32Array(new Float32Array(bin.buffer, bin.byteOffset + offset, acc.count * comps))
  const out = new Float32Array(acc.count * comps)
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength)
  for (let i = 0; i < acc.count; i++)
    for (let c = 0; c < comps; c++)
      out[i * comps + c] = readComponent(
        dv,
        offset + i * stride + c * size,
        acc.componentType,
        !!acc.normalized,
      )
  return out
}

function readIndices(gltf: Gltf, bin: Uint8Array, index: number | undefined, vertexCount: number) {
  if (index === undefined) {
    const out = vertexCount > 65535 ? new Uint32Array(vertexCount) : new Uint16Array(vertexCount)
    for (let i = 0; i < vertexCount; i++) out[i] = i
    return out
  }
  const view = accessorView(gltf, index)
  if (!view) return new Uint16Array(0)
  const { acc, offset } = view
  const size = COMP_BYTES[acc.componentType] ?? 2
  const stride = view.stride ?? size
  const dv = new DataView(bin.buffer, bin.byteOffset, bin.byteLength)
  const wide = acc.componentType === 5125
  const out = wide ? new Uint32Array(acc.count) : new Uint16Array(acc.count)
  for (let i = 0; i < acc.count; i++)
    out[i] = readComponent(dv, offset + i * stride, acc.componentType, false)
  return out
}

function computeNormals(positions: Float32Array, indices: Uint16Array | Uint32Array) {
  const n = new Float32Array(positions.length)
  const p = (i: number) => positions[i] ?? 0
  for (let i = 0; i + 2 < indices.length; i += 3) {
    const i0 = (indices[i] ?? 0) * 3
    const i1 = (indices[i + 1] ?? 0) * 3
    const i2 = (indices[i + 2] ?? 0) * 3
    const ax = p(i1) - p(i0)
    const ay = p(i1 + 1) - p(i0 + 1)
    const az = p(i1 + 2) - p(i0 + 2)
    const bx = p(i2) - p(i0)
    const by = p(i2 + 1) - p(i0 + 1)
    const bz = p(i2 + 2) - p(i0 + 2)
    const face = [ay * bz - az * by, az * bx - ax * bz, ax * by - ay * bx] as const
    for (const v of [i0, i1, i2]) for (const c of [0, 1, 2] as const) n[v + c] = (n[v + c] ?? 0) + face[c]
  }
  for (let i = 0; i < n.length; i += 3) {
    const len = Math.hypot(n[i] ?? 0, n[i + 1] ?? 0, n[i + 2] ?? 0) || 1
    for (const c of [0, 1, 2]) n[i + c] = (n[i + c] ?? 0) / len
  }
  return n
}

function classifySlot(names: string[]): Slot {
  for (let i = names.length - 1; i >= 0; i--) {
    const n = (names[i] ?? '').toLowerCase()
    if (!n) continue
    if (/^arm_l|arm\.l|left_arm|_arm_l/.test(n)) return 'Arm_L'
    if (/^arm_r|arm\.r|right_arm|_arm_r/.test(n)) return 'Arm_R'
    if (/^leg_l|leg\.l|left_leg|leg_fl|leg_bl|_leg_l/.test(n)) return 'Leg_L'
    if (/^leg_r|leg\.r|right_leg|leg_fr|leg_br|_leg_r/.test(n)) return 'Leg_R'
    if (/^accessory|prop|halo|crown|hat|badge|wing|tail/.test(n)) return 'Accessory'
    if (/^body|torso|head|shell/.test(n)) return 'Body'
  }
  return 'Body'
}

const linearToSrgb = (c: number | undefined) => Math.max(0, Math.min(1, c ?? 0)) ** (1 / 2.2)
const luma = (c: Vec3) => c[0] * 0.299 + c[1] * 0.587 + c[2] * 0.114

/** Maps a Blender material (named Mat_Vinyl, Mat_Brass…) onto the renderer's material ids. */
export function mapBlenderMaterial(def: GltfMaterial | undefined): GlbMaterial {
  const name = def?.name ?? ''
  const pbr = def?.pbrMetallicRoughness ?? {}
  const bcf = pbr.baseColorFactor ?? [0.85, 0.85, 0.85, 1]
  const color: Vec3 = [linearToSrgb(bcf[0]), linearToSrgb(bcf[1]), linearToSrgb(bcf[2])]
  const rawAlpha = bcf[3] ?? 1
  const alphaMode = def?.alphaMode ?? 'OPAQUE'
  const alpha = alphaMode === 'BLEND' ? Math.min(0.96, rawAlpha) : rawAlpha < 0.99 ? rawAlpha : 1
  const metallic = pbr.metallicFactor ?? 0
  const roughness = pbr.roughnessFactor ?? 0.5
  const em = def?.emissiveFactor ?? [0, 0, 0]
  const strength = def?.extensions?.KHR_materials_emissive_strength?.emissiveStrength ?? 1
  let emissive: Vec3 = [em[0] * strength, em[1] * strength, em[2] * strength]
  const emMag = Math.hypot(...emissive)

  let matType: MatType = MAT.VINYL_MATTE
  if (/mat_lens/i.test(name)) matType = MAT.GLASS
  else if (/mat_vinyl|vinyl/i.test(name)) matType = MAT.VINYL_MATTE
  else if (/mat_ceramic|ceramic|porcelain|glaze/i.test(name)) matType = MAT.CERAMIC_GLAZE
  else if (/mat_crystal|crystal|glass/i.test(name)) matType = MAT.CRYSTAL_GLASS
  else if (/mat_brass|brass|gold|copper|bronze/i.test(name)) matType = MAT.BRUSHED_BRASS
  else if (/mat_aluminum|aluminum|alum|silver|chrome/i.test(name)) matType = MAT.ALUMINUM
  else if (/mat_titanium|titanium|gunmetal|steel/i.test(name)) matType = MAT.TITANIUM
  else if (/mat_obsidian|obsidian|eye|visor|screen/i.test(name)) matType = MAT.OBSIDIAN
  else if (/mat_emissive|emissive|glow|led|neon/i.test(name)) matType = MAT.EMISSIVE
  else if (emMag > 0.15) matType = MAT.EMISSIVE
  else if (alphaMode === 'BLEND' || alpha < 0.98) matType = MAT.CRYSTAL_GLASS
  else if (metallic >= 0.7) {
    const warm = color[0] > color[2] + 0.12
    matType = warm ? MAT.BRUSHED_BRASS : luma(color) < 0.36 ? MAT.TITANIUM : MAT.ALUMINUM
  } else if (roughness <= 0.18) matType = luma(color) < 0.12 ? MAT.OBSIDIAN : MAT.CERAMIC_GLAZE

  // Blender exports a unit emissiveFactor for Mat_Emissive: derive the glow from the base color instead.
  if (matType === MAT.EMISSIVE && emMag < 0.05) emissive = color.map((c) => c ** 2.2 * 1.85) as Vec3

  const isEyeOrGlow = matType === MAT.OBSIDIAN || matType === MAT.EMISSIVE || matType === MAT.GLASS
  const isHardware = matType === MAT.TITANIUM || matType === MAT.ALUMINUM
  const isDetailAccent = /blush|face|belly|sole|pin|catchlight/i.test(name)
  return {
    matType,
    color,
    emissive,
    alpha: matType === MAT.CRYSTAL_GLASS && alpha >= 0.99 ? 0.86 : alpha,
    isEyeOrGlow,
    isPrimaryShell: !isEyeOrGlow && !isHardware && !isDetailAccent,
  }
}

/** Parses a .glb into world-space parts grouped by animation slot, with a joint pivot per slot. */
export function parseGLB(buffer: ArrayBuffer): ParsedGlb {
  if (buffer.byteLength < 20) throw new Error('Invalid GLB: buffer too small')
  const dv = new DataView(buffer)
  if (dv.getUint32(0, true) !== GLB_MAGIC || dv.getUint32(4, true) !== 2)
    throw new Error('Invalid GLB header')
  const limit = Math.min(dv.getUint32(8, true), buffer.byteLength)
  let offset = 12
  let gltf: Gltf | null = null
  let bin = new Uint8Array(0)
  while (offset + 8 <= limit) {
    const len = dv.getUint32(offset, true)
    const type = dv.getUint32(offset + 4, true)
    const start = offset + 8
    const end = Math.min(limit, start + len)
    if (type === CHUNK_JSON)
      gltf = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, start, end - start)))
    else if (type === CHUNK_BIN) bin = new Uint8Array(buffer, start, end - start)
    offset = start + len
  }
  if (!gltf) throw new Error('Invalid GLB: missing JSON chunk')
  const doc = gltf
  const nodes = doc.nodes ?? []
  const roots = doc.scenes?.[doc.scene ?? 0]?.nodes ?? (nodes.length ? [0] : [])
  const parts: ParsedPart[] = []
  const bounds = emptyBox()
  const slotBounds: Partial<Record<Slot, Box3>> = {}
  const slotOrigins: Partial<Record<Slot, Vec3>> = {}

  const visit = (index: number, parent: Mat4, chain: string[]) => {
    const node = nodes[index]
    if (!node) return
    const world = mat4Mul(parent, nodeMatrix(node))
    const names = node.name ? [...chain, node.name] : chain
    const slot = classifySlot(names)
    // A node named after its slot is the joint itself: its origin is the pivot.
    if (!slotOrigins[slot] && node.name && classifySlot([node.name]) === slot) {
      const o: Vec3 = [world[12] ?? 0, world[13] ?? 0, world[14] ?? 0]
      if (Math.hypot(...o) > 0.04) slotOrigins[slot] = o
    }
    for (const prim of node.mesh === undefined ? [] : (doc.meshes?.[node.mesh]?.primitives ?? [])) {
      if (prim.mode !== undefined && prim.mode !== 4) continue
      const posIndex = prim.attributes?.POSITION
      if (posIndex === undefined) continue
      const positions = readFloats(doc, bin, posIndex)
      if (!positions || positions.length < 9) continue
      const indices = readIndices(doc, bin, prim.indices, positions.length / 3)
      if (indices.length < 3) continue
      const nrmIndex = prim.attributes?.NORMAL
      let normals = nrmIndex === undefined ? null : readFloats(doc, bin, nrmIndex)
      if (!normals || normals.length !== positions.length) normals = computeNormals(positions, indices)
      const sb = slotBounds[slot] ?? emptyBox()
      slotBounds[slot] = sb
      const W = world
      for (let i = 0; i < positions.length; i += 3) {
        const x = positions[i] ?? 0
        const y = positions[i + 1] ?? 0
        const z = positions[i + 2] ?? 0
        const wx = (W[0] ?? 0) * x + (W[4] ?? 0) * y + (W[8] ?? 0) * z + (W[12] ?? 0)
        const wy = (W[1] ?? 0) * x + (W[5] ?? 0) * y + (W[9] ?? 0) * z + (W[13] ?? 0)
        const wz = (W[2] ?? 0) * x + (W[6] ?? 0) * y + (W[10] ?? 0) * z + (W[14] ?? 0)
        expand(bounds, wx, wy, wz)
        expand(sb, wx, wy, wz)
      }
      const mat = mapBlenderMaterial(prim.material === undefined ? undefined : doc.materials?.[prim.material])
      parts.push({ slot, worldMatrix: world, geometry: { positions, normals, indices }, mat })
    }
    for (const child of node.children ?? []) visit(child, world, names)
  }
  for (const r of roots) visit(r, mat4Identity(), [])

  const slotPivots: Partial<Record<Slot, Vec3>> = {}
  for (const [slot, b] of Object.entries(slotBounds) as [Slot, Box3][]) {
    const cx = (b.minX + b.maxX) * 0.5
    const cz = (b.minZ + b.maxZ) * 0.5
    const h = Math.max(0.01, b.maxY - b.minY)
    slotPivots[slot] =
      slotOrigins[slot] ??
      (slot === 'Arm_L'
        ? [b.maxX, b.maxY - h * 0.16, cz]
        : slot === 'Arm_R'
          ? [b.minX, b.maxY - h * 0.16, cz]
          : slot === 'Leg_L' || slot === 'Leg_R'
            ? [cx, b.maxY - h * 0.1, cz]
            : slot === 'Body'
              ? [cx, b.minY + h * 0.35, cz]
              : [cx, (b.minY + b.maxY) * 0.5, cz])
  }
  return {
    bounds: Number.isFinite(bounds.minY)
      ? bounds
      : { minX: -0.4, minY: 0, minZ: -0.4, maxX: 0.4, maxY: 1, maxZ: 0.4 },
    slotPivots,
    parts,
  }
}

export interface GlbModel {
  bounds: Box3
  slotPivots: Partial<Record<Slot, Vec3>>
  /** The opaque parts as one mesh per shadow class, drawn with the figure's slot matrices. */
  bodies: { mesh: string; cast: ShadowClass }[]
  /** See-through parts, one mesh per slot and material (they are sorted with the scene's other glass). */
  parts: { mesh: string; slot: Slot; mat: GlbMaterial }[]
}

type Merged = ReturnType<typeof mergeParts>[number]

const shadowClass = ({ slot, mat }: Merged): ShadowClass =>
  mat.matType === MAT.EMISSIVE ? 'none' : slot === 'Body' && !mat.isEyeOrGlow ? 'always' : 'high'

/**
 * A figure's opaque parts joined per shadow class, each vertex carrying its slot and material: every figure of a
 * model then draws in one instanced call per class whatever its pose. See-through parts stay apart.
 */
export function batchFigure(merged: Merged[]) {
  const groups = new Map<ShadowClass, Merged[]>()
  const parts: Merged[] = []
  for (const m of merged) {
    if (m.mat.alpha < 0.99) parts.push(m)
    else groups.set(shadowClass(m), [...(groups.get(shadowClass(m)) ?? []), m])
  }
  const bodies = [...groups].map(([cast, group]) => {
    const verts = group.reduce((n, g) => n + g.geometry.positions.length / 3, 0)
    const tris = group.reduce((n, g) => n + g.geometry.indices.length, 0)
    const geo = {
      positions: new Float32Array(verts * 3),
      normals: new Float32Array(verts * 3),
      locals: new Float32Array(verts * 3),
      indices: verts > 65535 ? new Uint32Array(tris) : new Uint16Array(tris),
    }
    const figure = {
      slots: new Float32Array(verts),
      colors: new Float32Array(verts * 3),
      emissive: new Float32Array(verts * 3),
      mats: new Float32Array(verts),
    }
    let v = 0
    let t = 0
    for (const { slot, mat, geometry: g } of group) {
      const n = g.positions.length / 3
      geo.positions.set(g.positions, v * 3)
      geo.normals.set(g.normals, v * 3)
      geo.locals.set(g.locals ?? g.positions, v * 3)
      for (const idx of g.indices) geo.indices[t++] = idx + v
      figure.slots.fill(FIGURE_SLOTS.indexOf(slot), v, v + n)
      figure.mats.fill(mat.matType, v, v + n)
      for (let i = v; i < v + n; i++) {
        figure.colors.set(mat.color, i * 3)
        figure.emissive.set(mat.emissive, i * 3)
      }
      v += n
    }
    return { cast, geometry: { ...geo, figure } }
  })
  return { bodies, parts }
}

/**
 * Parts sharing a slot and a material become one mesh (one draw instead of one per part), their vertices baked
 * through the part's matrix. `locals` keeps each part's own coordinates, which the material patterns follow.
 */
export function mergeParts(parts: ParsedPart[]): { slot: Slot; mat: GlbMaterial; geometry: MeshData }[] {
  const groups = new Map<string, ParsedPart[]>()
  for (const part of parts) {
    const key = JSON.stringify([part.slot, part.mat])
    groups.set(key, [...(groups.get(key) ?? []), part])
  }
  return [...groups.values()].map((group) => {
    const verts = group.reduce((n, p) => n + p.geometry.positions.length / 3, 0)
    const tris = group.reduce((n, p) => n + p.geometry.indices.length, 0)
    const positions = new Float32Array(verts * 3)
    const normals = new Float32Array(verts * 3)
    const locals = new Float32Array(verts * 3)
    const indices = verts > 65535 ? new Uint32Array(tris) : new Uint16Array(tris)
    let v = 0
    let t = 0
    for (const { worldMatrix: W, geometry: g } of group) {
      const m = (i: number) => W[i] ?? 0
      for (let i = 0; i < g.positions.length; i += 3) {
        const [x, y, z] = [g.positions[i] ?? 0, g.positions[i + 1] ?? 0, g.positions[i + 2] ?? 0]
        const [nx, ny, nz] = [g.normals[i] ?? 0, g.normals[i + 1] ?? 0, g.normals[i + 2] ?? 0]
        const o = v * 3 + i
        positions[o] = m(0) * x + m(4) * y + m(8) * z + m(12)
        positions[o + 1] = m(1) * x + m(5) * y + m(9) * z + m(13)
        positions[o + 2] = m(2) * x + m(6) * y + m(10) * z + m(14)
        // The shader takes mat3(model) * normal like the part matrix would, and normalizes once at the end.
        normals[o] = m(0) * nx + m(4) * ny + m(8) * nz
        normals[o + 1] = m(1) * nx + m(5) * ny + m(9) * nz
        normals[o + 2] = m(2) * nx + m(6) * ny + m(10) * nz
      }
      locals.set(g.locals ?? g.positions, v * 3)
      for (const idx of g.indices) indices[t++] = idx + v
      v += g.positions.length / 3
    }
    const first = group[0] as ParsedPart
    return { slot: first.slot, mat: first.mat, geometry: { positions, normals, indices, locals } }
  })
}

/** Parsed models outlive a page visit: coming back to /factory doesn't download them again. */
const parsed = new Map<FigurineKey, Promise<ParsedGlb | null>>()

function fetchModel(key: FigurineKey) {
  let p = parsed.get(key)
  if (!p) {
    p = fetch(modelUrl(key) ?? '')
      .then((res) => (res.ok ? res.arrayBuffer() : Promise.reject(new Error(`HTTP ${res.status}`))))
      .then(parseGLB)
      .catch((err: Error) => {
        console.warn(`figurine ${key} failed to load:`, err)
        return null
      })
    parsed.set(key, p)
  }
  return p
}

/** Per-renderer figurine meshes, fetched on first use; a figurine shows from the frame after it arrives. */
export class GlbLibrary {
  private readonly ready = new Map<FigurineKey, GlbModel>()
  private readonly requested = new Set<FigurineKey>()
  private disposed = false

  constructor(private readonly upload: (name: string, geo: MeshData) => void) {}

  get(key: FigurineKey): GlbModel | null {
    const model = this.ready.get(key)
    if (model) return model
    if (!this.requested.has(key)) {
      this.requested.add(key)
      fetchModel(key).then((data) => {
        if (!data || this.disposed) return
        this.ready.set(key, {
          bounds: data.bounds,
          slotPivots: data.slotPivots,
          ...((batch) => ({
            bodies: batch.bodies.map((body) => {
              const mesh = `glb:${key}:${body.cast}`
              this.upload(mesh, body.geometry)
              return { mesh, cast: body.cast }
            }),
            parts: batch.parts.map((part, i) => {
              const mesh = `glb:${key}:${i}`
              this.upload(mesh, part.geometry)
              return { mesh, slot: part.slot, mat: part.mat }
            }),
          }))(batchFigure(mergeParts(data.parts))),
        })
      })
    }
    return null
  }

  dispose() {
    this.disposed = true
  }
}
