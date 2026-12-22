# 05 · 星灵工坊、设置与打包安装（`settings` Tab）

## 1. Sub-features（有哪些功能）
- **Pet Studio 皮肤与交互设置**：开关桌面悬浮星灵、切换内置/自定义 Pet Pack、缩放比例、透明度、隐私打码、3 模式主题（`system`/`dark`/`light`）、告警阈值。
- **自定义宠物包上传与校验**：上传/规范化多姿态 Pet Pack（存入 `~/.gemini/config/gemipulse/pets/<pack-id>/`），支持删除与预览。
- **配置备份/导入与健康自检**：导出/恢复用户配置（原子写入）、`/api/doctor` 本地诊断、Dropzone 导入。
- **热装与打包流水线**：编译 `bin/gemipulse-pet`、打包 `plugin/mcp/dashboard.html`、安装至 `~/.gemini/config/plugins/gemipulse/`。

## 2. How to get to it（用户入口 & 关键文件）
- **UI 入口**：GemiPulse 面板 → 顶栏 `星灵与设置`（`data-tab="settings"`）。
- **关键接口**：`GET/POST /api/pet-settings`、`GET /api/pets`、`POST /api/pets/upload`、`POST /api/pets/delete`、`GET /api/settings/backup`、`POST /api/settings/import`、`GET /api/doctor`。
- **核心文件**：`core/pet-store.mjs`、`core/dropzone.mjs`、`core/config-dir.mjs`、`core/platform.mjs`、`ui/pet-studio.js`、`ui/pet-skins.js`、`plugin/mcp/app-bundle-builder.mjs`、`scripts/install.mjs`、`scripts/install.ps1`、`scripts/install.sh`。

## 3. 怎么验证（Proof Bar）
- 跑 `npm test` + `npm run build:plugin` + `npm run install:local`（或 macOS `bash scripts/install.sh`），核验命令退出码全为 0 且 `~/.gemini/config/plugins/gemipulse/` 已更新。
- 修改设置项（如透明度/隐私打码/主题）后，回读 `~/.gemini/config/gemipulse/` 落盘配置并重启面板/浮窗，确认持久化生效且未丢失自定义宠物包。
- 调 `GET http://127.0.0.1:19527/api/health` 与 `/api/doctor`，确认本地服务仅监听回环地址 `127.0.0.1` 且诊断无报错。

## 4. Gotchas（历史踩坑）
- **重装不能清空用户自定义宠物**：`scripts/install.mjs` / `install.sh` 与 `uninstall.mjs` / `uninstall.sh`（非 `--purge`）必须完整保留 `~/.gemini/config/gemipulse/pets/` 与用户配置，切勿误删。
- **热装漏编二进制或 MCP Bundle**：只改 `ui/` 忘了 `npm run build:plugin`，或只改 `macos/` 忘了 `bash macos/build-helper.sh`，都会导致源码已改但运行态仍是旧版——统一走 `npm run install:local`（或 macOS `bash scripts/install.sh`）最稳。
- **Windows 11 跨平台安装与锁文件**：源码 `plugin/mcp_config.json` 必须保持跨平台 `"command": "node"`（严禁写死 `bash`）；安装器在写入安装态副本时自动绑定校验过的 `process.execPath` 绝对路径。所有原子写须走 `core/platform.mjs` 的 `writeFileAtomicSync`（带 `EPERM`/`EBUSY` 退避重试与降级）。
- **回环访问红线**：`core/server.mjs` 必须严格限制 `127.0.0.1`/`localhost`，严禁绑定 `0.0.0.0` 暴露本地遥测数据。
- **2026-12-22 品味评审与 CSS 债务收敛**：`ui/` 清零全部 `#6366f1`/indigo 残留与 UI Emoji；星灵预览框放大至 `108px`（宠物图 `92×92px`）；14 个开关按 3 组逻辑收拢，总开关 `desktopPetEnabled` 关闭时自动置灰并禁用依赖子组与滑块；`ui/styles.css` 收敛至统一双主题 token 架构（6,419 → 2,974 行，`!important` 46 → 4，`html[data-theme="light"]` 40 → 4），并补充 `color-scheme` 原生控件深浅色适配。
