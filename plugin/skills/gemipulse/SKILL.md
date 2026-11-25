---
name: gemipulse
description: GemiPulse v3.2.0 — Antigravity 官方内置侧边栏 Gemini 酱伴侣、Sidecar 托管无 App 桌面悬浮星灵与 SQLite-first 本地用量遥测插件。当用户想打开 GemiPulse 侧边栏面板、开关或定制桌面悬浮星灵、查看分时/多日动态用量趋势与参考费用($)、缓存节省费用/主从分布/高频工具调用、切换皮肤或主题、或校准 5h/周剩余额度与燃尽预测时使用。Keywords - GemiPulse, Gemini 酱, 桌面悬浮星灵, 桌宠, 用量监控, Token 统计, 参考费用, 缓存节省, 额度校准, Pet Studio, sidecar, open_usage_dashboard, get_usage_analytics.
---

# GemiPulse

**GemiPulse (v3.2.0)** 是面向 Antigravity 的内置侧边栏（Aux Pane）伴侣、**Sidecar 托管式 macOS 悬浮星灵**与 **SQLite-first** 本地只读用量遥测插件，通过官方 `sidecar_sdk` 与 **MCP Apps** 协议运行，仅读取官方本地 SQLite（`~/.gemini/antigravity/conversation_summaries.db`、`~/.gemini/antigravity/conversations/*.db`）与转录文件（`~/.gemini/antigravity/brain/<uuid>/.system_generated/logs/transcript.jsonl`）。

## 快速打开侧边栏面板

- 点击 Antigravity 右侧辅助栏中的 **[GemiPulse](sidecar://gemipulse/gemipulse/)** 即可在 IDE 内打开内置侧边栏面板（支持完整的用量统计、实时星灵舞台、Pet Studio、桌面悬浮星灵开关与额度校准）。
- 也可通过 MCP 工具 `open_usage_dashboard` 在全局对话框中打开 **GemiPulse**。

## v3.2 核心能力

1. **零独立 `.app` 的 Sidecar 托管悬浮星灵 (`bin/gemipulse-pet`)**：
   - 无需安装 `~/Applications/GemiPulse.app`！开启 Antigravity 插件后，Sidecar 会自动拉起并守护内置的单文件 macOS 透明悬浮窗 `bin/gemipulse-pet`（异常退出或更新重装后自动退避重拉），并在插件退出时自动回收。
   - 在 **Pet Studio** 顶部可随时开关 **「桌面悬浮星灵」**（`desktopPetEnabled`），也可通过右键/托盘菜单随时隐藏或交互。
   - 支持 60fps 弹簧物理形变、步速耦合行走、摸头杀、投喂星糖、连戳眩晕与基于 `/api/events` SSE 推送的实时 IDE 状态联动（`thinking`、`tool`、`swarm`、`high_burn`、`rest`、`done`、`sleep`）。
2. **SQLite-first 本地遥测、区间并集真实活跃时长与高价值指标**：
   - 增量读取本地 SQLite 与 `transcript.jsonl`，精准统计单模型明细、参考费用（`estimatedCostUsd`）、**缓存节省金额（`cacheSavedUsd`）**、**主/子代理 Token 与费用拆解（`agentSplit`）**，并通过区间并集（Interval Union）计算去重后的真实物理墙钟活跃时长。
   - 用量柱状图随时间范围自动联动：`今日` 展示 **24 小时分时用量**，`近 7 天`/`近 30 天`/`全部`/`自定义` 动态展示对应天数的趋势柱状图。
3. **剩余额度估算、燃尽预测与快速校准**：
   - 支持 `Ultra` / `Pro` 套餐参考估算、实时滚动窗口消耗速率（`burnRateUsdPerHour`）与预计触顶时间（`estExhaustHours` / `willExhaustBeforeReset`），并在校准后按真实新增费用自动扣减、到点自动重置及双点 EMA 自适应修正预算。
4. **多姿态星灵动画与 Pet Studio**：
   - 支持多姿态 **Pet Pack**（`idle`、`idle2`、`walk1`、`walk_pass`、`walk2`、`wave`、`happy`、`thinking`、`tool`、`sit`、`stretch`、`cheer`、`pat`、`dizzy`、`drag`、`sleep`）、**3 模式主题切换**（`system` / `dark` / `light`）及自定义图包上传（`~/.gemini/config/gemipulse/pets/<pack-id>/`）。
5. **MCP 工具**：
   - `open_usage_dashboard`：在全局视图打开 **GemiPulse**（`view`: `overview` | `model` | `session`，`range`: `today` | `7d` | `30d` | `all` | `custom`）。
   - `get_usage_analytics`：返回结构化用量统计、缓存节省费用、主从拆解与模型池燃尽预测摘要。
   - `calibrate_quota`：仅面板内可见（`visibility: ["app"]`），保存校准参数至 `~/.gemini/config/gemipulse/quota_config.json`。

## 安装与卸载

```bash
bash scripts/install.sh     # 编译内嵌 helper、打包 MCP 面板并安装至 ~/.gemini/config/plugins/gemipulse
bash scripts/uninstall.sh   # 移除插件（默认保留 ~/.gemini/config/gemipulse 下的自定义宠物与设置）
```

## 合规说明

GemiPulse 严格遵循本地只读原则：仅读取官方本地 SQLite 数据库、转录文件与 `~/.gemini/config/gemipulse/` 下的用户配置，并使用 Antigravity 官方 `sidecar_sdk` 与 MCP Apps 协议，不修改 `~/.gemini/config/config.json`。
