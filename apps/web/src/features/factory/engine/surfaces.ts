import {
  DataArrayTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  NoColorSpace,
  RepeatWrapping,
  RGBAFormat,
  UnsignedByteType,
} from 'three'

/** Poly Haven (CC0) surfaces built by scripts/sandbox-props/textures.py, in texture-array layer order. */
export const SURFACE_KEYS = ['concrete', 'oak', 'wool', 'plaster'] as const

const URLS = import.meta.glob<string>('../props/tex-*.webp', {
  query: '?url&no-inline',
  import: 'default',
  eager: true,
})

async function pixels(url: string) {
  const blob = await (await fetch(url)).blob()
  // The files hold data (ratios, normals), not display colors: no color management.
  const bitmap = await createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' })
  const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
  const ctx = canvas.getContext('2d', { willReadFrequently: true })
  if (!ctx) throw new Error('2d canvas unavailable')
  ctx.drawImage(bitmap, 0, 0)
  bitmap.close()
  return ctx.getImageData(0, 0, canvas.width, canvas.height)
}

async function layered(kind: 'albedo' | 'detail', anisotropy: number) {
  const images = await Promise.all(
    SURFACE_KEYS.map((k) => pixels(URLS[`../props/tex-${k}-${kind}.webp`] ?? '')),
  )
  const { width, height } = images[0] as ImageData
  const data = new Uint8Array(width * height * 4 * images.length)
  for (const [i, img] of images.entries()) data.set(img.data, i * width * height * 4)
  const tex = new DataArrayTexture(data, width, height, images.length)
  tex.format = RGBAFormat
  tex.type = UnsignedByteType
  tex.colorSpace = NoColorSpace
  tex.wrapS = tex.wrapT = RepeatWrapping
  tex.minFilter = LinearMipmapLinearFilter
  tex.magFilter = LinearFilter
  tex.generateMipmaps = true
  tex.anisotropy = anisotropy
  tex.needsUpdate = true
  return tex
}

/** Albedo ratios (mean 0.5) and detail (normal x/y, roughness) as two texture arrays. */
export async function loadSurfaces(anisotropy: number) {
  const [albedo, detail] = await Promise.all([layered('albedo', anisotropy), layered('detail', anisotropy)])
  return { albedo, detail }
}
