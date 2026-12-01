# Brand marks

Third-party commercial trademarks (Figma, Linear, Slack, Notion, Visa, Mastercard, etc.) are intentionally excluded from this Gonggong built-in plugin package.

Use `<BrandMark>` in one of two compliant ways:

1. **Product's own artwork**: pass a local SVG/PNG asset from the product or workspace (`src`):

```tsx
import { BrandMark } from './kit'
import productLogo from './assets/logo.svg'

<BrandMark name="麓客+" src={productLogo} size={28} />
<BrandMark name="共工空间" src={productLogo} size={22} tile={false} />
```

2. **Fictional or placeholder brand**: pass `name` without `src` to render a quiet, neutral initial tile (never invent a fake colored brand square beside a real company's name):

```tsx
<BrandMark name="云帆协作" size={28} />
```

## Rules

- `size` sets the footprint height. On a tile (`tile={true}`, default) the mark is inset; bare (`tile={false}`, e.g. app header) it fills `size`.
- Artwork always uses `object-fit: contain`; never stretch a wide wordmark into a square.
- `surface` follows the Stage's `light` or `dark` theme; pass `surface="light"` when a white card sits inside a dark Stage.
- Keep brand marks sparse: only show the product or integrations the story actually needs.
- Never download or hotlink remote trademark SVGs at runtime.
