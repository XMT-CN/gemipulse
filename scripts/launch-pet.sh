#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"
PLUGIN_HELPER="${HOME}/.gemini/config/plugins/gemipulse/bin/gemipulse-pet"
REPO_HELPER="${REPO_ROOT}/plugin/bin/gemipulse-pet"
CONFIG_DIR="${HOME}/.gemini/config/gemipulse"

mkdir -p "${CONFIG_DIR}"

if [[ -x "${REPO_HELPER}" ]]; then
  TARGET_BIN="${REPO_HELPER}"
elif [[ -x "${PLUGIN_HELPER}" ]]; then
  TARGET_BIN="${PLUGIN_HELPER}"
else
  echo "[gemipulse] gemipulse-pet helper not found at ${REPO_HELPER} or ${PLUGIN_HELPER}." >&2
  echo "[gemipulse] Run: bash \"${SCRIPT_DIR}/install.sh\"" >&2
  exit 1
fi

echo "[gemipulse] Note: Normally the Antigravity Sidecar spawns gemipulse-pet automatically."
echo "[gemipulse] Launching standalone helper: ${TARGET_BIN}"
GEMIPULSE_APP_DIR="${REPO_ROOT}" exec "${TARGET_BIN}" "$@"
