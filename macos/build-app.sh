#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

APP_DIR="${PROJECT_DIR}/dist/GemiPulse.app"
CONTENTS_DIR="${APP_DIR}/Contents"
MACOS_DIR="${CONTENTS_DIR}/MacOS"
RESOURCES_DIR="${CONTENTS_DIR}/Resources"
BUNDLE_APP_DIR="${RESOURCES_DIR}/app"

SWIFT_SRC="${SCRIPT_DIR}/GemiPulseOverlay.swift"
PLIST_SRC="${SCRIPT_DIR}/Info.plist"
BINARY_OUT="${MACOS_DIR}/GemiPulse"

echo "==> Building GemiPulse.app bundle at ${APP_DIR}"

mkdir -p "${MACOS_DIR}" "${BUNDLE_APP_DIR}"

cp "${PLIST_SRC}" "${CONTENTS_DIR}/Info.plist"
printf 'APPL????' > "${CONTENTS_DIR}/PkgInfo"

# Copy core/, ui/, and pets/ into Resources/app whenever present
if [ -d "${PROJECT_DIR}/core" ]; then
  rm -rf "${BUNDLE_APP_DIR}/core"
  cp -R "${PROJECT_DIR}/core" "${BUNDLE_APP_DIR}/core"
  echo "    Bundled core/ -> Contents/Resources/app/core"
else
  echo "    Note: core/ not present yet; skipping copy (runtime fallback will check dev path)"
fi

if [ -d "${PROJECT_DIR}/ui" ]; then
  rm -rf "${BUNDLE_APP_DIR}/ui"
  cp -R "${PROJECT_DIR}/ui" "${BUNDLE_APP_DIR}/ui"
  echo "    Bundled ui/ -> Contents/Resources/app/ui"
else
  echo "    Note: ui/ not present yet; skipping copy (runtime fallback will check cwd)"
fi

if [ -d "${PROJECT_DIR}/pets" ]; then
  rm -rf "${BUNDLE_APP_DIR}/pets"
  cp -R "${PROJECT_DIR}/pets" "${BUNDLE_APP_DIR}/pets"
  echo "    Bundled pets/ -> Contents/Resources/app/pets"
else
  echo "    Note: pets/ not present yet; skipping copy"
fi

ARCH="$(uname -m)"
echo "==> Compiling GemiPulseOverlay.swift with /usr/bin/swiftc (${ARCH})"
EXTRA_SWIFTC_FLAGS=()
CLT_SWIFT_INC="/Library/Developer/CommandLineTools/usr/include/swift"
TMP_VFS_DIR=""
cleanup_tmp() {
  if [ -n "${TMP_VFS_DIR}" ] && [ -d "${TMP_VFS_DIR}" ]; then
    rm -rf "${TMP_VFS_DIR}"
  fi
}
trap cleanup_tmp EXIT

if [ -f "${CLT_SWIFT_INC}/module.modulemap" ] && [ -f "${CLT_SWIFT_INC}/bridging.modulemap" ]; then
  if grep -q "module SwiftBridging" "${CLT_SWIFT_INC}/module.modulemap" && grep -q "module SwiftBridging" "${CLT_SWIFT_INC}/bridging.modulemap"; then
    TMP_VFS_DIR="$(mktemp -d)"
    : > "${TMP_VFS_DIR}/empty.modulemap"
    cat > "${TMP_VFS_DIR}/vfs-overlay.yaml" <<EOF
{
  "version": 0,
  "case-sensitive": false,
  "roots": [
    {
      "name": "${CLT_SWIFT_INC}",
      "type": "directory",
      "contents": [
        {
          "name": "module.modulemap",
          "type": "file",
          "external-contents": "${TMP_VFS_DIR}/empty.modulemap"
        }
      ]
    }
  ]
}
EOF
    EXTRA_SWIFTC_FLAGS+=(-vfsoverlay "${TMP_VFS_DIR}/vfs-overlay.yaml")
    echo "    Applied temporary VFS overlay for duplicate CLT SwiftBridging modulemap"
  fi
fi

/usr/bin/swiftc \
  -O \
  -parse-as-library \
  -target "${ARCH}-apple-macosx13.0" \
  "${EXTRA_SWIFTC_FLAGS[@]}" \
  -framework AppKit \
  -framework WebKit \
  -framework Foundation \
  "${SWIFT_SRC}" \
  -o "${BINARY_OUT}"

chmod +x "${BINARY_OUT}"

echo "==> Codesigning ${APP_DIR} (ad-hoc)"
codesign --force --deep --sign - "${APP_DIR}"

echo "==> Verifying binary architecture & signature"
FILE_INFO="$(file "${BINARY_OUT}")"
echo "    ${FILE_INFO}"
echo "${FILE_INFO}" | grep -q "Mach-O.*${ARCH}"

codesign --verify --deep --strict --verbose=2 "${APP_DIR}"

echo "==> Build succeeded: ${APP_DIR}"
