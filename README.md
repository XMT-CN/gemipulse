# GemiPulse

[English](README.md) | [简体中文](README.zh-CN.md)

**GemiPulse v3.5.0** is a cross-platform (**macOS & Windows 11**) **Antigravity** built-in sidecar companion & **SQLite-first** local usage telemetry plugin. It embeds an interactive Gemini-chan companion stage, real-time analytics dashboard, and **Pet Studio** inside Antigravity's auxiliary pane via `sidecar_sdk` and **MCP Apps**, and on macOS automatically supervises an embedded single-binary floating desktop companion (`bin/gemipulse-pet`)—no separate `.app` bundle required.

## Features

- **Zero-App Sidecar-Managed Floating Companion**: On macOS, the Sidecar automatically spawns and supervises the embedded single-binary helper `plugin/bin/gemipulse-pet` (with automatic backoff respawn across updates) featuring 60fps spring squash-and-stretch physics, velocity-coupled walking, head-pat reactions, drag-and-throw gravity, and click-through transparent padding.
- **Instant SSE Live Push (`/api/events`)**: Both the Sidecar and standalone local server stream live state updates over a single shared SSE loop (`<10ms` event push on settings/quota updates) with incremental SQLite delta reads.
- **SQLite-First Telemetry & Benchmark Analytics**: Reads only official local SQLite (`conversation_summaries.db`, `conversations/*.db`) and transcript files (`transcript.jsonl`) for official-parity token/context counts, **Prompt Cache `$` Saved (`cacheSavedUsd`)**, **Main vs Subagent/Swarm Split (`agentSplit`)**, **Interval-Union wall-clock active duration**, and dynamic `today` (24h) / `7d` / `30d` / `all` / `custom` charts.
- **Burn-Rate Forecast & 1-Screen Quota Calibration**: Tracks `Ultra` / `Pro` reference tiers, live `$/h` burn rate (`burnRateUsdPerHour`), and time-to-exhaustion predictions (`estExhaustHours` / `willExhaustBeforeReset`), with a 4-row quick-calibration form, two-point EMA budget learning, auto-reset rollover, and external `quota_snapshot.json` support.
- **Rich Multi-Pose Skins & Pet Studio**: Supports multi-pose **Pet Pack** manifests (`idle`, `idle2`, `walk1`, `walk_pass`, `walk2`, `wave`, `happy`, `thinking`, `tool`, `sit`, `stretch`, `cheer`, `pat`, `dizzy`, `drag`, `sleep`), live IDE mood reactions (`swarm` orbiting stars, `tool` bursts, `rest` stretch reminders), and 3-mode theme switching (`system` / `dark` / `light`).

## Compliance & Architecture

GemiPulse reads only official local SQLite & transcript files (`~/.gemini/antigravity/conversation_summaries.db`, `~/.gemini/antigravity/conversations/*.db`, and `~/.gemini/antigravity/brain/<uuid>/.system_generated/logs/transcript.jsonl`), stores user preferences atomically under `~/.gemini/config/gemipulse/`, restricts standalone HTTP CORS to loopback origins (`127.0.0.1` / `localhost`), and uses Antigravity `sidecar_sdk` / MCP Apps without modifying `~/.gemini/config/config.json`.

## Quick Install

Requirements: **macOS or Windows 11**, **Node.js `>= 22.0.0`** (macOS also needs Xcode Command Line Tools `swiftc` to compile `bin/gemipulse-pet`).

### Windows 11 (PowerShell)

```powershell
git clone https://github.com/your-org/gemipulse.git
cd gemipulse

# Installs plugin -> %USERPROFILE%\.gemini\config\plugins\gemipulse (preserving user pets & settings)
.\scripts\install.ps1
# or: npm run install:local
```

### macOS / Linux

```bash
git clone https://github.com/your-org/gemipulse.git
cd gemipulse

# Builds embedded bin/gemipulse-pet + MCP dashboard.html, cleans legacy .app bundles,
# and installs plugin -> ~/.gemini/config/plugins/gemipulse (preserving ~/.gemini/config/gemipulse/pets/)
npm run install:local
# (bash scripts/install.sh remains supported)
```

## Directory Structure

```text
gemipulse/
├── core/        # Incremental SQLite-first telemetry, pricing, quota burn-rate, pet store, HTTP+SSE server
├── ui/          # GemiPulse dashboard/pet UI, Pet Studio, interactive crosshair charts & spring animation rig
├── macos/       # Swift AppKit + WebKit floating helper source & build-helper.sh
├── plugin/      # Antigravity Sidecar (sidecars/gemipulse/), embedded bin/gemipulse-pet, MCP App & skill
├── pets/        # Built-in Gemini-chan Pet Packs (gemini-neko-tan, gemini-ichimaru, gemini-neko-pixel, gemini-ichimaru-pixel)
├── scripts/     # install.sh, uninstall.sh, launch-pet.sh
├── docs/        # CUSTOM_PETS.md (Pet Pack multi-pose specification)
├── examples/    # Working custom-pet-pack starter
└── tests/       # Node test suite
```

## Pet Studio & Custom Pet Packs

Open **Pet Studio** in GemiPulse to toggle the **Desktop Floating Pet**, switch skins, adjust scale, switch themes (`system` / `dark` / `light`), or upload custom assets.

To install a community Pet Pack manually, place it in `~/.gemini/config/gemipulse/pets/<pack-id>/` with a `pet.json` manifest:
- Full specification: [`docs/CUSTOM_PETS.md`](docs/CUSTOM_PETS.md)
- Starter example: [`examples/custom-pet-pack/`](examples/custom-pet-pack/)

## `quota_snapshot.json` Schema

If you maintain an external quota snapshot at `~/.gemini/config/gemipulse/quota_snapshot.json`, GemiPulse prioritizes it (`sourceMode: "snapshot"`):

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

## Development & Testing

```bash
npm test                     # Run telemetry, pricing, quota & server unit tests
npm start                    # Start local HTTP + SSE server (127.0.0.1:19527)
npm run build:plugin         # Rebuild plugin/mcp/dashboard.html
bash macos/build-helper.sh   # Rebuild embedded plugin/bin/gemipulse-pet helper
```

## Uninstall

```bash
# Remove ~/.gemini/config/plugins/gemipulse (and any legacy .app bundles)
# Preserves ~/.gemini/config/gemipulse user settings & custom pets
bash scripts/uninstall.sh

# Also remove ~/.gemini/config/gemipulse
bash scripts/uninstall.sh --purge
```

## License

[MIT](LICENSE)
