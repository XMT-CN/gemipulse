# 01 · 实时监控与额度校准（`live` Tab）

## 1. Sub-features（有哪些功能）
- **实时监控看板**：今日/当前会话消耗、主/子代理拆解（`agentSplit`）、真实墙钟活跃时长（区间并集）、SSE 增量刷新。
- **5h / 7d 额度池与燃尽预测**：`Ultra`/`Pro` 双池（`gemini` / `claudeGpt`）剩余百分比、燃尽速率、倒计时、拼车模式车友消耗估算。
- **1 屏快速校准**：粘贴官方 `View Usage` 文本或写入 `quota_snapshot.json`，双点 EMA 自适应与账本归档（配合 `gemipulse-quota-sync`）。

## 2. How to get to it（用户入口 & 关键文件）
- **UI 入口**：GemiPulse 面板 → 顶栏 `实时监控`（`data-tab="live"`），右侧 Sidecar 或左侧 `Plugins → ✦ GemiPulse`。
- **关键接口**：`GET /api/state`、`GET /api/brief`（`<100 Token` Agent 决策摘要，支持 `?format=text`）、MCP `get_quota_brief`、`GET /api/events`（SSE）、`POST /api/refresh`、`POST /api/quota/parse`、`POST /api/quota/calibrate`。
- **核心文件**：`core/conv-db.mjs`、`core/telemetry.mjs`、`core/quota.mjs`、`core/brief.mjs`、`ui/modal.html`、`ui/modal-app.js`。

## 3. 怎么验证（Proof Bar）
- 跑 `npm test`（`node --no-warnings --test tests/telemetry.test.mjs`），确认额度、倒计时、拼车回归用例全绿。
- 校准改动须用真实校准账本（`~/.gemini/config/gemipulse/calibration_history.jsonl`）跑无未来信息回测，核对 5h/7d 倒计时 MAE 与剩余百分比收敛。
- 回读 `/api/state` 与桌面悬浮窗弹窗，确认两处今日金额、Token、剩余额度与倒计时 100% 一致；校准后核对落盘配置/账本文件确已原子更新。

## 4. Gotchas（历史踩坑）
- **SQLite 原地 UPDATE 漏检**：`queryConvDbIncremental` 曾漏检原地更新导致桌面弹窗统计虚高及 Fork 子代理重复计数（2026-12-09 已修）。
- **`side question` 不入库**：Antigravity 的 `side question` 不写入主会话 `gen_metadata` 表，不计入 GemiPulse Token 统计，属上游边界（2026-12-10 实测）。
- **拼车滞后与分位线塌陷**：车友高频同时在线易致分位线塌陷低估周容量；两次校准间若默认车友消耗 `0%` 会导致 5h/7d 进度滞后（2026-12-10/16 已修）。
- **倒计时与 OCR 跨周期**：空闲 100% 池严禁虚跑倒计时；OCR 解析周重置时间漏天数会导致误归档脏记录（2026-12-15/18 已修）。
- **`/compact` 检查点调用与 Fork 防重**：`steps` 表 `step_type = 23` 的 `metadata.f9` 携带独立压缩 LLM 用量，需按 `responseId` 与 `gen_metadata` 去重且不干扰 `tTurns` 尾部对齐（2026-12-19 已修，解析缓存升级为 `v6`）。
- **面向人看的指标禁黑话**：拼车与额度看板提示必须用大白话，不暴露内部算法术语（`taste.md` 2026-12-10 否决记录；2026-12-21 Quiet Precision 重构已移除 WLS/RMSE 副标，Hero 额度置顶，空闲 100% 备选池自动折叠单行，上下文窗口 `<75%` 默认单行折叠）。
- **2026-12-22 品味评审重构**：420px 窄栏必须保持 `.tab-pane > * { flex-shrink: 0; }` 防卡片高度挤压裁剪；池卡片固定顺序（Gemini 首位、Claude/GPT 次位，靠 `N 个会话在用`/`近期 N 个会话` 标注活跃度，不再按最近写入来回跳位）；拼车新增 `carpool.forecast` 个人份额触顶早于重置推算；顶栏移除无标签 `%` 跳动胶囊；`/api/brief` 修复 `cur.usd` 真实消费与稳定 `pool`，新增紧凑 `share`（超前触顶时）与 `todo`（最多 2 条需处理会话）。
