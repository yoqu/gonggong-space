export type Vec3 = [number, number, number]
export type Mat4 = Float32Array

type M16 = [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
]

/** Literal-index view of a matrix: the compiler can't prove a Float32Array holds 16 entries. */
const at = (m: Mat4) => m as unknown as M16

export function mat4Identity(): Mat4 {
  const m = new Float32Array(16)
  m[0] = m[5] = m[10] = m[15] = 1
  return m
}

export function mat4Mul(a: Mat4, b: Mat4): Mat4 {
  const A = at(a)
  const B = at(b)
  const out = new Float32Array(16)
  const column = (k: number, b0: number, b1: number, b2: number, b3: number) => {
    out[k] = A[0] * b0 + A[4] * b1 + A[8] * b2 + A[12] * b3
    out[k + 1] = A[1] * b0 + A[5] * b1 + A[9] * b2 + A[13] * b3
    out[k + 2] = A[2] * b0 + A[6] * b1 + A[10] * b2 + A[14] * b3
    out[k + 3] = A[3] * b0 + A[7] * b1 + A[11] * b2 + A[15] * b3
  }
  column(0, B[0], B[1], B[2], B[3])
  column(4, B[4], B[5], B[6], B[7])
  column(8, B[8], B[9], B[10], B[11])
  column(12, B[12], B[13], B[14], B[15])
  return out
}

export function mat4Translate(x: number, y: number, z: number): Mat4 {
  const m = mat4Identity()
  m[12] = x
  m[13] = y
  m[14] = z
  return m
}

export function mat4Scale(x: number, y: number, z: number): Mat4 {
  const m = mat4Identity()
  m[0] = x
  m[5] = y
  m[10] = z
  return m
}

export function mat4RotateY(rad: number): Mat4 {
  const m = mat4Identity()
  const c = Math.cos(rad)
  const s = Math.sin(rad)
  m[0] = c
  m[2] = -s
  m[8] = s
  m[10] = c
  return m
}

export function mat4RotateX(rad: number): Mat4 {
  const m = mat4Identity()
  const c = Math.cos(rad)
  const s = Math.sin(rad)
  m[5] = c
  m[6] = s
  m[9] = -s
  m[10] = c
  return m
}

export function mat4RotateZ(rad: number): Mat4 {
  const m = mat4Identity()
  const c = Math.cos(rad)
  const s = Math.sin(rad)
  m[0] = c
  m[1] = s
  m[4] = -s
  m[5] = c
  return m
}

export function TRS(x: number, y: number, z: number, ry = 0, sx = 1, sy = 1, sz = 1): Mat4 {
  return mat4Mul(mat4Translate(x, y, z), mat4Mul(mat4RotateY(ry), mat4Scale(sx, sy, sz)))
}

export function mat4LookAt(eye: Vec3, target: Vec3, up: Vec3 = [0, 1, 0]): Mat4 {
  let zx = eye[0] - target[0]
  let zy = eye[1] - target[1]
  let zz = eye[2] - target[2]
  let len = Math.hypot(zx, zy, zz) || 1
  zx /= len
  zy /= len
  zz /= len
  let xx = up[1] * zz - up[2] * zy
  let xy = up[2] * zx - up[0] * zz
  let xz = up[0] * zy - up[1] * zx
  len = Math.hypot(xx, xy, xz) || 1
  xx /= len
  xy /= len
  xz /= len
  const yx = zy * xz - zz * xy
  const yy = zz * xx - zx * xz
  const yz = zx * xy - zy * xx
  return new Float32Array([
    xx,
    yx,
    zx,
    0,
    xy,
    yy,
    zy,
    0,
    xz,
    yz,
    zz,
    0,
    -(xx * eye[0] + xy * eye[1] + xz * eye[2]),
    -(yx * eye[0] + yy * eye[1] + yz * eye[2]),
    -(zx * eye[0] + zy * eye[1] + zz * eye[2]),
    1,
  ])
}

export function mat4Perspective(fovY: number, aspect: number, near: number, far: number): Mat4 {
  const f = 1.0 / Math.tan(fovY * 0.5)
  const nf = 1.0 / (near - far)
  const m = new Float32Array(16)
  m[0] = f / aspect
  m[5] = f
  m[10] = (far + near) * nf
  m[11] = -1
  m[14] = 2 * far * near * nf
  return m
}

export function mat4Ortho(
  left: number,
  right: number,
  bottom: number,
  top: number,
  near: number,
  far: number,
) {
  const lr = 1 / (left - right)
  const bt = 1 / (bottom - top)
  const nf = 1 / (near - far)
  const m = new Float32Array(16)
  m[0] = -2 * lr
  m[5] = -2 * bt
  m[10] = 2 * nf
  m[12] = (left + right) * lr
  m[13] = (top + bottom) * bt
  m[14] = (far + near) * nf
  m[15] = 1
  return m
}

export function mat4Invert(m: Mat4): Mat4 | null {
  const [a00, a01, a02, a03, a10, a11, a12, a13, a20, a21, a22, a23, a30, a31, a32, a33] = at(m)
  const b00 = a00 * a11 - a01 * a10
  const b01 = a00 * a12 - a02 * a10
  const b02 = a00 * a13 - a03 * a10
  const b03 = a01 * a12 - a02 * a11
  const b04 = a01 * a13 - a03 * a11
  const b05 = a02 * a13 - a03 * a12
  const b06 = a20 * a31 - a21 * a30
  const b07 = a20 * a32 - a22 * a30
  const b08 = a20 * a33 - a23 * a30
  const b09 = a21 * a32 - a22 * a31
  const b10 = a21 * a33 - a23 * a31
  const b11 = a22 * a33 - a23 * a32
  let det = b00 * b11 - b01 * b10 + b02 * b09 + b03 * b08 - b04 * b07 + b05 * b06
  if (!det) return null
  det = 1.0 / det
  return new Float32Array([
    (a11 * b11 - a12 * b10 + a13 * b09) * det,
    (a02 * b10 - a01 * b11 - a03 * b09) * det,
    (a31 * b05 - a32 * b04 + a33 * b03) * det,
    (a22 * b04 - a21 * b05 - a23 * b03) * det,
    (a12 * b08 - a10 * b11 - a13 * b07) * det,
    (a00 * b11 - a02 * b08 + a03 * b07) * det,
    (a32 * b02 - a30 * b05 - a33 * b01) * det,
    (a20 * b05 - a22 * b02 + a23 * b01) * det,
    (a10 * b10 - a11 * b08 + a13 * b06) * det,
    (a01 * b08 - a00 * b10 - a03 * b06) * det,
    (a30 * b04 - a31 * b02 + a33 * b00) * det,
    (a21 * b02 - a20 * b04 - a23 * b00) * det,
    (a11 * b07 - a10 * b09 - a12 * b06) * det,
    (a00 * b09 - a01 * b07 + a02 * b06) * det,
    (a31 * b01 - a30 * b03 - a32 * b00) * det,
    (a20 * b03 - a21 * b01 + a22 * b00) * det,
  ])
}

/** Translation column of a model matrix. */
export const originOf = (m: Mat4): Vec3 => {
  const M = at(m)
  return [M[12], M[13], M[14]]
}

export interface ScreenPoint {
  x: number
  y: number
}

/** World point → CSS pixels of a `width`×`height` viewport; null behind the camera. */
export function projectWorldToScreen(p: Vec3, vp: Mat4, width: number, height: number): ScreenPoint | null {
  const V = at(vp)
  const [x, y, z] = p
  const cx = V[0] * x + V[4] * y + V[8] * z + V[12]
  const cy = V[1] * x + V[5] * y + V[9] * z + V[13]
  const cw = V[3] * x + V[7] * y + V[11] * z + V[15]
  if (cw <= 0.05) return null
  return { x: ((cx / cw) * 0.5 + 0.5) * width, y: ((-cy / cw) * 0.5 + 0.5) * height }
}

function unprojectNDC(ndcX: number, ndcY: number, ndcZ: number, invVP: Mat4): Vec3 | null {
  const I = at(invVP)
  const x = I[0] * ndcX + I[4] * ndcY + I[8] * ndcZ + I[12]
  const y = I[1] * ndcX + I[5] * ndcY + I[9] * ndcZ + I[13]
  const z = I[2] * ndcX + I[6] * ndcY + I[10] * ndcZ + I[14]
  const w = I[3] * ndcX + I[7] * ndcY + I[11] * ndcZ + I[15]
  if (Math.abs(w) < 1e-7) return null
  return [x / w, y / w, z / w]
}

export interface GroundHit {
  x: number
  z: number
}

/** Casts a viewport point (CSS px from the top-left) onto the plane y = groundY. */
export function screenToGround(
  px: number,
  py: number,
  width: number,
  height: number,
  invVP: Mat4,
  groundY = 0,
): GroundHit | null {
  if (width <= 0 || height <= 0) return null
  const ndcX = (px / width) * 2 - 1
  const ndcY = 1 - (py / height) * 2
  const near = unprojectNDC(ndcX, ndcY, -1, invVP)
  const far = unprojectNDC(ndcX, ndcY, 1, invVP)
  if (!near || !far) return null
  const dy = far[1] - near[1]
  if (Math.abs(dy) < 1e-6) return null
  const t = (groundY - near[1]) / dy
  if (t <= 0) return null
  return { x: near[0] + (far[0] - near[0]) * t, z: near[2] + (far[2] - near[2]) * t }
}

/** Critically damped spring step (analytic, no overshoot); returns [value, velocity]. */
export function dampSpring(cur: number, vel: number, goal: number, smoothTime: number, dt: number) {
  const omega = 2.0 / Math.max(0.001, smoothTime)
  const x = omega * dt
  const exp = 1.0 / (1.0 + x + 0.48 * x * x + 0.235 * x * x * x)
  const change = cur - goal
  const temp = (vel + omega * change) * dt
  return [goal + (change + temp) * exp, (vel - omega * temp) * exp] as const
}

export const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v))

export const mix3 = (a: readonly number[], b: readonly number[], t: number): Vec3 => {
  const c = (i: number) => (a[i] ?? 0) + ((b[i] ?? 0) - (a[i] ?? 0)) * t
  return [c(0), c(1), c(2)]
}

export function hexToRGB(hex: string): Vec3 | null {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex)
  if (!m) return null
  const n = Number.parseInt(m[1] as string, 16)
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255]
}
