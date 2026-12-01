/**
 * Local brand registry placeholder.
 *
 * Third-party commercial trademarks from upstream Stageshow are intentionally omitted in this
 * Gonggong built-in plugin so the package stays trademark-clean. Pass your own product artwork
 * via `<BrandMark name="产品名" src={localSvgUrl} />`, or omit `src` for a neutral initial tile.
 */
export type BrandAsset = {
  name: string
  category: 'Payments' | 'Banks' | 'Apps' | 'Crypto'
  light: string
  dark: string
  tileArtwork?: string
  tileBackground?: string
  proportion: number
  scale: number
}

export const brandMarks: Record<string, BrandAsset> = {}

export type BrandName = keyof typeof brandMarks
