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
  projectWorldToScreen,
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
    this.zoomTo(this.goalDist * Math.exp(deltaY * 0.0011), x, y)
  }

  /** Pinch zoom: fingers spread `scale` times apart bring the camera that much closer, toward (x, y). */
  pinch(scale: number, x: number, y: number) {
    if (scale > 0) this.zoomTo(this.goalDist / scale, x, y)
  }

  /** Twist: turns the view with the fingers. */
  twist(radians: number) {
    this.goalYaw -= radians
  }

  private zoomTo(dist: number, x: number, y: number) {
    const prev = this.goalDist
    const next = clamp(dist, this.minDist, this.maxDist)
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

  /** Frames a world XZ rectangle from the current yaw and pitch: the nearest distance keeping its corners in view. */
  fit(b: Bounds2D, instant = false) {
    const target: Vec3 = [(b.minX + b.maxX) * 0.5, 0.2, (b.minZ + b.maxZ) * 0.5]
    const margin = 0.05
    const corners: Vec3[] = [
      [b.minX, 0, b.minZ],
      [b.maxX, 0, b.minZ],
      [b.minX, 0, b.maxZ],
      [b.maxX, 0, b.maxZ],
    ]
    const fits = (dist: number) => {
      const { vp } = this.matrices(this.goalYaw, this.goalPitch, dist, target)
      return corners.every((c) => {
        const s = projectWorldToScreen(c, vp, this.width, this.height)
        return (
          !!s &&
          s.x >= this.width * margin &&
          s.x <= this.width * (1 - margin) &&
          s.y >= this.height * margin &&
          s.y <= this.height * (1 - margin)
        )
      })
    }
    let lo = this.minDist
    let hi = this.maxDist
    for (let i = 0; i < 30; i++) {
      const mid = (lo + hi) / 2
      if (fits(mid)) hi = mid
      else lo = mid
    }
    this.flyTo(target, { dist: hi, instant })
  }

  ground(x: number, y: number): GroundHit | null {
    return screenToGround(x, y, this.width, this.height, this.invVP)
  }

  /** Still easing toward its goal. */
  get moving() {
    const eps = 1e-3
    const vel = [this.velYaw, this.velPitch, this.velDist, ...this.velTarget]
    const gap = [
      this.goalYaw - this.yaw,
      this.goalPitch - this.pitch,
      this.goalDist - this.dist,
      ...this.goalTarget.map((g, i) => g - (this.target[i] ?? 0)),
    ]
    return [...vel, ...gap].some((v) => Math.abs(v) > eps)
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
    const m = this.matrices(this.yaw, this.pitch, this.dist, this.target)
    this.eye = m.eye
    this.view = m.view
    this.proj = m.proj
    this.vp = m.vp
    this.invVP = mat4Invert(this.vp) ?? mat4Identity()
  }

  private matrices(yaw: number, pitch: number, dist: number, target: Vec3) {
    const cp = Math.cos(pitch)
    const eye: Vec3 = [
      target[0] + dist * cp * Math.sin(yaw),
      target[1] + dist * Math.sin(pitch),
      target[2] + dist * cp * Math.cos(yaw),
    ]
    const view = mat4LookAt(eye, target)
    const proj = mat4Perspective((this.fovDeg * Math.PI) / 180, this.width / this.height, this.near, this.far)
    return { eye, view, proj, vp: mat4Mul(proj, view) }
  }
}
