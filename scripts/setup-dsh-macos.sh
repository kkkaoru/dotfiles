#!/usr/bin/env bash
# Provision DeepSeek Harness on a macOS machine from this dotfiles checkout.
#
#   ./scripts/setup-dsh-macos.sh              # everything
#   ./scripts/setup-dsh-macos.sh --skip-plamo # leave the local model alone
#
# What it applies, in the order the app needs it:
#   1. $HOME/.dsh -> <repo>/.dsh. The dsh home carries the patches that turn
#      telemetry off (otel, session-telemetry-otel, desktop-product-telemetry,
#      product-analytics) and pin the UI to ja, so linking it is what applies
#      them; nothing else edits those rows.
#   2. The PLaMo translation server and its weights, via the existing
#      scripts/setup-plamo-translate.sh (macOS 14+ floors documented in
#      docs/plamo-translate-macos-versions.md).
#   3. The dsh-plamo-translate plugin in every profile that mounts a
#      sessionController (desktop, web). Headless mounts none.
#   4. Timeline (experimental task tree), from the vendored build in
#      tools/dsh-timeline. The bundle's own cordis.patch.yml inserts row
#      timeline-experimental, so listing the bundle in dsh.profile.bundles is
#      the same switch the Plugins -> More -> Timeline toggle flips; nothing
#      needs a click. The 軌跡 tab is a different, already-shipped feature.
#
# Idempotent: every step reads the state it would create first.
set -euo pipefail

REPO=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
PLUGIN="$REPO/tools/dsh-plamo-translate"
DSH_HOME="$HOME/.dsh"
SKIP_PLAMO=0
[ "${1:-}" = "--skip-plamo" ] && SKIP_PLAMO=1

say() { printf '%s\n' "$*"; }
fail() { printf 'error: %s\n' "$*" >&2; exit 1; }

# 1. The dsh home, which is where the telemetry and locale patches live.
if [ -L "$DSH_HOME" ]; then
  say "dsh home: linked -> $(readlink "$DSH_HOME")"
elif [ -d "$DSH_HOME" ]; then
  backup="$DSH_HOME.backup-$(date +%Y%m%d%H%M%S)"
  mv "$DSH_HOME" "$backup"
  ln -s "$REPO/.dsh" "$DSH_HOME"
  say "dsh home: moved the existing directory to $backup and linked"
else
  ln -s "$REPO/.dsh" "$DSH_HOME"
  say "dsh home: linked"
fi

# 2. The local PLaMo server and weights.
if [ "$SKIP_PLAMO" = 1 ]; then
  say "plamo: skipped (--skip-plamo)"
else
  "$REPO/scripts/setup-plamo-translate.sh"
fi

# 3. The plugin, in the profiles that have a session to translate.
for profile in desktop web; do
  manifest="$DSH_HOME/profiles/$profile/package.json"
  [ -f "$manifest" ] || { say "plugin: $profile profile not initialized, skipped"; continue; }
  if grep -q '"dsh-plamo-translate"' "$manifest"; then
    say "plugin: already in $profile"
  else
    dsh plugin --profile "$profile" add "$PLUGIN"
    say "plugin: added to $profile"
  fi
done

# 4. Prove the telemetry rows are the ones this home ships, rather than assume it.
for row in otel session-telemetry-otel desktop-product-telemetry product-analytics; do
  grep -q -- "- id: $row" "$DSH_HOME/cordis.patch.yml" \
    || fail "telemetry row '$row' is missing from $DSH_HOME/cordis.patch.yml"
done
say "telemetry: otel, session-telemetry-otel, desktop-product-telemetry, product-analytics disabled"

if grep -q -- "- id: locale" "$DSH_HOME/cordis.patch.yml" && grep -q "preference: ja" "$DSH_HOME/cordis.patch.yml"; then
  say "locale: ja"
else
  say "locale: warning, no ja preference in the home patch"
fi

# 5. Timeline: link the vendored bundle and list it, which mounts its row.
#    `dsh plugin add` runs pnpm and trips a pnpm store mismatch on machines whose
#    profile node_modules came from another store, so the manifest is edited
#    directly; the values it writes are the ones that command would write.
TIMELINE="$REPO/tools/dsh-timeline"
for profile in desktop web; do
  dir="$DSH_HOME/profiles/$profile"
  manifest="$dir/package.json"
  [ -f "$manifest" ] || continue
  grep -q '"@deepseek-ai/dsh-web-app"' "$manifest" \
    || { say "timeline: $profile mounts no web-app bundle, skipped"; continue; }
  node - "$manifest" "$TIMELINE" <<'JS'
const fs = require('node:fs')
const [manifestPath, target] = process.argv.slice(2)
const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
manifest.dependencies = { ...manifest.dependencies, '@deepseek-ai/dsh-timeline': `link:${target}` }
const bundles = manifest.dsh?.profile?.bundles ?? []
manifest.dsh = { ...manifest.dsh, profile: { ...manifest.dsh?.profile, bundles: bundles.includes('@deepseek-ai/dsh-timeline') ? bundles : [...bundles, '@deepseek-ai/dsh-timeline'] } }
fs.writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`)
JS
  mkdir -p "$dir/node_modules/@deepseek-ai"
  ln -sfn "$TIMELINE" "$dir/node_modules/@deepseek-ai/dsh-timeline"
  say "timeline: enabled in $profile"
done

say ""
say "Done. Start the app, then confirm:"
say "  - Plugins lists タイムライン with its toggle already on (no click needed)"
say "  - a multi-step task shows a task tree and progress bar above the message box"
say "  - curl -s -X POST -H 'content-type: application/json' -d '{\"text\":\"Hello there\"}' http://127.0.0.1:<port>/dsh-plamo-translate/translate"
say "  - lsof -nP -iTCP | grep -i otel   # must print nothing"
