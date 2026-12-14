#!/usr/bin/env bash
# Check the parts of my-win-update.sh that can run anywhere: tracked config is copied into
# ~/.pi/agent, machine state beside it survives, and a dirty checkout is not pulled.
set -euo pipefail
repo=$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")/.." && pwd -P)
fixture=$(mktemp -d)
trap 'rm -rf -- "$fixture"' EXIT
fail() { printf 'FAIL: %s\n' "$*" >&2; exit 1; }

dot="$fixture/dot"
home="$fixture/home"
mkdir -p "$dot/scripts" "$dot/.pi/agent/themes" "$home/.pi/agent/themes"
cp "$repo/scripts/my-win-update.sh" "$dot/scripts/"
printf '{"theme":"new"}\n' > "$dot/.pi/agent/settings.json"
printf '{"models":1}\n' > "$dot/.pi/agent/models.json"
printf '{"mcp":1}\n' > "$dot/.pi/agent/mcp.json"
printf 'agents\n' > "$dot/.pi/agent/AGENTS.md"
printf 'ollama\n' > "$dot/.pi/agent/ollama-cloud.json"
printf '{"theme":"old"}\n' > "$home/.pi/agent/settings.json"
printf 'secret\n' > "$home/.pi/agent/auth.json"
printf 'session\n' > "$home/.pi/agent/sessions"
printf 'theme\n' > "$dot/.pi/agent/themes/dracula.json"
# A real repository, so the dirty-checkout branch is exercised rather than skipped.
git -C "$dot" init -q
git -C "$dot" add -A
git -C "$dot" -c user.email=t@t -c user.name=t commit -qm init --no-verify
# Stub bun and winget so the upgrade steps skip instead of reaching the network. Git stays real,
# because the dirty-checkout branch below needs it.
mkdir -p "$fixture/bin"
printf '#!/bin/sh\nexit 1\n' > "$fixture/bin/bun"
printf '#!/bin/sh\nexit 1\n' > "$fixture/bin/winget"
chmod +x "$fixture/bin/bun" "$fixture/bin/winget"
# Reuse this shell: on Windows `bash` on PATH is the WSL launcher, which has no distribution.
run() { HOME="$home" PATH="$fixture/bin:$PATH" "${BASH:-bash}" "$dot/scripts/my-win-update.sh" "$@"; }
run > "$fixture/run.log" 2>&1 || fail "update run failed: $(cat "$fixture/run.log")"

cmp "$dot/.pi/agent/settings.json" "$home/.pi/agent/settings.json" || fail 'settings not synced'
cmp "$dot/.pi/agent/models.json" "$home/.pi/agent/models.json" || fail 'models not synced'
cmp "$dot/.pi/agent/themes/dracula.json" "$home/.pi/agent/themes/dracula.json" || fail 'theme not synced'
[ "$(cat "$home/.pi/agent/auth.json")" = secret ] || fail 'touched machine auth state'
[ "$(cat "$home/.pi/agent/sessions")" = session ] || fail 'touched machine sessions'
grep -q 'pi config: settings.json updated' "$home/.local/state/my-win-update.log" || fail 'no config log line'

# A checkout with local edits must be reported and left alone, not merged or reset.
printf 'dirty\n' > "$dot/dirty.txt"
run > "$fixture/dirty.log" 2>&1 || fail "dirty run failed: $(cat "$fixture/dirty.log")"
grep -q 'local changes, not pulling' "$home/.local/state/my-win-update.log" \
  || fail "dirty checkout pulled: $(tail -n 4 "$home/.local/state/my-win-update.log")"

[ -f "$dot/dirty.txt" ] || fail 'dirty file removed'
rm -f -- "$dot/dirty.txt"

# A checkout whose only divergence is a commit upstream amended is drift: reset it instead of
# reporting a failed pull on every run.
origin="$fixture/origin.git"
git init -q --bare "$origin"
git -C "$dot" remote add origin "$origin"
git -C "$dot" push -q --no-verify origin HEAD:master
run > "$fixture/tracked.log" 2>&1 || fail "tracking run failed: $(cat "$fixture/tracked.log")"
upstream="$fixture/upstream"
git clone -q "$origin" "$upstream"
printf 'amended\n' > "$upstream/amended.txt"
git -C "$upstream" add -A
git -C "$upstream" -c user.email=t@t -c user.name=t commit -q --amend -m amended --no-verify
git -C "$upstream" push -q --no-verify --force origin HEAD:master
run > "$fixture/amended.log" 2>&1 || fail "amended run failed: $(cat "$fixture/amended.log")"
grep -q 'reset to origin/master' "$home/.local/state/my-win-update.log" \
  || fail "amended commit not reset: $(tail -n 3 "$home/.local/state/my-win-update.log")"
[ -f "$dot/amended.txt" ] || fail 'amended commit not applied'

# A real local commit is work, not drift: once upstream also moves, report the divergence and
# leave the checkout alone.
printf 'local\n' > "$dot/local.txt"
git -C "$dot" add -A
git -C "$dot" -c user.email=t@t -c user.name=t commit -qm local --no-verify
printf 'moved\n' > "$upstream/moved.txt"
git -C "$upstream" add -A
git -C "$upstream" -c user.email=t@t -c user.name=t commit -qm moved --no-verify
git -C "$upstream" push -q --no-verify origin HEAD:master
run > "$fixture/local.log" 2>&1 || fail "local run failed: $(cat "$fixture/local.log")"
grep -q 'local commits on top of origin/master' "$home/.local/state/my-win-update.log" \
  || fail "local commit not reported: $(tail -n 3 "$home/.local/state/my-win-update.log")"
[ -f "$dot/local.txt" ] || fail 'local commit discarded'

run --status > "$fixture/status.log" 2>&1 || fail 'status failed'
grep -q '^pi: ' "$fixture/status.log" || fail 'status missing pi line'

if "${BASH:-bash}" "$dot/scripts/my-win-update.sh" --bogus >/dev/null 2>&1; then fail 'accepted a bad flag'; fi
printf 'ok\n'
