# GemiPulse

[English](README.md) | [简体中文](README.zh-CN.md)

**GemiPulse v3.5.0** 是一款面向 **Antigravity** 的跨平台（**macOS & Windows 11**）内置侧边栏（Aux Pane）伴侣与 **SQLite-first** 本地只读用量遥测插件。通过官方 `sidecar_sdk` 与 **MCP Apps** 协议将交互式星灵舞台、实时用量看板与 **Pet Studio** 无缝嵌入 Antigravity 侧边栏；在 macOS 上并由 Sidecar 自动守护内嵌式单文件桌面悬浮星灵（`bin/gemipulse-pet`），无需单独安装 `.app`。

## 核心特性

- **零独立 `.app` 的 Sidecar 托管悬浮星灵**：在 macOS 上，Antigravity Sidecar 会自动拉起并守护内嵌单文件二进制 `plugin/bin/gemipulse-pet`（更新重装后自动退避恢复），支持 60fps 弹簧挤压拉伸物理、步速耦合行走、摸头杀、拖拽重力抛掷与透明边距点击穿透。
- **SSE 实时推送与毫秒级增量缓存（`/api/events`）**：Sidecar 与本地服务共享单一定时轮询与 SSE 推送流，SQLite 按增量行读取，刷新与状态同步顺滑不阻塞。
- **SQLite-first 遥测与高价值指标**：仅读取官方本地 SQLite（`conversation_summaries.db`、`conversations/*.db`）与转录文件（`transcript.jsonl`），支持参考费用估算（`$`）、**缓存节省金额（`cacheSavedUsd`）**、**主/子代理拆解（`agentSplit`）**、**区间并集（Interval Union）真实墙钟活跃时长**，以及 `今日`（24 小时分时）、`近 7 天`、`近 30 天`、`全部` 与 `自定义` 区间趋势图。
- **燃尽预测与 1 屏快速校准**：支持 `Ultra` / `Pro` 套餐参考估算、实时消耗速率（`burnRateUsdPerHour`）与预计触顶预警（`estExhaustHours` / `willExhaustBeforeReset`），提供双点 EMA 预算自适应学习、`resetAt` 自动重置及外部快照（`quota_snapshot.json`）兼容。
- **丰富多姿态皮肤与 Pet Studio**：支持多姿态 **Pet Pack**（`idle`、`idle2`、`walk1`、`walk_pass`、`walk2`、`wave`、`happy`、`thinking`、`tool`、`sit`、`stretch`、`cheer`、`pat`、`dizzy`、`drag`、`sleep`）、IDE 实时状态响应（Swarm 伴飞星、工具爆发、久坐伸懒腰提醒）与 **3 模式主题切换**（`system` / `dark` / `light`）。

## 合规与架构说明

GemiPulse 仅读取官方本地 SQLite 与转录文件（`~/.gemini/antigravity/conversation_summaries.db`、`~/.gemini/antigravity/conversations/*.db`、`~/.gemini/antigravity/brain/<uuid>/.system_generated/logs/transcript.jsonl`），用户配置以原子写入方式保存在 `~/.gemini/config/gemipulse/`，独立服务严格限制回环源（`127.0.0.1` / `localhost`）访问，并使用 Antigravity 官方 `sidecar_sdk` / MCP Apps 协议，无需修改 `~/.gemini/config/config.json`。

## 快速安装

环境要求：**macOS 或 Windows 11**、**Node.js `>= 22.0.0`**（macOS 需 Xcode Command Line Tools 的 `swiftc` 编译内嵌 `bin/gemipulse-pet`）。

### Windows 11（PowerShell）

```powershell
git clone https://github.com/your-org/gemipulse.git
cd gemipulse

# 跨平台一键安装至 %USERPROFILE%\.gemini\config\plugins\gemipulse
# （自动跑单测、打包 MCP 面板、绑定本机 Node >=22 路径并保留自定义宠物）
.\scripts\install.ps1
# 或直接：npm run install:local
```

### macOS / Linux

```bash
git clone https://github.com/your-org/gemipulse.git
cd gemipulse

# 编译内嵌 bin/gemipulse-pet、打包 MCP 面板、清理旧版独立 .app，
# 并安装插件至 ~/.gemini/config/plugins/gemipulse（完整保留 ~/.gemini/config/gemipulse/pets/）
npm run install:local
# （仍兼容 bash scripts/install.sh）
```

## 目录结构

```text
gemipulse/
├── core/        # 增量 SQLite-first 遥测、费用与缓存节省、额度燃尽预测、宠物存储、HTTP+SSE 服务
├── ui/          # GemiPulse 面板/浮窗界面、Pet Studio、十字准星交互图表与弹簧物理动画引擎
├── macos/       # Swift AppKit + WebKit 单文件悬浮窗源码与 build-helper.sh
├── plugin/      # Antigravity Sidecar (sidecars/gemipulse/)、内嵌 bin/gemipulse-pet、MCP App 与 Skill
├── pets/        # 内置 Gemini 酱宠物包 (gemini-neko-tan, gemini-ichimaru, gemini-neko-pixel, gemini-ichimaru-pixel)
├── scripts/     # install.sh, uninstall.sh, launch-pet.sh
├── docs/        # CUSTOM_PETS.md (Pet Pack 多姿态规范)
├── examples/    # 开箱即用的自定义宠物包示例
└── tests/       # Node 单元测试
```

## Pet Studio 与自定义宠物包

在 GemiPulse 面板中打开 **Pet Studio** 即可开关 **桌面悬浮星灵**、切换皮肤、调整缩放比例、切换主题或上传自定义宠物包。

手动安装社区宠物包时，将其放入 `~/.gemini/config/gemipulse/pets/<pack-id>/`（需包含 `pet.json`）：
- 完整规范：[`docs/CUSTOM_PETS.md`](docs/CUSTOM_PETS.md)
- 示例模板：[`examples/custom-pet-pack/`](examples/custom-pet-pack/)

## `quota_snapshot.json` 格式

若在 `~/.gemini/config/gemipulse/quota_snapshot.json` 写入外部合法快照，将优先展示（`sourceMode: "snapshot"`）：

```json
{
  "updatedAt": "2026-11-25T10:00:00Z",
  "pools": {
    "gemini": {
      "fiveHour": { "remainingPct": 100, "resetAt": "2026-11-25T15:00:00Z" },
      "weekly": { "remainingPct": 91.4, "resetAt": "2026-12-02T10:00:00Z" }
    },
    "claudeGpt": {
      "fiveHour": { "remainingPct": 100, "resetAt": "2026-11-25T15:00:00Z" },
      "weekly": { "remainingPct": 42.0, "resetAt": "2026-11-28T17:00:00Z" }
    }
  }
}
```

## 开发与测试

```bash
npm test                     # 运行遥测、定价、额度与服务单元测试
npm start                    # 启动本地 HTTP + SSE 服务（127.0.0.1:19527）
npm run build:plugin         # 重新打包 plugin/mcp/dashboard.html
bash macos/build-helper.sh   # 重新编译内嵌 plugin/bin/gemipulse-pet
```

## 卸载

```bash
# 跨平台卸载（Windows 11 / macOS / Linux，默认保留用户配置与自定义宠物）
npm run uninstall:local
# Windows PowerShell 亦可用：.\scripts\uninstall.ps1 [-purge]

# 连同用户配置与自定义宠物一并清除
node scripts/uninstall.mjs --purge
```

## 开源协议

[MIT](LICENSE)
