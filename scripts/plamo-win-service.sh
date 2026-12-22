#!/usr/bin/env bash
# Run my-win's PLaMo translation server on its Radeon GPU and keep it up, managed over SSH: the
# Windows Pi sessions then always find it warm instead of spawning one on their first translation.
#
#   ./scripts/plamo-win-service.sh install|start|stop|status|reload
#
# The server runs in the PlamoTranslateStart scheduled task (scripts/plamo-win-start.ps1) with
# llama.cpp's Vulkan backend: all layers on the RX 6900 XT (RDNA 2), flash attention on, six
# threads matching the Ryzen 5 3600's physical cores. install copies the launcher to my-win and
# registers the task; reload copies an updated launcher and restarts it.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
HOST="${PLAMO_WIN_SSH_HOST:-my-win}"
PORT="${PLAMO_PORT:-18555}"
TASK="PlamoTranslateStart"
DATA_DIR=".local/share/plamo-translate"

ssh_win() { ssh -o BatchMode=yes -o ConnectTimeout=10 "$HOST" "$@"; }

# Forward-slash Windows path, the form cmd.exe and PowerShell -File both accept.
win_data() {
  local home
  home="$(ssh_win 'echo %USERPROFILE%' | tr -d '\r')"
  printf '%s/%s' "${home//\\//}" "$DATA_DIR"
}

ready() {
  ssh_win "curl -sf -m 2 http://127.0.0.1:${PORT}/v1/models" >/dev/null 2>&1
}

wait_ready() {
  for _ in $(seq 1 120); do
    ready && return 0
    sleep 0.5
  done
  echo "plamo-win: started but http://127.0.0.1:${PORT}/v1/models never answered" >&2
  return 1
}

copy_launcher() {
  local data
  data="$(win_data)"
  ssh_win 'if not exist %USERPROFILE%\.local\share\plamo-translate mkdir %USERPROFILE%\.local\share\plamo-translate' || true
  scp -q "${SCRIPT_DIR}/plamo-win-start.ps1" "${HOST}:${data}/plamo-win-start.ps1"
}

install_task() {
  local data
  data="$(win_data)"
  ssh_win "powershell -NoProfile -ExecutionPolicy Bypass -File \"${data}/plamo-win-start.ps1\" -InstallTask"
}

# `schtasks /end` ends the task's process tree; no taskkill, so a server started outside the task
# is left alone instead of being killed.
stop_server() {
  ssh_win "schtasks /end /tn ${TASK}" >/dev/null 2>&1 || true
}

start_server() {
  ssh_win "schtasks /run /tn ${TASK}" >/dev/null
  wait_ready
}

case "${1:-}" in
  install)
    stop_server
    copy_launcher
    install_task
    start_server
    echo "plamo-win serving on ${HOST}:127.0.0.1:${PORT}"
    ;;
  start)
    if ready; then
      echo "plamo-win already serving on ${HOST}:127.0.0.1:${PORT}"
    else
      start_server
      echo "plamo-win serving on ${HOST}:127.0.0.1:${PORT}"
    fi
    ;;
  stop)
    stop_server
    echo "plamo-win stopped"
    ;;
  reload)
    stop_server
    copy_launcher
    start_server
    echo "plamo-win reloaded and serving on ${HOST}:127.0.0.1:${PORT}"
    ;;
  status)
    if ready; then
      echo "plamo-win: serving on ${HOST}:127.0.0.1:${PORT}"
    else
      echo "plamo-win: not serving on ${HOST}:127.0.0.1:${PORT}"
      exit 1
    fi
    ssh_win "schtasks /query /tn ${TASK} /fo list" | iconv -f CP932 -t UTF-8 2>/dev/null | tr -d '\r' || true
    ;;
  *)
    echo "usage: $(basename "$0") install|start|stop|status|reload" >&2
    exit 2
    ;;
esac
