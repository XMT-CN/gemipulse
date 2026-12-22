# GemiPulse Feature Map（功能地图与实证验收索引）

> 用途：把 `core/`、`ui/`、`macos/`、`plugin/` 上百万字节的代码压缩为 5 张 30–40 行小卡片。  
> **规则**：改动任何功能前，先只读对应那一页卡片；改完按卡片里的 **Proof Bar（实证副作用）** 验真，并同步更新卡片里的 Gotchas 再汇报。

## 模块卡片导航

| 卡片 | 覆盖范围 | 核心源码 |
| :--- | :--- | :--- |
| [01-live-quota.md](01-live-quota.md) | 实时监控 Tab、SQLite 增量遥测、5h/7d 额度与拼车校准 | `core/quota.mjs`, `core/telemetry.mjs`, `core/conv-db.mjs` |
| [02-analytics-export.md](02-analytics-export.md) | 用量统计 Tab、12 月堆叠/Cache ROI、多格式导出、Brain 磁盘诊断 | `core/history-store.mjs`, `core/pricing.mjs`, `core/export-xlsx.mjs`, `core/brain-stats.mjs`, `ui/insights-charts.js` |
| [03-steps-loess.md](03-steps-loess.md) | 调用明细 Tab、单步 Token/耗时明细、Decode TPS 与多模型 LOESS 拟合 | `core/decode-tps.mjs`, `core/loess.mjs`, `core/model-catalog.mjs`, `ui/modal-app.js` |
| [04-desktop-pet-ax.md](04-desktop-pet-ax.md) | 桌面悬浮星灵、Pure-AX 直驱跳会话、完成/待确认头顶气泡 | `macos/GemiPulseOverlay.swift`, `ui/pet.html`, `ui/pet-rig.js`, `core/server.mjs` |
| [05-pet-studio-settings.md](05-pet-studio-settings.md) | 星灵与设置 Tab、自定义宠物包、配置备份导入、热装与 MCP 打包 | `core/pet-store.mjs`, `core/dropzone.mjs`, `ui/pet-studio.js`, `scripts/install.sh` |

## 通用 Proof Bar（严禁仅凭“接口 200”或“改完代码”宣布通过）
1. **单测全绿 + 变异自检**：必跑 `npm test`（核验退出码 0 且用例数未缩水）；核心算法/状态机改动需临时注入 3–5 个假 Bug 验真无空真假绿灯后再还原。
2. **双入口一致性**：安装态变更须执行 `bash scripts/install.sh`（或按需 `npm run build:plugin` / `bash macos/build-helper.sh`）热装到 `~/.gemini/config/plugins/gemipulse/`，确认 **Sidecar 看板、离线 MCP 面板、桌面悬浮星灵** 三处关键数字一致。
3. **真实副作用回读**：配置/校准/导出变更必须回读落盘文件（`~/.gemini/config/gemipulse/` 或导出的 `.xlsx`/`.csv`/`.md`），不轻信内存态返回值。
4. **实机真实点击与悬停视觉验收（`npm run verify:ui`）**：任何 UI/样式/图表/交互改动完成后，必跑 `npm run verify:ui`（热装后可加 `--installed` 直测安装态 `~/.gemini/config/plugins/gemipulse`），真实点击 4 个 Tab 及全部子 Tab/筛选器/抽屉/下钻/菜单、真实鼠标悬停核验 `#globalTooltip.is-visible`（含额度监控周套餐总额度、拼车份额、热力图、趋势图等）、核验 420px 窄栏与 1280px 宽屏浅/深色 `0` 报错，并由主模型 `read_file` 亲验关键截图后再宣布通过。
