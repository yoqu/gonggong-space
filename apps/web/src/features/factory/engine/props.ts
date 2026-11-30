import {
  type BufferAttribute,
  BufferGeometry,
  Float32BufferAttribute,
  type Mesh,
  NoColorSpace,
  type Texture,
} from 'three'
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import type { PropPart } from './renderer'

/** Poly Haven (CC0) props built by scripts/sandbox-props/build.py: one unit tall, standing on y = 0. */
export const PROP_KEYS = [
  'ficus',
  'monstera',
  'monsteraFoliage',
  'succulent',
  'coffeeTable',
  'officeChair',
  'sofa',
] as const
export type PropKey = (typeof PROP_KEYS)[number]

const PROP_URLS = import.meta.glob<string>('../props/*.glb', {
  query: '?url&no-inline',
  import: 'default',
  eager: true,
})

export const propUrl = (key: PropKey) => PROP_URLS[`../props/${key}.glb`]

/** The mesh name scene code draws a prop by; it shows from the frame after it loaded. */
export const prop = (key: PropKey) => `prop:${key}`

const floats = (attr: BufferAttribute) =>
  Float32Array.from({ length: attr.count * attr.itemSize }, (_, i) =>
    attr.getComponent(Math.floor(i / attr.itemSize), i % attr.itemSize),
  )

async function loadProp(key: PropKey): Promise<PropPart[]> {
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder)
  const gltf = await loader.loadAsync(propUrl(key) ?? '')
  gltf.scene.updateMatrixWorld(true)
  const parts: PropPart[] = []
  gltf.scene.traverse((o) => {
    const mesh = o as Mesh
    const map = (mesh.material as { map?: Texture } | undefined)?.map
    const index = mesh.isMesh ? mesh.geometry.getIndex() : null
    if (!map || !index) return
    // Quantized attributes become floats before the node transform is baked in.
    const src = mesh.geometry
    const geo = new BufferGeometry()
    for (const name of ['position', 'normal', 'uv'])
      geo.setAttribute(
        name,
        new Float32BufferAttribute(floats(src.getAttribute(name) as BufferAttribute), name === 'uv' ? 2 : 3),
      )
    geo.applyMatrix4(mesh.matrixWorld)
    map.colorSpace = NoColorSpace
    const count = geo.getAttribute('position').count
    parts.push({
      geo: {
        positions: geo.getAttribute('position').array as Float32Array,
        normals: geo.getAttribute('normal').array as Float32Array,
        uvs: geo.getAttribute('uv').array as Float32Array,
        indices: count > 65535 ? Uint32Array.from(index.array) : Uint16Array.from(index.array),
      },
      map,
    })
  })
  return parts
}

/** Loads every prop once per renderer and hands its parts over as they arrive. */
export function loadProps(upload: (name: string, parts: PropPart[]) => void) {
  let disposed = false
  for (const key of PROP_KEYS)
    loadProp(key)
      .then((parts) => {
        if (!disposed) upload(prop(key), parts)
      })
      .catch((err: Error) => console.warn(`prop ${key} failed to load:`, err))
  return () => {
    disposed = true
  }
}
