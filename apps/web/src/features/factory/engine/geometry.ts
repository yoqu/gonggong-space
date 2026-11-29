import type { Vec3 } from './math'

/** Indexed triangle mesh as uploaded to the GPU. */
export interface MeshData {
  positions: Float32Array
  normals: Float32Array
  indices: Uint16Array | Uint32Array
  /** Positions the material patterns follow (`vLocalPos`) when they differ from `positions`. */
  locals?: Float32Array
  /** A batched figure: each vertex's slot (index into FIGURE_SLOTS) and material. */
  figure?: { slots: Float32Array; colors: Float32Array; emissive: Float32Array; mats: Float32Array }
}

type FaceMap = (u: number, v: number, w: number) => [number, number, number, number, number, number]

const mesh = (positions: number[], normals: number[], indices: number[]): MeshData => ({
  positions: new Float32Array(positions),
  normals: new Float32Array(normals),
  indices: new Uint16Array(indices),
})

export function createChamferBox(wx = 1, wy = 1, wz = 1, bevel = 0.04): MeshData {
  const hx = wx * 0.5
  const hy = wy * 0.5
  const hz = wz * 0.5
  const b = Math.min(bevel, hx * 0.45, hy * 0.45, hz * 0.45)

  const positions: number[] = []
  const normals: number[] = []
  const indices: number[] = []

  const coords = (h: number) => (b > 0.001 ? [-h, -(h - b), h - b, h] : [-h, h])
  const xs = coords(hx)
  const ys = coords(hy)
  const zs = coords(hz)
  const nGrid = xs.length

  function evalVertex(x: number, y: number, z: number) {
    if (b <= 0.001) return { px: x, py: y, pz: z, nx: 0, ny: 1, nz: 0 }
    const cx = Math.max(-(hx - b), Math.min(hx - b, x))
    const cy = Math.max(-(hy - b), Math.min(hy - b, y))
    const cz = Math.max(-(hz - b), Math.min(hz - b, z))
    let dx = x - cx
    let dy = y - cy
    let dz = z - cz
    const len = Math.hypot(dx, dy, dz)
    if (len < 1e-6) return { px: x, py: y, pz: z, nx: 0, ny: 1, nz: 0 }
    dx /= len
    dy /= len
    dz /= len
    return {
      px: cx + dx * b,
      py: cy + dy * b,
      pz: cz + dz * b,
      nx: dx,
      ny: dy,
      nz: dz,
    }
  }

  function buildFace(uArr: number[], vArr: number[], fixedVal: number, mapFn: FaceMap, flip: boolean) {
    const base = positions.length / 3
    for (let j = 0; j < vArr.length; j++) {
      for (let i = 0; i < uArr.length; i++) {
        const [rx, ry, rz, fnx, fny, fnz] = mapFn(uArr[i] as number, vArr[j] as number, fixedVal)
        const v = b > 0.001 ? evalVertex(rx, ry, rz) : { px: rx, py: ry, pz: rz, nx: fnx, ny: fny, nz: fnz }
        positions.push(v.px, v.py, v.pz)
        normals.push(v.nx, v.ny, v.nz)
      }
    }
    for (let j = 0; j < vArr.length - 1; j++) {
      for (let i = 0; i < uArr.length - 1; i++) {
        const a = base + j * nGrid + i
        const c = a + 1
        const d = a + nGrid
        const e = d + 1
        if (!flip) {
          indices.push(a, c, e, a, e, d)
        } else {
          indices.push(a, e, c, a, d, e)
        }
      }
    }
  }

  // +Z, -Z
  buildFace(xs, ys, hz, (u, v, w) => [u, v, w, 0, 0, 1], false)
  buildFace(xs, ys, -hz, (u, v, w) => [u, v, w, 0, 0, -1], true)
  // +X, -X
  buildFace(zs, ys, hx, (u, v, w) => [w, v, u, 1, 0, 0], true)
  buildFace(zs, ys, -hx, (u, v, w) => [w, v, u, -1, 0, 0], false)
  // +Y, -Y
  buildFace(xs, zs, hy, (u, v, w) => [u, w, v, 0, 1, 0], true)
  buildFace(xs, zs, -hy, (u, v, w) => [u, w, v, 0, -1, 0], false)

  return mesh(positions, normals, indices)
}

export function createCylinder(rTop = 0.5, rBot = 0.5, height = 1, segs = 28): MeshData {
  const positions: number[] = []
  const normals: number[] = []
  const indices: number[] = []
  const hy = height * 0.5
  const slope = (rBot - rTop) / height
  const ny = slope / Math.hypot(1, slope)
  const nr = 1 / Math.hypot(1, slope)

  // Side wall
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI * 2
    const ca = Math.cos(a)
    const sa = Math.sin(a)
    positions.push(ca * rTop, hy, sa * rTop)
    normals.push(ca * nr, ny, sa * nr)
    positions.push(ca * rBot, -hy, sa * rBot)
    normals.push(ca * nr, ny, sa * nr)
  }
  for (let i = 0; i < segs; i++) {
    const k = i * 2
    indices.push(k, k + 1, k + 3, k, k + 3, k + 2)
  }

  // Top cap
  const topCenter = positions.length / 3
  positions.push(0, hy, 0)
  normals.push(0, 1, 0)
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI * 2
    positions.push(Math.cos(a) * rTop, hy, Math.sin(a) * rTop)
    normals.push(0, 1, 0)
  }
  for (let i = 0; i < segs; i++) {
    indices.push(topCenter, topCenter + 1 + i + 1, topCenter + 1 + i)
  }

  // Bottom cap
  const botCenter = positions.length / 3
  positions.push(0, -hy, 0)
  normals.push(0, -1, 0)
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI * 2
    positions.push(Math.cos(a) * rBot, -hy, Math.sin(a) * rBot)
    normals.push(0, -1, 0)
  }
  for (let i = 0; i < segs; i++) {
    indices.push(botCenter, botCenter + 1 + i, botCenter + 1 + i + 1)
  }

  return mesh(positions, normals, indices)
}

/**
 * Horizontal quad facing +Y, ideal for seamless infinite floor plane.
 */
export function createPlane(w = 1, d = 1): MeshData {
  const hw = w * 0.5
  const hd = d * 0.5
  return {
    positions: new Float32Array([-hw, 0, -hd, hw, 0, -hd, hw, 0, hd, -hw, 0, hd]),
    normals: new Float32Array([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0]),
    indices: new Uint16Array([0, 2, 1, 0, 3, 2]),
  }
}

/**
 * Horizontal torus lying in the XZ plane (around Y axis).
 * Used for owner halos, thinking rings, recharge mats, and mug handles.
 */
export function createTorus(majorR = 0.5, minorR = 0.06, segs = 28, tubeSegs = 10): MeshData {
  const positions: number[] = []
  const normals: number[] = []
  const indices: number[] = []

  for (let i = 0; i <= segs; i++) {
    const u = (i / segs) * Math.PI * 2
    const cu = Math.cos(u)
    const su = Math.sin(u)
    for (let j = 0; j <= tubeSegs; j++) {
      const v = (j / tubeSegs) * Math.PI * 2
      const cv = Math.cos(v)
      const sv = Math.sin(v)
      const r = majorR + minorR * cv
      positions.push(r * cu, minorR * sv, r * su)
      normals.push(cv * cu, sv, cv * su)
    }
  }

  const ring = tubeSegs + 1
  for (let i = 0; i < segs; i++) {
    for (let j = 0; j < tubeSegs; j++) {
      const a = i * ring + j
      const b = (i + 1) * ring + j
      const c = (i + 1) * ring + (j + 1)
      const d = i * ring + (j + 1)
      indices.push(a, b, c, a, c, d)
    }
  }

  return mesh(positions, normals, indices)
}

/**
 * UV sphere for steam puffs, bonsai foliage clusters, beacons, and motes.
 */
export function createSphere(radius = 0.5, latSegs = 10, lonSegs = 16): MeshData {
  const positions: number[] = []
  const normals: number[] = []
  const indices: number[] = []

  for (let lat = 0; lat <= latSegs; lat++) {
    const theta = (lat / latSegs) * Math.PI
    const st = Math.sin(theta)
    const ct = Math.cos(theta)
    for (let lon = 0; lon <= lonSegs; lon++) {
      const phi = (lon / lonSegs) * Math.PI * 2
      const nx = st * Math.cos(phi)
      const ny = ct
      const nz = st * Math.sin(phi)
      positions.push(nx * radius, ny * radius, nz * radius)
      normals.push(nx, ny, nz)
    }
  }

  const stride = lonSegs + 1
  for (let lat = 0; lat < latSegs; lat++) {
    for (let lon = 0; lon < lonSegs; lon++) {
      const a = lat * stride + lon
      const b = a + stride
      indices.push(a, b, a + 1, b, b + 1, a + 1)
    }
  }

  return mesh(positions, normals, indices)
}

/**
 * Crisp faceted octahedron for spark particles, confetti, and holographic pips.
 */
export function createOctahedron(radius = 0.5): MeshData {
  const r = radius
  const verts: Vec3[] = [
    [0, r, 0],
    [r, 0, 0],
    [0, 0, r],
    [-r, 0, 0],
    [0, 0, -r],
    [0, -r, 0],
  ]
  const faces: Vec3[] = [
    [0, 2, 1],
    [0, 3, 2],
    [0, 4, 3],
    [0, 1, 4],
    [5, 1, 2],
    [5, 2, 3],
    [5, 3, 4],
    [5, 4, 1],
  ]
  const positions: number[] = []
  const normals: number[] = []
  const indices: number[] = []

  faces.forEach((f, idx) => {
    const [a, b, c] = f.map((i) => verts[i] as Vec3) as [Vec3, Vec3, Vec3]
    const ux = b[0] - a[0],
      uy = b[1] - a[1],
      uz = b[2] - a[2]
    const vx = c[0] - a[0],
      vy = c[1] - a[1],
      vz = c[2] - a[2]
    let nx = uy * vz - uz * vy
    let ny = uz * vx - ux * vz
    let nz = ux * vy - uy * vx
    const len = Math.hypot(nx, ny, nz) || 1
    nx /= len
    ny /= len
    nz /= len
    const base = idx * 3
    for (const p of [a, b, c]) {
      positions.push(p[0], p[1], p[2])
      normals.push(nx, ny, nz)
    }
    indices.push(base, base + 1, base + 2)
  })

  return mesh(positions, normals, indices)
}

/**
 * Architectural fluted/ribbed tapered planter pot (unit height centered at Y=0).
 */
export function createTaperedPot(
  rTop = 0.5,
  rBot = 0.38,
  height = 1,
  segs = 36,
  ribs = 18,
  ribAmp = 0.022,
): MeshData {
  const positions: number[] = []
  const normals: number[] = []
  const indices: number[] = []
  const hy = height * 0.5
  const rings = 5

  for (let r = 0; r <= rings; r++) {
    const v = r / rings
    const y = -hy + v * height
    // Slight subtle lip flare near top rim
    const lip = v > 0.88 ? 0.018 * ((v - 0.88) / 0.12) : 0
    const baseR = rBot + (rTop - rBot) * v + lip
    const ribFade = Math.sin(v * Math.PI) // smooth out at very top/bottom rims
    for (let i = 0; i <= segs; i++) {
      const a = (i / segs) * Math.PI * 2
      const flute = Math.cos(a * ribs) * ribAmp * ribFade
      const rad = baseR + flute
      const dRadDa = -Math.sin(a * ribs) * ribs * ribAmp * ribFade
      const ca = Math.cos(a)
      const sa = Math.sin(a)
      positions.push(ca * rad, y, sa * rad)
      // Approximate normal incorporating rib tangent & taper slope
      const tx = -sa * rad + ca * dRadDa
      const tz = ca * rad + sa * dRadDa
      const slopeY = (rBot - rTop) / height
      const nx = tz
      const ny = slopeY * Math.hypot(tx, tz)
      const nz = -tx
      const len = Math.hypot(nx, ny, nz) || 1
      normals.push(nx / len, ny / len, nz / len)
    }
  }

  const stride = segs + 1
  for (let r = 0; r < rings; r++) {
    for (let i = 0; i < segs; i++) {
      const a = r * stride + i
      const b = a + stride
      indices.push(a, a + 1, b + 1, a, b + 1, b)
    }
  }

  // Top cap
  const topCenter = positions.length / 3
  positions.push(0, hy, 0)
  normals.push(0, 1, 0)
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI * 2
    positions.push(Math.cos(a) * (rTop + 0.018), hy, Math.sin(a) * (rTop + 0.018))
    normals.push(0, 1, 0)
  }
  for (let i = 0; i < segs; i++) {
    indices.push(topCenter, topCenter + 1 + i + 1, topCenter + 1 + i)
  }

  // Bottom cap
  const botCenter = positions.length / 3
  positions.push(0, -hy, 0)
  normals.push(0, -1, 0)
  for (let i = 0; i <= segs; i++) {
    const a = (i / segs) * Math.PI * 2
    positions.push(Math.cos(a) * rBot, -hy, Math.sin(a) * rBot)
    normals.push(0, -1, 0)
  }
  for (let i = 0; i < segs; i++) {
    indices.push(botCenter, botCenter + 1 + i, botCenter + 1 + i + 1)
  }

  return mesh(positions, normals, indices)
}

/**
 * Gracefully arched botanical leaf blade / frond extending along +Z from origin (0,0,0),
 * with subtle central midrib V-fold and double-sided faces so it reads from every angle.
 */
export function createLeafBlade(width = 0.34, length = 0.78, arch = 0.22, segs = 6): MeshData {
  const positions: number[] = []
  const normals: number[] = []
  const indices: number[] = []

  const buildSide = (flip: boolean) => {
    const base = positions.length / 3
    const sign = flip ? -1 : 1
    for (let i = 0; i <= segs; i++) {
      const t = i / segs
      const z = t * length
      // Botanical lanceolate width profile: narrow petiole -> full belly -> pointed tip
      const w = width * Math.sin(t ** 0.72 * Math.PI)
      // Natural upward rise then gentle downward droop at tip
      const yMid = Math.sin(t * Math.PI * 0.85) * arch - t * t * arch * 0.35
      const yEdge = yMid + w * 0.14
      const dyDt = Math.cos(t * Math.PI * 0.85) * arch * Math.PI * 0.85 - 2 * t * arch * 0.35
      let ny = length
      let nz = -dyDt
      const nLen = Math.hypot(ny, nz) || 1
      ny /= nLen
      nz /= nLen

      // Left edge, midrib, right edge
      const row: [number, number, number, number, number, number][] = [
        [-w * 0.5, yEdge, z, -0.22 * sign, ny * sign, nz * sign],
        [0, yMid, z, 0, ny * sign, nz * sign],
        [w * 0.5, yEdge, z, 0.22 * sign, ny * sign, nz * sign],
      ]
      for (const [px, py, pz, nx, nny, nnz] of row) {
        const nl = Math.hypot(nx, nny, nnz) || 1
        positions.push(px, py, pz)
        normals.push(nx / nl, nny / nl, nnz / nl)
      }
    }
    for (let i = 0; i < segs; i++) {
      const r0 = base + i * 3
      const r1 = base + (i + 1) * 3
      if (!flip) {
        indices.push(r0, r1, r0 + 1, r0 + 1, r1, r1 + 1)
        indices.push(r0 + 1, r1 + 1, r0 + 2, r0 + 2, r1 + 1, r1 + 2)
      } else {
        indices.push(r0, r0 + 1, r1, r0 + 1, r1 + 1, r1)
        indices.push(r0 + 1, r0 + 2, r1 + 1, r0 + 2, r1 + 2, r1 + 1)
      }
    }
  }

  buildSide(false)
  buildSide(true)

  return mesh(positions, normals, indices)
}

/**
 * Broad arching tropical Monstera-style fan leaf blade (wider heart/fan silhouette).
 */
export function createBroadLeaf(width = 0.56, length = 0.72, arch = 0.24, segs = 6): MeshData {
  const positions: number[] = []
  const normals: number[] = []
  const indices: number[] = []

  const buildSide = (flip: boolean) => {
    const base = positions.length / 3
    const sign = flip ? -1 : 1
    for (let i = 0; i <= segs; i++) {
      const t = i / segs
      const z = t * length
      // Broad tropical heart-fan profile: flares quickly near base, slight fenestration ripple, rounded tip
      const baseFlare = Math.sin(t ** 0.52 * Math.PI)
      const ripple = 1.0 - 0.14 * Math.sin(t * Math.PI * 3.0) ** 2.0 * (t > 0.2 && t < 0.85 ? 1 : 0)
      const w = width * baseFlare * ripple
      const yMid = Math.sin(t * Math.PI * 0.78) * arch - t * t * arch * 0.42
      const yEdge = yMid + w * 0.1
      const dyDt = Math.cos(t * Math.PI * 0.78) * arch * Math.PI * 0.78 - 2 * t * arch * 0.42
      let ny = length
      let nz = -dyDt
      const nLen = Math.hypot(ny, nz) || 1
      ny /= nLen
      nz /= nLen

      const row: [number, number, number, number, number, number][] = [
        [-w * 0.5, yEdge, z, -0.18 * sign, ny * sign, nz * sign],
        [0, yMid, z, 0, ny * sign, nz * sign],
        [w * 0.5, yEdge, z, 0.18 * sign, ny * sign, nz * sign],
      ]
      for (const [px, py, pz, nx, nny, nnz] of row) {
        const nl = Math.hypot(nx, nny, nnz) || 1
        positions.push(px, py, pz)
        normals.push(nx / nl, nny / nl, nnz / nl)
      }
    }
    for (let i = 0; i < segs; i++) {
      const r0 = base + i * 3
      const r1 = base + (i + 1) * 3
      if (!flip) {
        indices.push(r0, r1, r0 + 1, r0 + 1, r1, r1 + 1)
        indices.push(r0 + 1, r1 + 1, r0 + 2, r0 + 2, r1 + 1, r1 + 2)
      } else {
        indices.push(r0, r0 + 1, r1, r0 + 1, r1 + 1, r1)
        indices.push(r0 + 1, r0 + 2, r1 + 1, r0 + 2, r1 + 2, r1 + 1)
      }
    }
  }

  buildSide(false)
  buildSide(true)

  return mesh(positions, normals, indices)
}

/**
 * Organic sculpted botanical foliage cluster (perturbed multi-lobe crown, never a bare sphere).
 */
export function createFoliageCanopy(radius = 0.5, latSegs = 9, lonSegs = 14): MeshData {
  const positions: number[] = []
  const normals: number[] = []
  const indices: number[] = []

  const evalPos = (theta: number, phi: number): Vec3 => {
    const st = Math.sin(theta)
    const ct = Math.cos(theta)
    const cp = Math.cos(phi)
    const sp = Math.sin(phi)
    const dx = st * cp
    const dy = ct
    const dz = st * sp
    // Organic multi-frequency leaf-crown undulation
    const lobe =
      1.0 +
      0.13 * Math.sin(phi * 3.0 + theta * 2.0) * st +
      0.09 * Math.cos(phi * 5.0 - theta * 3.0) * st +
      0.07 * Math.sin(theta * 4.0 + phi * 2.0)
    const r = radius * lobe
    return [dx * r, dy * r * 0.88, dz * r]
  }

  for (let lat = 0; lat <= latSegs; lat++) {
    const theta = (lat / latSegs) * Math.PI
    for (let lon = 0; lon <= lonSegs; lon++) {
      const phi = (lon / lonSegs) * Math.PI * 2
      const p = evalPos(theta, phi)
      positions.push(p[0], p[1], p[2])
      // Finite-difference organic normal
      const eps = 0.04
      const pt = evalPos(Math.min(Math.PI - 0.001, theta + eps), phi)
      const pp = evalPos(theta, phi + eps)
      const ux = pt[0] - p[0],
        uy = pt[1] - p[1],
        uz = pt[2] - p[2]
      const vx = pp[0] - p[0],
        vy = pp[1] - p[1],
        vz = pp[2] - p[2]
      let nx = vy * uz - vz * uy
      let ny = vz * ux - vx * uz
      let nz = vx * uy - vy * ux
      // Guarantee outward-facing normals for proper top-down key-light & foliage shading
      if (nx * p[0] + ny * p[1] + nz * p[2] < 0) {
        nx = -nx
        ny = -ny
        nz = -nz
      }
      const len = Math.hypot(nx, ny, nz)
      if (len < 1e-5) {
        const fallbackLen = Math.hypot(p[0], p[1], p[2]) || 1
        normals.push(p[0] / fallbackLen, p[1] / fallbackLen, p[2] / fallbackLen)
      } else {
        normals.push(nx / len, ny / len, nz / len)
      }
    }
  }

  const stride = lonSegs + 1
  for (let lat = 0; lat < latSegs; lat++) {
    for (let lon = 0; lon < lonSegs; lon++) {
      const a = lat * stride + lon
      const b = a + stride
      indices.push(a, b, a + 1, b, b + 1, a + 1)
    }
  }

  return mesh(positions, normals, indices)
}
