# 03 · 调用明细与 LOESS 性能拟合（`steps` Tab）

## 1. Sub-features（有哪些功能）
- **单步调用明细表**：逐轮展示会话模型、输入/输出/缓存 Token、估算费用与耗时，支持筛选定位高耗轮次。
- **Decode TPS 与多模型 LOESS 拟合**：计算生成吞吐（tokens/s）并按模型绘制局部加权回归（LOESS）趋势曲线，观察不同模型在不同上下文长度下的真实速度衰减。
- **模型目录归一化**：统一映射 Antigravity 新旧模型代号（如 Neon / Helium / Carbon / Pro / Flash）及展示名。

## 2. How to get to it（用户入口 & 关键文件）
- **UI 入口**：GemiPulse 面板 → 顶栏 `调用明细`（`data-tab="steps"`）。
- **关键接口**：`GET /api/state`、`GET /api/analytics`。
- **核心文件**：`core/decode-tps.mjs`、`core/loess.mjs`、`core/model-catalog.mjs`、`ui/insights-charts.js`、`ui/modal-app.js`。

## 3. 怎么验证（Proof Bar）
- 跑 `npm test`，确认 `decode-tps`、`loess` 与 `model-catalog` 单测通过。
- 在空数据、单点数据、极端长上下文（>200K）样本下验证 LOESS 曲线不抛 `NaN`/`Infinity` 且图表容器不溢出。
- 宿主新增模型名（如 Hydrogen → Helium）时，核对 `model-catalog.mjs` 与 `pricing.mjs` 均已覆盖，不落入未知模型 `$0` 静默漏算。

## 4. Gotchas（历史踩坑）
- **新模型代号漏配导致费用归零**：宿主切换新模型名（如 2026-12-19 Helium 上线）时，若只改目录未改 `pricing.mjs`，调用明细能看到轮次但费用与燃尽预测会静默偏低。
- **前端大列表渲染卡顿**：调用明细动辄数万轮，切 Tab 或筛选时必须避免一次性全量 DOM 渲染，严防拖垮 Sidecar WebView。
- **双端文件同步**：所有指标计算留在 `core/`，前端只做展示与过滤，避免在 `modal-app.js` 里重复写一套口径。
- **2026-12-22 拆包懒加载与会话归组**：调用明细与 LOESS 拆至独立接口 `GET /api/analytics/steps`（MCP shim 同步拦截转发 `get_steps_analytics`），仅进入「明细」Tab 时懒加载（~16–28ms）；首字延迟/生成速率诊断条从「实时」迁入「明细」顶部；明细表支持「按会话分组」切换、左侧会话色带与连续重复标题降噪，缓存列仅 `<50%` 标红。
