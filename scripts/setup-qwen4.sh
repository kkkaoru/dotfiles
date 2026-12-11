#!/usr/bin/env bash
# Download mlx-community/Qwen4-35B-A3B-oQ4e-mtp with automatic Mac load-based pause/resume
# and symlink it into ~/.omlx/models so oMLX serves it for pi's `qwen4` / `omlx` providers.
#
#   ./scripts/setup-qwen4.sh
#   QWEN4_MODEL_DIR   checkpoint directory (default: ~/Models/Qwen4-35B-A3B-oQ4e-mtp)
#   QWEN4_REPO        Hugging Face repo (default: mlx-community/Qwen4-35B-A3B-oQ4e-mtp)
#   QWEN4_MAX_WORKERS concurrent download workers (default: 2)
set -euo pipefail
export PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"

SCRIPT_DIR=$(cd "$(dirname "$0")" && pwd)
repo="${QWEN4_REPO:-mlx-community/Qwen4-35B-A3B-oQ4e-mtp}"
models="${QWEN4_MODEL_DIR:-$HOME/Models/Qwen4-35B-A3B-oQ4e-mtp}"
max_workers="${QWEN4_MAX_WORKERS:-2}"
max_attempts="${QWEN4_MAX_ATTEMPTS:-12}"

mkdir -p "$models"

attempt=1
while [ "$attempt" -le "$max_attempts" ]; do
  echo "setup-qwen4: download attempt ${attempt}/${max_attempts} -> ${models}"
  if python3 "${SCRIPT_DIR}/load-throttle.py" \
    --watch-dir "$models" \
    --pause-load-ratio "${QWEN4_PAUSE_LOAD_RATIO:-0.75}" \
    --resume-load-ratio "${QWEN4_RESUME_LOAD_RATIO:-0.55}" \
    --min-mem-free "${QWEN4_MIN_MEM_FREE:-15}" \
    --resume-mem-free "${QWEN4_RESUME_MEM_FREE:-22}" \
    -- hf download "$repo" --local-dir "$models" --max-workers "$max_workers"; then
    break
  fi
  if [ "$attempt" -eq "$max_attempts" ]; then
    echo "setup-qwen4: download failed after ${max_attempts} attempts" >&2
    exit 1
  fi
  echo "setup-qwen4: retrying in 15s (already-downloaded files will be resumed/skipped)..." >&2
  sleep 15
  attempt=$((attempt + 1))
done

[ -f "$models/config.json" ] || {
  echo "setup-qwen4: $models has no config.json after download" >&2
  exit 1
}

omlx_models="${OMLX_MODELS_DIR:-$HOME/.omlx/models}"
model_id=$(basename "$models")
link="$omlx_models/$model_id"
mkdir -p "$omlx_models"
if [ -L "$link" ] || [ ! -e "$link" ]; then
  ln -sfn "$models" "$link"
else
  echo "setup-qwen4: $link exists and is not a symlink" >&2
  exit 1
fi

echo "qwen4 ready for oMLX: $link"
echo "pi: pi --provider qwen4 --model $model_id"
