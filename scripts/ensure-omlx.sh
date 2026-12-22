#!/bin/bash
# Start the managed oMLX server if it is not already healthy.

set -euo pipefail

OMLX_CLI="${OMLX_CLI:-/Applications/oMLX.app/Contents/MacOS/omlx-cli}"
PORT="${OMLX_PORT:-8891}"
HEALTH="http://127.0.0.1:${PORT}/health"
BONSAI_ID="${BONSAI_MODEL_ID:-Ternary-Bonsai-2-27B-mlx-2bit}"
BONSAI_SRC="${BONSAI_MODEL_DIR:-$HOME/Models/Ternary-Bonsai-2-27B-mlx-2bit}"

# oMLX only scans model dirs at start. Link local checkpoints first, or a healthy
# server that started earlier answers 404 for newly downloaded models.
link_local_model() {
  local id="$1"
  local src="$2"
  local link="$HOME/.omlx/models/$id"
  if [ -f "$src/config.json" ]; then
    mkdir -p "$HOME/.omlx/models"
    if [ ! -e "$link" ] || [ -L "$link" ]; then
      ln -sfn "$src" "$link"
    fi
  fi
}

serving_model() {
  local id="$1"
  curl -sf --max-time 2 -H "Authorization: Bearer ${OMLX_API_KEY:-omlx}" \
    "http://127.0.0.1:${PORT}/v1/models" | grep -F -q "$id"
}

link_local_model "$BONSAI_ID" "$BONSAI_SRC"

if curl -sf --max-time 2 "$HEALTH" >/dev/null; then
  needs_restart=0
  if [ -f "$BONSAI_SRC/config.json" ] && ! serving_model "$BONSAI_ID"; then
    needs_restart=1
  fi
  if [ "$needs_restart" -eq 0 ]; then
    exit 0
  fi
  "$OMLX_CLI" restart --timeout 180
  exit 0
fi

if [ ! -x "$OMLX_CLI" ]; then
  echo "ensure-omlx: missing ${OMLX_CLI}" >&2
  exit 1
fi

if ! "$OMLX_CLI" start --timeout 180; then
  # omlx-cli can report a control timeout while oMLX.app is still finishing cold launch.
  for _ in $(seq 1 30); do
    if curl -sf --max-time 2 "$HEALTH" >/dev/null; then
      exit 0
    fi
    sleep 1
  done
  exit 1
fi
