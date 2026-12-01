# 光标操作流演示（cursor-walkthrough）

带真实模拟鼠标轨迹、按压微反馈、菜单展开、输入打字、拖拽或表格联动的交互流程演示，用于直观拆解产品的关键操作路径与系统响应。

## 首选参考示例

- 综合操作流：`examples/hero-demo/`、`examples/share/`、`examples/upload/`
- AI 对话与交互卡：`examples/ai-chat/`、`examples/ai-cards/`
- 表单校验与表格/图表联动：`examples/form-error/`、`examples/table-edit/`、`examples/chart-scrub/`
- 拖拽排序与光标形态：`examples/reorder/`、`examples/freeform-drag/`、`examples/cursors/`

## 光标与因果规则

- **测量落点**：所有交互元素必须标注 `data-target="<name>"` 与 `data-cursor="hand|text|grab|..."`，通过 `Act`（`a.move`、`a.click`、`a.type`、`a.drag`）与 `rect()` 动态计算位置，禁止硬编码像素坐标。
- **因果闭环**：每一次光标移动都必须触发明确视觉反馈（悬停高亮 → 按压态 → 状态切换 / 浮层展开 / 数值滚动）；无目的的光标游走一律删掉。
- **原地变化**：按钮文字切换或标签变化应作用在同一个 `<Button>` / `<States>` / `<Swap>` 上，不要硬替换 DOM 节点造成闪烁。
- **浮层边界**：弹出的 `Popover` / `Menu` / `Toast` 必须完全落在可见裁剪区域内，不得被舞台边缘裁断。

## 画幅与自查要点

- 推荐宽幅 `720 × 400` 至 `840 × 440`，配合 `compact={{ below: 600, width: 358, height: 360 }}`。
- `scripts/film.mjs --gate` 重点排查 `selection drift`、`cut by the crop`、`anchor drift` 和循环衔接 `loop seam`。
