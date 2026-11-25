#!/usr/bin/env bash
set -euo pipefail

PURGE=0
for arg in "$@"; do
  case "$arg" in
    --purge) PURGE=1 ;;
    -h|--help)
      echo "Usage: bash scripts/uninstall.sh [--purge]"
      echo "  Removes ~/.gemini/config/plugins/gemipulse (and any legacy .app / agy-pet-monitor artifacts)."
      echo "  --purge  Also removes ~/.gemini/config/gemipulse (user settings & custom pets)."
      exit 0
      ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 1
      ;;
  esac
done

APP_PATH="${HOME}/Applications/GemiPulse.app"
PLUGIN_DIR="${HOME}/.gemini/config/plugins/gemipulse"
CONFIG_DIR="${HOME}/.gemini/config/gemipulse"

LEGACY_APP_PATH="${HOME}/Applications/AgyPet.app"
LEGACY_PLUGIN_DIR="${HOME}/.gemini/config/plugins/agy-pet-monitor"
LEGACY_CONFIG_DIR="${HOME}/.gemini/config/agy-pet-monitor"

for proc in "gemipulse-pet" "GemiPulse" "AgyPet"; do
  if pgrep -x "${proc}" >/dev/null 2>&1; then
    echo "Stopping running ${proc}..."
    pkill -x "${proc}" || true
    sleep 1
  fi
done

for target in "${APP_PATH}" "${LEGACY_APP_PATH}" "${PLUGIN_DIR}" "${LEGACY_PLUGIN_DIR}"; do
  if [[ -d "${target}" ]]; then
    rm -rf "${target}"
    echo "Removed ${target}"
  fi
done

rm -f "${CONFIG_DIR}/overlay.pid"

if [[ "${PURGE}" -eq 1 ]]; then
  for cfg in "${CONFIG_DIR}" "${LEGACY_CONFIG_DIR}"; do
    if [[ -d "${cfg}" ]]; then
      rm -rf "${cfg}"
      echo "Purged ${cfg}"
    fi
  done
else
  echo "Preserved user config & custom pets at ${CONFIG_DIR} (pass --purge to remove)."
fi

echo "Uninstall complete."
