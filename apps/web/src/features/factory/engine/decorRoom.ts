import type { Bounds2D, SpringCamera } from './camera'
import { drawFicusTree } from './decorPlants'
import { mix3, TRS } from './math'
import { type DrawSink, MAT } from './renderer'

/** Space between the campus and the walls. */
const MARGIN = 2.5
const HEIGHT = 3.2
const THICK = 0.24
/** Mullion spacing of the window wall. */
const BAY = 1.6
/** A wall left standing must face the camera by less than this (dot of its outward normal and the view). */
const CUTAWAY = -0.2
const SILL = 0.12
const DOWNLIGHT = 3.2
/** Plaza trees: spacing along a facade and distance out from it. */
const TREE_STEP = 4.8
const TREE_OUT = 2.6

interface Wall {
  /** Center of the wall line. */
  x: number
  z: number
  len: number
  /** Outward normal on x/z (axis aligned). */
  nx: number
  nz: number
  windows: boolean
}

export function roomWalls(b: Bounds2D): Wall[] {
  const x0 = b.minX - MARGIN
  const x1 = b.maxX + MARGIN
  const z0 = b.minZ - MARGIN
  const z1 = b.maxZ + MARGIN
  const w = x1 - x0 + THICK
  const d = z1 - z0 + THICK
  const cx = (x0 + x1) / 2
  const cz = (z0 + z1) / 2
  return [
    { x: cx, z: z0, len: w, nx: 0, nz: -1, windows: true },
    { x: cx, z: z1, len: w, nx: 0, nz: 1, windows: false },
    { x: x0, z: cz, len: d, nx: -1, nz: 0, windows: false },
    // The key light comes in from +x: this facade is glazed so the sun draws its mullions across the floor.
    { x: x1, z: cz, len: d, nx: 1, nz: 0, windows: true },
  ]
}

/** Whether the wall stands between the camera and the room: it is then cut down to a sill, like a cutaway model. */
export function isCutAway(wall: Wall, camera: SpringCamera) {
  const fx = camera.target[0] - camera.eye[0]
  const fz = camera.target[2] - camera.eye[2]
  const len = Math.hypot(fx, fz) || 1
  return (wall.nx * fx + wall.nz * fz) / len < CUTAWAY
}

/**
 * The building around the campus: plaster walls with a skirting, a glazed facade toward the sun. Walls facing the
 * camera are cut down to a sill so the room stays open to view from any angle.
 */
export function drawRoom(renderer: DrawSink, bounds: Bounds2D, camera: SpringCamera, night: number) {
  const plaster = mix3([0.93, 0.91, 0.87], [0.2, 0.205, 0.225], night)
  const skirting = mix3([0.3, 0.29, 0.28], [0.08, 0.085, 0.095], night)
  const frame = mix3([0.17, 0.17, 0.18], [0.07, 0.075, 0.085], night)
  const glass = mix3([0.82, 0.88, 0.92], [0.12, 0.15, 0.2], night)
  // The office floor; outside lies the darker plaza (scene drawFloor).
  const floor = mix3([0.8, 0.795, 0.775], [0.105, 0.122, 0.158], night)
  const x0 = bounds.minX - MARGIN
  const z0 = bounds.minZ - MARGIN
  const fw = bounds.maxX - bounds.minX + MARGIN * 2
  const fd = bounds.maxZ - bounds.minZ + MARGIN * 2
  renderer.add(
    'plane',
    TRS(x0 + fw / 2, -0.002, z0 + fd / 2, 0, fw, 1, fd),
    floor,
    MAT.TERRAZZO,
    [0, 0, 0],
    1,
    0,
    false,
  )
  // Recessed downlights on a 3.2 m ceiling grid: their pools on the floor once the office is lit at night.
  if (night > 0.02) {
    const nx = Math.max(1, Math.round(fw / DOWNLIGHT))
    const nz = Math.max(1, Math.round(fd / DOWNLIGHT))
    for (let i = 0; i < nx; i++)
      for (let j = 0; j < nz; j++)
        renderer.add(
          'plane',
          TRS(x0 + ((i + 0.5) * fw) / nx, 0.003, z0 + ((j + 0.5) * fd) / nz, 0, 4.6, 1, 4.6),
          [1, 1, 1],
          MAT.GLOW_POOL,
          [0.2, 0.15, 0.09],
          0.32 * night,
          0,
          false,
        )
  }
  for (const wall of roomWalls(bounds)) {
    const ry = wall.nx !== 0 ? Math.PI / 2 : 0
    const cut = isCutAway(wall, camera)
    const h = cut ? SILL : HEIGHT
    if (!wall.windows || cut) {
      renderer.add('sharpBox', TRS(wall.x, h / 2, wall.z, ry, wall.len, h, THICK), plaster, MAT.WALL_PLASTER)
      if (!cut) {
        // Skirting on the room side.
        const ox = -wall.nx * (THICK / 2 + 0.008)
        const oz = -wall.nz * (THICK / 2 + 0.008)
        renderer.add(
          'sharpBox',
          TRS(wall.x + ox, 0.05, wall.z + oz, ry, wall.len - THICK, 0.1, 0.016),
          skirting,
          MAT.TITANIUM,
        )
      }
      continue
    }
    drawWindowWall(renderer, wall, ry, frame, glass)
    // Trees on the plaza fill the view through the glass. Only behind standing facades: never between camera and room.
    const trees = Math.floor(wall.len / TREE_STEP)
    for (let i = 0; i < trees; i++) {
      const s = (i - (trees - 1) / 2) * TREE_STEP
      const tx = wall.x + wall.nx * TREE_OUT + (wall.nx === 0 ? s : 0)
      const tz = wall.z + wall.nz * TREE_OUT + (wall.nz === 0 ? s : 0)
      const scale = 2.1 + ((i * 7) % 3) * 0.12
      // Planted in the ground: the model's pot (its lower ~42%) sinks below the plaza, a cast-iron grate rings the trunk.
      drawFicusTree(renderer, tx, tz, scale, 0, i * 1.7 + wall.nx * 3, -0.42 * 1.9 * scale, night)
      renderer.add('sharpBox', TRS(tx, -0.02, tz, 0, 1.3, 0.025, 1.3), frame, MAT.TITANIUM)
    }
  }
}

function drawWindowWall(
  renderer: DrawSink,
  wall: Wall,
  ry: number,
  frame: readonly number[],
  glass: readonly number[],
) {
  const bays = Math.max(1, Math.round(wall.len / BAY))
  const bay = wall.len / bays
  // Along the wall: x for walls facing ±z, z for walls facing ±x.
  const at = (s: number, y: number) =>
    wall.nx !== 0 ? ([wall.x, y, wall.z + s] as const) : ([wall.x + s, y, wall.z] as const)
  const box = (s: number, y: number, len: number, h: number, depth: number, color: readonly number[]) => {
    const [x, yy, z] = at(s, y)
    renderer.add('sharpBox', TRS(x, yy, z, ry, len, h, depth), color, MAT.TITANIUM)
  }
  const transom = 2.45
  box(0, 0.06, wall.len, 0.12, THICK, frame)
  box(0, HEIGHT - 0.11, wall.len, 0.22, THICK, frame)
  box(0, transom, wall.len, 0.05, 0.12, frame)
  for (let i = 0; i <= bays; i++) box(-wall.len / 2 + i * bay, HEIGHT / 2, 0.06, HEIGHT, 0.16, frame)
  for (let i = 0; i < bays; i++) {
    const s = -wall.len / 2 + (i + 0.5) * bay
    for (const [y, h] of [
      [(0.12 + transom) / 2, transom - 0.12],
      [(transom + HEIGHT - 0.22) / 2, HEIGHT - 0.22 - transom],
    ] as const) {
      const [x, yy, z] = at(s, y)
      renderer.add(
        'sharpBox',
        TRS(x, yy, z, ry, bay - 0.06, h, 0.012),
        glass,
        MAT.GLASS,
        [0, 0, 0],
        0.14,
        0,
        false,
      )
    }
  }
}
