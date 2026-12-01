# 手机与桌面动效（device-motion）

高仿真桌面软件窗口、手机屏幕、锁屏通知、消息会话与桌面+手机双端联动动效，适合小程序、移动 App、即时通讯与多端协同场景展示。

## 首选参考示例

- 桌面看板 + 手机锁屏联动：`examples/device-pair/`
- 手机卡片展开与回折：`examples/phone-touch/`
- 灵动岛与锁屏通知：`examples/dynamic-island/`、`examples/phones/`
- 消息对话流与滑动归档：`examples/messages/`、`examples/swipe/`
- 多窗口并排聚焦：`examples/window-row/`、`examples/overlap/`

## 设备几何规范

- **一律使用 Kit 原生外框**：`Window`、`Phone`、`LockScreen`、`Notification`、`Keyboard`、`Thread`、`Bubble`、`Stamp`、`Receipt` 均内置精确几何尺寸，**禁止手画状态栏、刘海、灵动岛或底部 Home 条**。
- **双端构图**：使用桌面窗口 + 手机卫星组合时，手机跨在窗口留白边上，绝不遮盖主指标数字；窄屏下聚焦展示手机端核心交互或上下有序重构。
- **手感自然**：移动端交互（点击展开、轻扫归档、气泡发收）需配合合理的弹簧/减速曲线（`kit/ease.ts`）与手势停顿，确保无生硬瞬移。
- 如选用「麓客+」设计系统，保持小程序清冷灰白底（`#F5F5F7`）、干净白卡与深湖绿（`#155332`）唯一主行动按钮。
