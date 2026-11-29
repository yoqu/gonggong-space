import { describe, expect, it } from 'vitest'
import { FIGURINE_KEYS, modelUrl } from '../src/features/factory/engine/glbLoader'

describe('figurine models', () => {
  it('bundles every figurine so the build emits it under assets/', () => {
    for (const key of FIGURINE_KEYS) expect(modelUrl(key), key).toMatch(/\/[a-z-]+[^/]*\.glb(\?|$)/)
  })
})
