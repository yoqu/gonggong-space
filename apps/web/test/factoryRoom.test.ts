import { describe, expect, it } from 'vitest'
import { SpringCamera } from '../src/features/factory/engine/camera'
import { isCutAway, roomWalls } from '../src/features/factory/engine/decorRoom'

const bounds = { minX: -10, maxX: 10, minZ: -6, maxZ: 6 }

function cameraAt(yaw: number) {
  const cam = new SpringCamera()
  cam.goalYaw = yaw
  cam.update(0.016, 800, 600)
  cam.flyTo([0, 0, 0], { dist: 20, instant: true })
  cam.update(0.016, 800, 600)
  return cam
}

const standing = (yaw: number) =>
  roomWalls(bounds)
    .filter((w) => !isCutAway(w, cameraAt(yaw)))
    .map((w) => `${w.nx},${w.nz}`)

describe('sandbox room', () => {
  it('surrounds the campus with four walls, the sun side glazed', () => {
    const walls = roomWalls(bounds)
    expect(walls).toHaveLength(4)
    expect(walls.filter((w) => w.windows).map((w) => `${w.nx},${w.nz}`)).toEqual(['0,-1', '1,0'])
  })

  it('cuts away the walls between the camera and the room', () => {
    // yaw 0 looks toward −z from the +z side: the +z wall comes down.
    expect(standing(0)).toEqual(['0,-1', '-1,0', '1,0'])
    // yaw π/2 looks toward −x from the +x side.
    expect(standing(Math.PI / 2)).toEqual(['0,-1', '0,1', '-1,0'])
  })
})
