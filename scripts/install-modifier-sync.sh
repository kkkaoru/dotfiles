#!/bin/bash
#
# Build and install the per-user modifier-sync LaunchAgent.
#
#   install-modifier-sync.sh --if-needed   Build only when sources changed.
#   install-modifier-sync.sh --force       Rebuild and restart the agent.
#
# The agent needs Input Monitoring and Accessibility permission. Those grants are
# per-machine and cannot be copied with the dotfiles checkout.

set -euo pipefail

DOTPATH=$(cd "$(dirname "$0")/.." && pwd)
TOOL_DIR="${DOTPATH}/tools/modifier-sync"
APP_BUNDLE="${HOME}/Applications/Modifier Sync.app"
APP_EXECUTABLE="${APP_BUNDLE}/Contents/MacOS/modifier-sync"
BINARY="${HOME}/.local/bin/modifier-sync"
PLIST="${HOME}/Library/LaunchAgents/com.kkkaoru.modifier-sync.plist"
DOMAIN="gui/$(id -u)"
LABEL="com.kkkaoru.modifier-sync"
MODE="${1:---if-needed}"

if [[ "$(uname)" != "Darwin" ]]; then
  exit 0
fi

if ! command -v swift >/dev/null 2>&1; then
  echo "modifier-sync: Swift toolchain not found; skipping install" >&2
  exit 0
fi

needs_install=0
if [[ ! -x "${APP_EXECUTABLE}" || ! -L "${BINARY}" || ! -f "${PLIST}" ]]; then
  needs_install=1
elif find "${TOOL_DIR}/Sources" "${TOOL_DIR}/Package.swift" "${TOOL_DIR}/Resources" \
  "${TOOL_DIR}/launchd" -newer "${APP_EXECUTABLE}" -print -quit | grep -q .; then
  needs_install=1
fi

if [[ "${MODE}" == "--force" || "${needs_install}" == "1" ]]; then
  make -C "${TOOL_DIR}" install
elif ! launchctl print "${DOMAIN}/${LABEL}" >/dev/null 2>&1; then
  launchctl bootstrap "${DOMAIN}" "${PLIST}"
fi

if "${BINARY}" status; then
  exit 0
fi

echo
echo "modifier-sync: grant Input Monitoring and Accessibility to:"
echo "  ${APP_BUNDLE}"
echo "The app asks macOS for both on launch. If it is not listed, open its"
echo "menu bar icon and choose Open Input Monitoring or Open Accessibility."
echo "Then restart with: make -C ${TOOL_DIR} restart"
