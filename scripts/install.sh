#!/usr/bin/env bash
set -euo pipefail

for arg in "$@"; do
  case "$arg" in
    --with-app)
      echo "Note: --with-app is deprecated; GemiPulse now embeds bin/gemipulse-pet directly inside the Sidecar plugin." >&2
      ;;
    -h|--help)
      echo "Usage: bash scripts/install.sh"
      echo "  1. Runs unit tests (tests/telemetry.test.mjs) as a pre-install gate."
      echo "  2. Compiles & codesign-verifies plugin/bin/gemipulse-pet and rebuilds plugin/mcp/dashboard.html."
      echo "  3. Stages into ~/.gemini/config/plugins/.gemipulse.staging.<pid> and atomically swaps into"
      echo "     ~/.gemini/config/plugins/gemipulse (preserving ~/.gemini/config/gemipulse/pets/)."
      echo "  4. Cleanly reloads the live GemiPulse sidecar & desktop pet helper onto the new binary."
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 1
      ;;
  esac
done

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

INSTALL_APPS_DIR="${HOME}/Applications"
LEGACY_GEMIPULSE_APP="${INSTALL_APPS_DIR}/GemiPulse.app"
LEGACY_AGYPET_APP="${INSTALL_APPS_DIR}/AgyPet.app"
DIST_GEMIPULSE_APP="${REPO_ROOT}/dist/GemiPulse.app"

PLUGIN_DIR="${HOME}/.gemini/config/plugins/gemipulse"
PLUGINS_PARENT="$(dirname "${PLUGIN_DIR}")"
STAGING_DIR="${PLUGINS_PARENT}/.gemipulse.staging.$$"
BACKUP_DIR="${PLUGINS_PARENT}/.gemipulse.backup.$$"
DATA_CONFIG_DIR="${HOME}/.gemini/config/gemipulse"

LEGACY_PLUGIN_DIR="${HOME}/.gemini/config/plugins/agy-pet-monitor"
LEGACY_CONFIG_DIR="${HOME}/.gemini/config/agy-pet-monitor"

cleanup_install_tmp() {
  if [[ -n "${STAGING_DIR:-}" && -d "${STAGING_DIR}" ]]; then
    rm -rf "${STAGING_DIR}"
  fi
  if [[ -n "${BACKUP_DIR:-}" && -d "${BACKUP_DIR}" ]]; then
    rm -rf "${BACKUP_DIR}"
  fi
}
trap cleanup_install_tmp EXIT

NODE_BIN="$(command -v node || true)"
if [[ -z "${NODE_BIN}" && -x "/opt/homebrew/bin/node" ]]; then NODE_BIN="/opt/homebrew/bin/node"; fi
if [[ -z "${NODE_BIN}" && -x "/usr/local/bin/node" ]]; then NODE_BIN="/usr/local/bin/node"; fi
if [[ -z "${NODE_BIN}" ]]; then
  echo "Error: node not found in PATH, /opt/homebrew/bin/node, or /usr/local/bin/node" >&2
  exit 1
fi

echo "[1/5] Running pre-install test gate (tests/telemetry.test.mjs)..."
(cd "${REPO_ROOT}" && "${NODE_BIN}" --no-warnings --test tests/telemetry.test.mjs)

echo "[2/5] Building & verifying embedded macOS helper + MCP dashboard bundle..."
if [[ "$(uname -s)" == "Darwin" ]]; then
  bash "${REPO_ROOT}/macos/build-helper.sh"
  codesign --verify --strict "${REPO_ROOT}/plugin/bin/gemipulse-pet"
else
  echo "  Skipping macOS helper build on $(uname -s)."
fi

"${NODE_BIN}" --no-warnings "${REPO_ROOT}/plugin/mcp/app-bundle-builder.mjs" --write

echo "[3/5] Staging plugin in ${STAGING_DIR} & atomically swapping into ${PLUGIN_DIR}..."
mkdir -p "${PLUGINS_PARENT}"
if [[ -d "${LEGACY_CONFIG_DIR}" && ! -e "${DATA_CONFIG_DIR}" ]]; then
  mkdir -p "$(dirname "${DATA_CONFIG_DIR}")"
  mv "${LEGACY_CONFIG_DIR}" "${DATA_CONFIG_DIR}"
  echo "  Migrated config ${LEGACY_CONFIG_DIR} -> ${DATA_CONFIG_DIR}"
fi
mkdir -p "${DATA_CONFIG_DIR}" "${DATA_CONFIG_DIR}/pets"

find "${REPO_ROOT}/plugin" "${REPO_ROOT}/core" "${REPO_ROOT}/ui" "${REPO_ROOT}/pets" -name '.DS_Store' -delete 2>/dev/null || true

rm -rf "${STAGING_DIR}"
mkdir -p "${STAGING_DIR}"
cp -R "${REPO_ROOT}/plugin/." "${STAGING_DIR}/"
rm -f "${STAGING_DIR}/bin/launch-pet"

for dir in core ui pets; do
  if [[ -d "${REPO_ROOT}/${dir}" ]]; then
    mkdir -p "${STAGING_DIR}/${dir}"
    cp -R "${REPO_ROOT}/${dir}/." "${STAGING_DIR}/${dir}/"
  elif [[ "${dir}" != "pets" ]]; then
    echo "Error: ${REPO_ROOT}/${dir} directory missing!" >&2
    exit 1
  fi
done

for readme in "${REPO_ROOT}"/README*.md; do
  if [[ -f "${readme}" ]]; then
    cp "${readme}" "${STAGING_DIR}/"
  fi
done

find "${STAGING_DIR}" -name '.DS_Store' -delete 2>/dev/null || true

# Pin installed mcp_config.json command to resolved NODE_BIN so GUI-launched Antigravity finds Node >=22.
"${NODE_BIN}" -e '
  const fs = require("node:fs");
  const p = process.argv[1];
  const nodeBin = process.argv[2];
  if (fs.existsSync(p) && nodeBin) {
    const cfg = JSON.parse(fs.readFileSync(p, "utf8"));
    if (cfg?.mcpServers?.gemipulse?.command === "node") {
      cfg.mcpServers.gemipulse.command = nodeBin;
      fs.writeFileSync(p, JSON.stringify(cfg, null, 2) + "\n", "utf8");
    }
  }
' "${STAGING_DIR}/mcp_config.json" "${NODE_BIN}"

chmod +x "${STAGING_DIR}/bin/run-mcp.sh"
if [[ -f "${STAGING_DIR}/bin/gemipulse-pet" ]]; then
  chmod +x "${STAGING_DIR}/bin/gemipulse-pet"
  if [[ "$(uname -s)" == "Darwin" ]]; then
    codesign --verify --strict "${STAGING_DIR}/bin/gemipulse-pet"
  fi
fi

# Identify running GemiPulse sidecar PID(s) BEFORE swapping PLUGIN_DIR
# Note: Antigravity runs sidecars under "Antigravity Helper ... main.mjs", not just "node".
SIDECAR_PIDS=""
SIDECAR_CWD_TARGET="${PLUGIN_DIR}/sidecars/gemipulse"
if command -v lsof >/dev/null 2>&1 && [[ -d "${SIDECAR_CWD_TARGET}" ]]; then
  REAL_SIDECAR_CWD="$(cd "${SIDECAR_CWD_TARGET}" && pwd -P)"
  for cand_pid in $(ps -axo pid=,command= | awk '/main\.mjs/ && !/awk/ {print $1}'); do
    cand_cwd="$({ lsof -a -d cwd -p "${cand_pid}" -Fn 2>/dev/null || true; } | awk '/^n/ && !f { print substr($0, 2); f = 1 }')"
    if [[ ( "${cand_cwd}" == "${SIDECAR_CWD_TARGET}" || "${cand_cwd}" == "${REAL_SIDECAR_CWD}" ) && " ${SIDECAR_PIDS} " != *" ${cand_pid} "* ]]; then
      SIDECAR_PIDS="${SIDECAR_PIDS} ${cand_pid}"
    fi
  done
fi

if [[ -f "${DATA_CONFIG_DIR}/overlay.pid" ]]; then
  OLD_OVERLAY_PID="$(tr -d '[:space:]' < "${DATA_CONFIG_DIR}/overlay.pid" || true)"
  if [[ "${OLD_OVERLAY_PID}" =~ ^[0-9]+$ ]] && kill -0 "${OLD_OVERLAY_PID}" 2>/dev/null; then
    PARENT_CANDIDATE="$(ps -o ppid= -p "${OLD_OVERLAY_PID}" 2>/dev/null | tr -d '[:space:]' || true)"
    if [[ "${PARENT_CANDIDATE}" =~ ^[0-9]+$ && "${PARENT_CANDIDATE}" -gt 1 ]] && command -v lsof >/dev/null 2>&1; then
      PARENT_CWD="$({ lsof -a -d cwd -p "${PARENT_CANDIDATE}" -Fn 2>/dev/null || true; } | awk '/^n/ && !f { print substr($0, 2); f = 1 }')"
      if [[ "${PARENT_CWD}" == */plugins/gemipulse/sidecars/gemipulse && " ${SIDECAR_PIDS} " != *" ${PARENT_CANDIDATE} "* ]]; then
        SIDECAR_PIDS="${SIDECAR_PIDS} ${PARENT_CANDIDATE}"
      fi
    fi
  fi
fi

SWAPPED=0
if [[ -d "${PLUGIN_DIR}" && "$(uname -s)" == "Darwin" && -x "/usr/bin/python3" ]]; then
  if /usr/bin/python3 - "${STAGING_DIR}" "${PLUGIN_DIR}" <<'PY' 2>/dev/null
import ctypes, sys
libc = ctypes.CDLL(None)
RENAME_SWAP = 0x00000002
rc = libc.renamex_np(sys.argv[1].encode("utf-8"), sys.argv[2].encode("utf-8"), RENAME_SWAP)
sys.exit(0 if rc == 0 else 1)
PY
  then
    SWAPPED=1
    rm -rf "${STAGING_DIR}"
  fi
fi

if [[ "${SWAPPED}" -eq 0 ]]; then
  rm -rf "${BACKUP_DIR}"
  if [[ -e "${PLUGIN_DIR}" ]]; then
    mv "${PLUGIN_DIR}" "${BACKUP_DIR}"
  fi
  if mv "${STAGING_DIR}" "${PLUGIN_DIR}"; then
    rm -rf "${BACKUP_DIR}"
  else
    if [[ -d "${BACKUP_DIR}" && ! -e "${PLUGIN_DIR}" ]]; then
      mv "${BACKUP_DIR}" "${PLUGIN_DIR}" || true
    fi
    echo "Error: Atomic swap into ${PLUGIN_DIR} failed!" >&2
    exit 1
  fi
fi

echo "[4/5] Cleaning legacy artifacts & refreshing live desktop pet process..."
for proc in "GemiPulse" "AgyPet" "gemipulse-pet"; do
  if pgrep -x "${proc}" >/dev/null 2>&1; then
    pkill -x "${proc}" || true
  fi
done

for _ in 1 2 3 4 5 6; do
  if ! pgrep -x "gemipulse-pet" >/dev/null 2>&1; then
    break
  fi
  sleep 0.2
done
rm -f "${DATA_CONFIG_DIR}/overlay.pid"

for stale_app in "${LEGACY_GEMIPULSE_APP}" "${LEGACY_AGYPET_APP}" "${DIST_GEMIPULSE_APP}"; do
  if [[ -d "${stale_app}" ]]; then
    rm -rf "${stale_app}"
    echo "  Removed legacy ${stale_app}"
  fi
done
if [[ -d "${REPO_ROOT}/dist" ]] && [[ -z "$(ls -A "${REPO_ROOT}/dist" 2>/dev/null)" ]]; then
  rmdir "${REPO_ROOT}/dist"
fi
if [[ -d "${LEGACY_PLUGIN_DIR}" ]]; then
  rm -rf "${LEGACY_PLUGIN_DIR}"
  echo "  Removed legacy ${LEGACY_PLUGIN_DIR}"
fi

# Clean up any lingering detached install.sh subshells from older runs
for stale_sh in $(ps -axo pid=,ppid=,command= | awk -v self="$$" '$2 == 1 && $1 != self && /bash.*scripts\/install\.sh/ {print $1}'); do
  kill -TERM "${stale_sh}" 2>/dev/null || true
done

# Never signal/kill Antigravity's Sidecar main.mjs here: killing only gemipulse-pet + touching
# pet_settings.json lets an active Sidecar's scheduleOverlayRespawn / watcher relaunch the new
# binary cleanly with GEMIPULSE_PARENT_PID=<sidecarPid>.
PET_SETTINGS_FILE="${DATA_CONFIG_DIR}/pet_settings.json"
if [[ -f "${PET_SETTINGS_FILE}" ]]; then
  touch "${PET_SETTINGS_FILE}"
fi

PET_ENABLED="true"
if [[ -f "${PET_SETTINGS_FILE}" ]]; then
  PET_ENABLED="$("${NODE_BIN}" -e '
    const fs = require("node:fs");
    try {
      const s = JSON.parse(fs.readFileSync(process.argv[1], "utf8"));
      process.stdout.write(s.desktopPetEnabled === false ? "false" : "true");
    } catch {
      process.stdout.write("true");
    }
  ' "${PET_SETTINGS_FILE}")"
fi

if [[ "$(uname -s)" == "Darwin" && "${PET_ENABLED}" == "true" && "${GEMIPULSE_NO_OVERLAY:-0}" != "1" && -x "${PLUGIN_DIR}/bin/gemipulse-pet" ]]; then
  if [[ -n "${SIDECAR_PIDS// /}" ]]; then
    echo "  Waiting for active GemiPulse Sidecar (PID ${SIDECAR_PIDS}) to respawn gemipulse-pet..."
    for _ in $(seq 1 18); do
      if pgrep -x "gemipulse-pet" >/dev/null 2>&1; then
        break
      fi
      sleep 0.25
    done
    if ! pgrep -x "gemipulse-pet" >/dev/null 2>&1 && [[ -f "${PET_SETTINGS_FILE}" ]]; then
      touch "${PET_SETTINGS_FILE}"
      for _ in 1 2 3 4 5 6 7 8; do
        if pgrep -x "gemipulse-pet" >/dev/null 2>&1; then
          break
        fi
        sleep 0.25
      done
    fi
  fi

  if ! pgrep -x "gemipulse-pet" >/dev/null 2>&1; then
    AGY_MAIN_PID="$(
      ps -axo pid=,command= | awk '/Antigravity\.app\/Contents\/MacOS\/Antigravity([[:space:]]|$)/ && !/Helper/ && !/awk/ && !f { print $1; f = 1 }'
    )"
    if [[ -z "${AGY_MAIN_PID}" ]]; then
      AGY_MAIN_PID="$({ pgrep -x "Antigravity" 2>/dev/null || true; } | awk 'NR==1 { print }')"
    fi
    if [[ -n "${AGY_MAIN_PID}" ]]; then
      echo "  No active GemiPulse Sidecar; launching ${PLUGIN_DIR}/bin/gemipulse-pet with GEMIPULSE_PARENT_PID=${AGY_MAIN_PID}..."
    else
      echo "  No active GemiPulse Sidecar; launching ${PLUGIN_DIR}/bin/gemipulse-pet standalone..."
    fi
    (
      cd "${PLUGIN_DIR}"
      if [[ -n "${AGY_MAIN_PID}" ]]; then
        export GEMIPULSE_PARENT_PID="${AGY_MAIN_PID}"
      fi
      exec nohup "${PLUGIN_DIR}/bin/gemipulse-pet" </dev/null >/dev/null 2>&1
    ) &
    disown $! 2>/dev/null || true
    for _ in 1 2 3 4 5 6 7 8; do
      if pgrep -x "gemipulse-pet" >/dev/null 2>&1 && [[ -f "${DATA_CONFIG_DIR}/overlay.pid" ]]; then
        break
      fi
      sleep 0.25
    done
  fi
fi

echo "[5/5] Installation complete:"
echo "  Plugin: ${PLUGIN_DIR}"
echo "  Helper: ${PLUGIN_DIR}/bin/gemipulse-pet"
echo "  Config: ${DATA_CONFIG_DIR} (pets/ preserved)"
if pgrep -x "gemipulse-pet" >/dev/null 2>&1; then
  echo "  Live Pet PID(s): $(pgrep -x "gemipulse-pet" | tr '\n' ' ')"
fi
if [[ -n "${SIDECAR_PIDS// /}" ]]; then
  echo "  Sidecar: Active (PID ${SIDECAR_PIDS}) — reload plugin/window in Antigravity to load updated Sidecar JS."
fi
echo "Note: Reads only official local SQLite & transcript files and uses Antigravity sidecar_sdk / MCP Apps."
