# 04 · 桌面悬浮星灵与 Pure-AX 跳会话

## 1. Sub-features（有哪些功能）
- **Sidecar 托管无 `.app` 悬浮星灵**：内嵌单文件 macOS 二进制 `plugin/bin/gemipulse-pet`，支持 60fps 弹簧物理、多姿态动画、摸头杀、拖拽抛掷、透明度与隐私打码、透明区点击穿透。
- **主会话状态头顶气泡**：实时感知主会话「完成」「待确认」与迟滞阈值告警。
- **Pure-AX Direct Navigation 跳会话**：点击星灵头顶气泡，通过纯 macOS 无障碍 DOM 直驱直接切回对应 Antigravity 会话（支持跨项目与折叠项目），不撑开右侧 Aux Pane。

## 2. How to get to it（用户入口 & 关键文件）
- **用户入口**：桌面悬浮窗本体（右键/悬浮气泡/点击弹窗）、`星灵与设置` Tab 开关控制。
- **关键接口**：`GET /api/events`、`POST /api/focus-conversation`、`GET /api/focus-conversation/wait`、`GET /api/health`。
- **核心文件**：`macos/GemiPulseOverlay.swift`、`macos/build-helper.sh`、`ui/pet.html`、`ui/pet-rig.js`、`ui/pet.css`、`core/server.mjs`。

## 3. 怎么验证（Proof Bar）
- 修改 Swift 后必须运行 `bash macos/build-helper.sh` + `bash scripts/install.sh` 重新编译热装并重启守护进程，确认 `plugin/bin/gemipulse-pet` 时间戳更新。
- 真机实测 3 场景：① 重启 Antigravity 后零预热首次点击气泡跳转；② 跨项目/折叠项目会话点击跳转；③ 跳转后右侧 Aux Pane 未被强行撑开。
- 真机检查浮窗文本无截断、无假「待确认」误报、透明边距可正常穿透点击下层窗口。

## 4. Gotchas（历史踩坑）
- **左侧 MCP App 无跳转权限**：左侧边栏 `Plugins → ✦ GemiPulse` 是离线 MCP App，无权调用 `window.sidecar.ui.toggleConversation`（2026-12-14 实测）。
- **隐藏 `modalWindow` 抢消费事件**：旧链路中隐藏的 `modalWindow` 会抢先消费 `/api/focus-conversation/wait` 导致点击无反应（2026-12-14 已定位，2026-12-15 已切 Pure-AX 根治）。
- **废弃 `toggleConversation` 与 `Cmd+K` 模拟**：Antigravity 官方 `toggleConversation` 会固定展开右侧 Aux Pane 且不响应 `{ openAuxPane: false }`，切勿回退到该旧方案（2026-12-15 已用 Pure-AX 替代）。
- **浮窗截断与假待确认**：修改气泡文案或状态判定逻辑后，必须真机核对长标题截断与空闲会话不误报「待确认」（2026-12-10/11 已修）。
