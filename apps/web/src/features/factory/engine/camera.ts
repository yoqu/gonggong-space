import {
  clamp,
  dampSpring,
  type GroundHit,
  type Mat4,
  mat4Identity,
  mat4Invert,
  mat4LookAt,
  mat4Mul,
  mat4Perspective,
  screenToGround,
  type Vec3,
} from './math'

export interface Bounds2D {
  minX: number
  maxX: number
  minZ: number
  maxZ: number
}

/** Orbit camera whose every axis eases to its goal on a critically damped spring. */
export class SpringCamera {
  yaw = 0
  pitch = Math.PI / 4
  dist = 21
  target: Vec3 = [1.5, 0.2, 0.5]
  goalYaw = this.yaw
  goalPitch = this.pitch
  goalDist = this.dist
  goalTarget: Vec3 = [...this.target]
  readonly smoothTime = 0.14
  readonly fovDeg = 35
  readonly near = 0.3
  readonly far = 260
  minDist = 4.8
  maxDist = 86
  minPitch = 0.16
  maxPitch = 1.48
  eye: Vec3 = [10, 14, 10]
  view: Mat4 = mat4Identity()
  proj: Mat4 = mat4Identity()
  vp: Mat4 = mat4Identity()
  invVP: Mat4 = mat4Identity()
  width = 1
  height = 1
  private velYaw = 0
  private velPitch = 0
  private velDist = 0
  private velTarget: Vec3 = [0, 0, 0]

  orbit(dx: number, dy: number, sensitivity = 0.0058) {
    this.goalYaw -= dx * sensitivity
    this.goalPitch = clamp(this.goalPitch + dy * sensitivity, this.minPitch, this.maxPitch)
  }

  /** Drag pan that keeps the grabbed ground point under the pointer; falls back to screen pan near the horizon. */
  pan(prevX: number, prevY: number, x: number, y: number) {
    const a = this.ground(prevX, prevY)
    const b = this.ground(x, y)
    if (a && b) {
      const maxStep = Math.max(2.0, this.dist * 0.35)
      this.goalTarget[0] += clamp(a.x - b.x, -maxStep, maxStep)
      this.goalTarget[2] += clamp(a.z - b.z, -maxStep, maxStep)
      return
    }
    const scale = this.goalDist * 0.00145
    const cy = Math.cos(this.goalYaw)
    const sy = Math.sin(this.goalYaw)
    const dx = x - prevX
    const dy = y - prevY
    this.goalTarget[0] -= (cy * dx + sy * dy) * scale
    this.goalTarget[2] -= (-sy * dx + cy * dy) * scale
  }

  /** Zooms by `deltaY` (wheel units) toward the ground point under (x, y). */
  zoomAt(deltaY: number, x: number, y: number) {
    const prev = this.goalDist
    const next = clamp(prev * Math.exp(deltaY * 0.0011), this.minDist, this.maxDist)
    this.goalDist = next
    const hit = this.ground(x, y)
    if (!hit) return
    const pull = 1 - next / prev
    const dx = hit.x - this.goalTarget[0]
    const dz = hit.z - this.goalTarget[2]
    const far = Math.hypot(dx, dz)
    const k = far > prev * 2.5 ? (prev * 2.5) / far : 1
    this.goalTarget[0] += dx * pull * k
    this.goalTarget[2] += dz * pull * k
  }

  flyTo(target: Vec3, opts: { dist?: number; instant?: boolean } = {}) {
    this.goalTarget = [...target]
    if (opts.dist !== undefined) this.goalDist = clamp(opts.dist, this.minDist, this.maxDist)
    if (opts.instant) {
      this.target = [...this.goalTarget]
      this.dist = this.goalDist
      this.yaw = this.goalYaw
      this.pitch = this.goalPitch
      this.velYaw = this.velPitch = this.velDist = 0
      this.velTarget = [0, 0, 0]
    }
  }

  /** Frames a world XZ rectangle from the current yaw and pitch. */
  fit(b: Bounds2D, instant = false) {
    const spanX = Math.max(8, b.maxX - b.minX)
    const spanZ = Math.max(8, b.maxZ - b.minZ)
    const halfTanV = Math.tan((this.fovDeg * Math.PI) / 360)
    const halfTanH = halfTanV * Math.max(0.8, this.width / this.height)
    const distH = (spanX * 0.52 * 1.12) / halfTanH
    const distV = (spanZ * 0.55 * 1.12) / (halfTanV * Math.max(0.45, Math.sin(this.goalPitch)))
    const dist = clamp(Math.max(distH, distV), 12, this.maxDist)
    this.flyTo([(b.minX + b.maxX) * 0.5, 0.2, (b.minZ + b.maxZ) * 0.5], { dist, instant })
  }

  ground(x: number, y: number): GroundHit | null {
    return screenToGround(x, y, this.width, this.height, this.invVP)
  }

  update(dt: number, width: number, height: number) {
    const step = clamp(dt, 0.0001, 0.05)
    const st = this.smoothTime
    ;[this.yaw, this.velYaw] = dampSpring(this.yaw, this.velYaw, this.goalYaw, st, step)
    ;[this.pitch, this.velPitch] = dampSpring(this.pitch, this.velPitch, this.goalPitch, st, step)
    ;[this.dist, this.velDist] = dampSpring(this.dist, this.velDist, this.goalDist, st, step)
    for (const i of [0, 1, 2] as const) {
      ;[this.target[i], this.velTarget[i]] = dampSpring(
        this.target[i],
        this.velTarget[i],
        this.goalTarget[i],
        st,
        step,
      )
    }
    this.width = Math.max(1, width)
    this.height = Math.max(1, height)
    const cp = Math.cos(this.pitch)
    const sp = Math.sin(this.pitch)
    this.eye = [
      this.target[0] + this.dist * cp * Math.sin(this.yaw),
      this.target[1] + this.dist * sp,
      this.target[2] + this.dist * cp * Math.cos(this.yaw),
    ]
    this.view = mat4LookAt(this.eye, this.target)
    this.proj = mat4Perspective((this.fovDeg * Math.PI) / 180, this.width / this.height, this.near, this.far)
    this.vp = mat4Mul(this.proj, this.view)
    this.invVP = mat4Invert(this.vp) ?? mat4Identity()
  }
}
