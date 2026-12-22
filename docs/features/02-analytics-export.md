# 02 · 用量统计、导出与 Brain 诊断（`analytics` Tab）

## 1. Sub-features（有哪些功能）
- **多周期用量趋势**：`今日`（24h 分时）、`近 7 天`、`近 30 天`、`全部`、`自定义` 区间统计，含 12 月堆叠图与十字准星交互。
- **参考费用与 Cache ROI**：按模型定价表估算参考费用（`$`）与缓存节省金额（`cacheSavedUsd`）。
- **多格式报表导出**：一键导出 Markdown / CSV / Excel（`.xlsx`）账单明细。
- **只读 Brain 磁盘占用诊断**：统计 `~/.gemini/antigravity/brain/` 空间分布并支持定位目录（仅只读，不自动删文件）。

## 2. How to get to it（用户入口 & 关键文件）
- **UI 入口**：GemiPulse 面板 → 顶栏 `用量统计`（`data-tab="analytics"`）。
- **关键接口**：`GET /api/analytics`、`GET /api/export`、`GET /api/brain-stats`、`POST /api/reveal-path`。
- **核心文件**：`core/history-store.mjs`、`core/pricing.mjs`、`core/export-xlsx.mjs`、`core/brain-stats.mjs`、`ui/insights-charts.js`、`ui/modal-app.js`。

## 3. 怎么验证（Proof Bar）
- 跑 `npm test`，核验定价计算、历史聚合、Cache ROI 与导出相关用例全绿。
- 对比 `实时监控` 今日汇总与 `用量统计`「今日」口径的金额/Token 总数，确认无双口径漂移。
- 实际触发一次 `.xlsx` / `.csv` / `.md` 导出，解析落盘文件核对表头、数值精度与编码（无乱码/无 `NaN`）；Brain 诊断核对返回字节数与 `du -sh` 同量级。

## 4. Gotchas（历史踩坑）
- **看板金额与用量统计 Tab 偏差**：改定价表或聚合口径时，必须同步核对 `telemetry.mjs`、`history-store.mjs` 与 `modal-app.js` 渲染层，避免实时看板与历史 Tab 金额对不上（2026-12-14 曾修）。
- **展示参考价与 `quota_v3` 权重解耦**：展示费用走 `loadDisplayPricingTable()`（`DEFAULT < models.dev(+派生别名同步) < pricing.json`），而额度校准继续走 `loadPricingTable()`（`models.dev < DEFAULT < pricing.json`），避免官方 API 调价破坏 WLS 校准基线（2026-12-19 已落地）。
- **MCP 面板静态打包遗漏**：修改 `ui/insights-charts.js`、`ui/modal-app.js` 或 `ui/styles.css` 后，若未跑 `npm run build:plugin`，左侧离线 MCP 面板仍会渲染旧版 bundle。
- **零外部破坏性写操作**：Brain 诊断严格只读，绝不在诊断链路中提供静默清理/删除按钮。
- **Quiet Precision 信息密度（2026-12-21）**：Token/耗时甜甜圈已替换为 6px 细堆叠条；工作区会话卡片墙改为紧凑单行表（默认 Top 8 + 展开，高水位 `≥75%` 标 `/compact`）；近 12 月堆叠图与 8 周热力图默认折叠在 `#longTermTrendsDrawer` 抽屉内（展开时触发重绘）。
- **2026-12-22 品味评审与性能重构**：`GET /api/analytics` 默认 `tabScope=analytics` 不再下发 430KB `stepDetails` 与 150KB `loess`（负载降至 ~256KB），并增加按范围增量持久缓存；首屏保持左 5 列 KPI（含「本月订阅回本」Hero）+ 右 7 列 Token 分时消耗柱形图；「长期趋势与热力图」（近 12 月模型分布 + 8 周活跃热力图）紧贴 Token 柱形图下方，其下为「模型/项目/会话 + 技能/工具/命令」双栏（全墨色条+池色圆点，无嵌套滚动条）；`styles.css` 收敛时须保留 `.heatmap-*`、`.monthly-legend-item i` 与 `.em-hm-*` 样式（已设单测守卫防塌陷）。
