# Third-party notices

## CC Switch

`crates/gonggong/presets/providers.json` is derived from the provider presets of [CC Switch](https://github.com/farion1231/cc-switch) (`src/config/claudeProviderPresets.ts`, `src/config/codexProviderPresets.ts`) by `scripts/sync-provider-presets.mjs`.

```
MIT License

Copyright (c) 2025 Jason Young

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
SOFTWARE.```

## open-design

`apps/server/plugins/official/web-prototype/` is adapted from [open-design](https://github.com/nexu-io/open-design) at commit `4f69a426689bbd471c8f0774c13378e651ae7de8` (`design-templates/web-prototype`, `design-systems/default` renamed to `neutral-modern`, `design-systems/warm-editorial`, `craft/{anti-ai-slop,color,typography}.md`). Changes are listed in `apps/server/plugins/official/web-prototype/NOTICE.md`. The craft files are themselves adapted from [refero_skill](https://github.com/referodesign/refero_skill) (MIT), credited in each file.

```
Copyright 2026 Open Design contributors

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
```

## Lobe Icons

The agent marks in `packages/protocol/src/agents.ts` (rendered in `apps/web/src/features/bots/agentFigures.ts` and `apps/server/plugins/official/agent-*/assets/icon.svg`) are taken from [Lobe Icons](https://github.com/lobehub/lobe-icons) (`@lobehub/icons-static-svg`, MIT License, Copyright (c) LobeHub).

Claude and Claude Code are trademarks of Anthropic, PBC; Codex of OpenAI; Gemini and Antigravity of Google LLC; CodeBuddy of Tencent; pi of Earendil; DeepSeek of DeepSeek; OpenCode of Anomaly; Qwen of Alibaba; Kimi of Moonshot AI; Goose of Block; GitHub Copilot of GitHub. They are used only to show which agent a bot or plugin runs and belong to their owners; this project is not affiliated with or endorsed by them. Every mark is defined in `packages/protocol/src/agents.ts`, so any of them can be replaced on request.

## Open Artifact

`vendor/open-artifact/` is a copy of 22 packages of [Open Artifact](https://github.com/JimLiu/open-artifact) at commit `d70879afc94b37f9c1dd0a99c7c1d3e9af60f79e` (formerly baoyu-design), taken by `scripts/vendor-open-artifact.sh`; its `LICENSE` and `NOTICE` are kept there, and our changes are listed in `vendor/open-artifact/PATCHES.md`. The WebAssembly modules under `vendor/open-artifact/packages/wasm-*/generated/` are upstream's committed builds.

```
Open Artifact
Copyright 2026 Jim Liu 宝玉

Licensed under the Apache License, Version 2.0 (the "License");
you may not use this file except in compliance with the License.
You may obtain a copy of the License at

    http://www.apache.org/licenses/LICENSE-2.0

Unless required by applicable law or agreed to in writing, software
distributed under the License is distributed on an "AS IS" BASIS,
WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
See the License for the specific language governing permissions and
limitations under the License.
```

## Stageshow

`apps/server/plugins/official/stageshow/` is adapted from Benji Taylor's [Stageshow](https://github.com/benjitaylor/skills) (`stageshow/`, v1.1.1) at commit `299140fafd08df55a9c234e610c3f64af3f45531`. Third-party app icons (`assets/app-icons.ts`), brand SVGs (`kit/brands/*.svg`), and product studies are omitted; full attribution and adaptations are recorded in `apps/server/plugins/official/stageshow/NOTICE.md`.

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
