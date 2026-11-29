import { describe, expect, it } from 'vitest'
import {
  batchFigure,
  FIGURINE_KEYS,
  type GlbMaterial,
  mergeParts,
  modelUrl,
  type ParsedPart,
} from '../src/features/factory/engine/glbLoader'
import { mat4Mul, mat4Scale, mat4Translate } from '../src/features/factory/engine/math'
import { PROP_KEYS, propUrl } from '../src/features/factory/engine/props'
import { MAT } from '../src/features/factory/engine/renderer'

describe('figurine models', () => {
  it('bundles every figurine so the build emits it under assets/', () => {
    for (const key of FIGURINE_KEYS) expect(modelUrl(key), key).toMatch(/\/[a-z-]+[^/]*\.glb(\?|$)/)
  })

  it('bundles every prop the scene draws', () => {
    for (const key of PROP_KEYS) expect(propUrl(key), key).toMatch(/\/[a-zA-Z]+[^/]*\.glb(\?|$)/)
  })
})

describe('mergeParts', () => {
  const mat = (o: Partial<GlbMaterial> = {}): GlbMaterial => ({
    matType: MAT.FIGURINE,
    color: [1, 0, 0],
    emissive: [0, 0, 0],
    alpha: 1,
    isEyeOrGlow: false,
    isPrimaryShell: true,
    ...o,
  })
  const tri = (
    slot: ParsedPart['slot'],
    m: GlbMaterial,
    worldMatrix = mat4Translate(0, 0, 0),
  ): ParsedPart => ({
    slot,
    worldMatrix,
    mat: m,
    geometry: {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint16Array([0, 1, 2]),
    },
  })

  it('makes one mesh per slot and material, baking each part through its matrix', () => {
    const red = mat()
    const merged = mergeParts([
      tri('Body', red),
      tri('Arm_L', red),
      tri('Body', mat({ color: [0, 0, 1] })),
      tri('Body', red, mat4Mul(mat4Translate(5, 0, 0), mat4Scale(2, 2, 2))),
    ])
    expect(merged.map((m) => [m.slot, m.mat.color])).toEqual([
      ['Body', [1, 0, 0]],
      ['Arm_L', [1, 0, 0]],
      ['Body', [0, 0, 1]],
    ])
    const body = merged[0]!.geometry
    expect([...body.positions.slice(9)]).toEqual([5, 0, 0, 7, 0, 0, 5, 2, 0])
    expect([...(body.locals ?? []).slice(9)]).toEqual([0, 0, 0, 1, 0, 0, 0, 1, 0])
    expect([...body.normals.slice(9, 12)]).toEqual([0, 0, 2])
    expect([...body.indices]).toEqual([0, 1, 2, 3, 4, 5])
  })
})

describe('batchFigure', () => {
  const mat = (o: Partial<GlbMaterial> = {}): GlbMaterial => ({
    matType: MAT.FIGURINE,
    color: [1, 0, 0],
    emissive: [0, 0, 0],
    alpha: 1,
    isEyeOrGlow: false,
    isPrimaryShell: true,
    ...o,
  })
  const tri = (slot: ParsedPart['slot'], m: GlbMaterial): ParsedPart => ({
    slot,
    worldMatrix: mat4Translate(0, 0, 0),
    mat: m,
    geometry: {
      positions: new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]),
      normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1]),
      indices: new Uint16Array([0, 1, 2]),
    },
  })

  it('joins the opaque parts by shadow class with their slot and material per vertex; see-through ones stay apart', () => {
    const { bodies, parts } = batchFigure(
      mergeParts([
        tri('Body', mat()),
        tri('Arm_L', mat({ color: [0, 0, 1] })),
        tri('Body', mat({ matType: MAT.EMISSIVE, emissive: [2, 2, 2], isEyeOrGlow: true })),
        tri('Body', mat({ matType: MAT.CERAMIC_GLAZE, color: [0, 1, 0] })),
        tri('Accessory', mat({ alpha: 0.5 })),
      ]),
    )
    expect(bodies.map((b) => b.cast)).toEqual(['always', 'high', 'none'])
    const always = bodies[0]!.geometry.figure!
    expect([...always.slots]).toEqual([0, 0, 0, 0, 0, 0])
    expect([...always.colors.slice(9, 12)]).toEqual([0, 1, 0])
    expect([...always.mats]).toEqual([
      MAT.FIGURINE,
      MAT.FIGURINE,
      MAT.FIGURINE,
      MAT.CERAMIC_GLAZE,
      MAT.CERAMIC_GLAZE,
      MAT.CERAMIC_GLAZE,
    ])
    expect([...bodies[0]!.geometry.indices]).toEqual([0, 1, 2, 3, 4, 5])
    expect([...bodies[1]!.geometry.figure!.slots]).toEqual([1, 1, 1])
    expect([...bodies[2]!.geometry.figure!.emissive.slice(0, 3)]).toEqual([2, 2, 2])
    expect(parts.map((p) => [p.slot, p.mat.alpha])).toEqual([['Accessory', 0.5]])
  })
})
