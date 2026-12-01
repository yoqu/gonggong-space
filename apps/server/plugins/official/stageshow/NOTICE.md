# NOTICE

本插件改编自 Benji Taylor 开源的 [Stageshow](https://github.com/benjitaylor/skills)（`stageshow/` 目录），
固定提交 `299140fafd08df55a9c234e610c3f64af3f45531`（v1.1.1）。

```
MIT License

Copyright (c) 2026 Benji Taylor

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```

## 其他许可的内容

- `skills/stageshow/examples/annotations/kawaguchiko.jpg`：CC0 1.0 Public Domain Dedication，摄影与裁剪修改记录见同目录 `PHOTOS.md`。

## 共工适配与裁剪说明

| 本插件 | 说明 |
|---|---|
| `gonggong-plugin.json`、`assets/icon.svg` | 共工创作插件清单与官方图标（含 4 个场景模板、5 套设计系统与 `/stageshow` 命令） |
| `skills/stageshow/SKILL.md` | 保留上游核心动效编排、构图与排练自查原则，新增共工环境预检、中文文案与字体兜底、无商标红线、静态打包托管与群内预览交付规范 |
| `skills/stageshow/design-systems/` | 新增 5 套映射到 `--ss-*` 令牌的设计系统（麓客+、纯净浅色、曜石暗场、磨砂玻璃、工程蓝图） |
| `skills/stageshow/starter/` | 新增共工独立 Vite + React 构建脚手架（`base: './'` 输出至产物根目录，带克制播控条与 `?capture=1` 拍帧模式） |
| `skills/stageshow/kit/stage.css` | 在 `--ss-font` 与 `--ss-mono` 补充中文字体回退栈 |
| `skills/stageshow/scripts/film-checks.mjs` | 在 `detectKitOverride` 中跳过 `@layer stageshow`，使 `--gate` 对 `vite build` 静态产物与 `vite dev` 同样准确 |
| `previews/*.webp` | 由本插件 `kit/` 与 `starter/` 实拍生成的 4 个场景模板静态封面与悬停动图 |

## 未收录（已清理的第三方商标与非 MIT 资产）

为规避第三方商标与图标版权风险，本内置插件移除了上游以下内容：

- `assets/app-icons.ts`（上游 `NOTICE.md` 声明不受 MIT 协议覆盖的第三方应用图标）
- `kit/brands/*.svg`、`kit/brands/LICENSE-*.txt`、`kit/brands/SOURCES.md`（第三方软件、支付、银行与加密货币商标矢量图；`kit/brands/index.ts` 改为空注册表，`BrandMark` 保留自定义 `src` 与通用 `name` 能力）
- `examples/brand-marks/`、`references/products.md` 及 16 个第三方海外软件产品仿写示例（`figma`、`linear`、`slack`、`raycast`、`finder`、`finder-glass`、`spotify`、`notion`、`google-docs`、`gmail`、`google-calendar`、`powerpoint`、`excel`、`wikipedia`、`telegram`、`imessage`）
- `package-lock.json`（由构建目录按需生成）
