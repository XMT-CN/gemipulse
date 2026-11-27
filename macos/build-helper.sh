#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"

SWIFT_SRC="${SCRIPT_DIR}/GemiPulseOverlay.swift"
PLIST_SRC="${SCRIPT_DIR}/Info.plist"
BIN_DIR="${PROJECT_DIR}/plugin/bin"
BINARY_OUT="${BIN_DIR}/gemipulse-pet"

mkdir -p "${BIN_DIR}"

ARCH="$(uname -m)"
echo "==> Compiling GemiPulseOverlay.swift into ${BINARY_OUT} (${ARCH})"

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
  -framework Vision \
  -Xlinker -sectcreate -Xlinker __TEXT -Xlinker __info_plist -Xlinker "${PLIST_SRC}" \
  "${SWIFT_SRC}" \
  -o "${BINARY_OUT}"

chmod +x "${BINARY_OUT}"

echo "==> Codesigning ${BINARY_OUT} (ad-hoc)"
codesign --force --sign - "${BINARY_OUT}"

echo "==> Verifying binary architecture & signature"
FILE_INFO="$(file "${BINARY_OUT}")"
echo "    ${FILE_INFO}"
echo "${FILE_INFO}" | grep -q "Mach-O.*${ARCH}"

codesign --verify --strict --verbose=2 "${BINARY_OUT}"

echo "==> Build succeeded: ${BINARY_OUT}"
