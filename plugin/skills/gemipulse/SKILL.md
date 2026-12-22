---
name: gemipulse
description: GemiPulse v3.6.0 — 跨平台（macOS & Windows 11）Antigravity 官方内置侧边栏 Gemini 酱伴侣、Sidecar 托管无 App 桌面悬浮星灵与 SQLite-first 本地用量遥测插件。包含 4-Tab 交互面板（实时监控、用量统计含 12 月堆叠图与 Cache ROI、调用明细与多模型 LOESS 性能拟合、星灵工坊与设置）、Markdown/CSV/Excel(.xlsx) 多格式导出、只读 Brain 磁盘占用诊断、一键粘贴 View Usage 校准，以及桌面星灵透明度/隐私打码/迟滞阈值告警控制。Keywords - GemiPulse, Gemini 酱, Windows 11, 桌面悬浮星灵, 桌宠, 用量监控, Token 统计, Cache ROI, LOESS, 多格式导出, Brain 诊断, 隐私打码, 透明度, 额度校准, Pet Studio, sidecar, open_usage_dashboard, get_usage_analytics.
---

# GemiPulse

**GemiPulse (v3.6.0)** 是面向 Antigravity 的跨平台（**macOS & Windows 11**）内置侧边栏（Aux Pane）伴侣、**Sidecar 托管式悬浮星灵**与 **SQLite-first** 本地只读用量遥测插件，通过官方 `sidecar_sdk` 与 **MCP Apps** 协议运行，仅读取官方本地 SQLite（`~/.gemini/antigravity/conversation_summaries.db`、`~/.gemini/antigravity/conversations/*.db`）与转录文件（`~/.gemini/antigravity/brain/<uuid>/.system_generated/logs/transcript.jsonl`）。

## 快速打开侧边栏面板

- 点击 Antigravity 右侧辅助栏中的 **[GemiPulse](sidecar://gemipulse/gemipulse/)** 即可在 IDE 内打开内置侧边栏面板（支持 4-Tab 面板、实时星灵舞台、Pet Studio、桌面悬浮星灵开关与一键额度校准）。
- 也可通过 MCP 工具 `open_usage_dashboard` 在全局对话框中打开 **GemiPulse**。

## v3.6.0 核心能力

1. **4-Tab 重构面板与窄侧边栏自适应（`280px–360px` 至全屏）**：
   - **实时监控（Live）**：4-Tile Bento KPI（实时速率 `tok/s`、TTFT、Cache ROI 省钱、当前会话费用/上下文占比）+ 5 段固定槽位上下文进度条（含压缩标记）+ 4 池 OLS 燃尽回归预测 + 实时主/子代理树。
   - **用量统计（Analytics）**：支持 `今日 / 3天 / 7天 / 15天 / 30天 / 3个月 / 全部 / 自定义` 分段快捷时间筛选、额度池与客户端来源（App / IDE / CLI）筛选，内置自适应分时/按日/热力图趋势、**12 个月模型堆叠柱状图**、3 合 1 模型/项目/会话排行榜及 **Markdown / CSV / Excel (.xlsx)** 一键导出。
   - **调用明细（Steps & LOESS）**：支持搜索、异常标签筛选（`slow_ttft`、`low_cache`、`high_cost`、`long_ctx`、`compressed`）、单步时序瀑布抽屉，以及 **多模型 Cleveland LOESS 性能拟合曲线（含 95% 置信区间）**。
   - **星灵与设置（Studio & Settings）**：整合 Pet Studio（含透明度和低额度告警阈值控制）、**一键粘贴/截屏 Vision OCR 对齐 View Usage**、UI 缩放（`0.85×–1.25×`）、JSON 配置备份/恢复、**只读 Brain 磁盘占用诊断**（支持 Finder 定位，绝无删除按钮）与 Doctor 自检。
2. **零独立 `.app` 的 Sidecar 托管悬浮星灵 (`bin/gemipulse-pet`)**：
   - 无需安装 `~/Applications/GemiPulse.app`！开启 Antigravity 插件后，Sidecar 会自动拉起并守护内置的单文件 macOS 透明悬浮窗 `bin/gemipulse-pet`（异常退出或更新重装后自动退避重拉），并在插件退出时自动回收。
   - 支持悬停只读 Mini-HUD、**零权限剪贴板截屏原生 Vision OCR 自动同步官方额度**（截屏 View Usage 后自动解析 4 池余量并追加至 `~/.gemini/config/gemipulse/calibration_history.jsonl`，结合近 14 天 EWLS 在线加权拟合持续收敛预算）、胶囊漂移提醒标（`≥ 2h` 或 `≥ \$15` 未同步显示 `↻`）、同步 **隐私打码模式（Privacy Blur）**、**面板透明度调节（`35%–100%`）**、5pt 迟滞 + 30 分钟冷却的低额度提醒，以及 60fps 弹簧物理形变与实时 IDE 状态联动（`thinking`、`tool`、`swarm`、`high_burn`、`rest`、`done`、`sleep`）。
3. **SQLite-first 本地遥测、区间并集真实活跃时长与高价值指标**：
   - 增量读取本地 SQLite（支持 `busy_timeout` + 只读 immutable 自动回退及跨午夜缓存失效），精准统计单模型明细、参考费用（`estimatedCostUsd`）、**Cache ROI（`cacheRoi`）** 与 **主/子代理 Token 拆解（`agentSplit`）**，并通过区间并集（Interval Union）计算去重后的真实物理墙钟活跃时长。
4. **多姿态星灵动画与 Pet Studio**：
   - 支持多姿态 **Pet Pack**（`gemini-neko-tan`、`gemini-ichimaru` 及自定义图包 `~/.gemini/config/gemipulse/pets/<pack-id>/`）与 **3 模式主题切换**（`system` / `dark` / `light`）。
5. **MCP 工具**：
   - `open_usage_dashboard`：在全局视图打开 **GemiPulse**（`view`: `overview` | `model` | `session`，`range`: `today` | `3d` | `7d` | `15d` | `30d` | `90d` | `all` | `custom`）。
   - `get_usage_analytics`：返回结构化用量统计、Cache ROI、项目排行、月度堆叠趋势、LOESS 拟合与模型池燃尽预测摘要。
   - `calibrate_quota`：仅面板内可见（`visibility: ["app"]`），支持结构化参数或直接传入 `rawText`（View Usage 粘贴文本）保存校准至 `~/.gemini/config/gemipulse/quota_config.json`。

## 安装与卸载

```bash
# 跨平台（Windows 11 / macOS / Linux）
npm run install:local       # 跑单测、按平台构建产物、打包 MCP 面板并安装至 ~/.gemini/config/plugins/gemipulse
npm run uninstall:local     # 移除插件（默认保留 ~/.gemini/config/gemipulse 下的自定义宠物与设置）
# Windows 11 PowerShell 亦可用：.\scripts\install.ps1 / .\scripts\uninstall.ps1
# macOS 仍兼容：bash scripts/install.sh / bash scripts/uninstall.sh
```

## 合规说明

GemiPulse 严格遵循本地只读原则：仅读取官方本地 SQLite 数据库、转录文件与 `~/.gemini/config/gemipulse/` 下的用户配置，并使用 Antigravity 官方 `sidecar_sdk` 与 MCP Apps 协议，不修改 `~/.gemini/config/config.json`。
