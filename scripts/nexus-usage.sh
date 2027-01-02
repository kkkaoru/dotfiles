#!/usr/bin/env bash
# Nexus plan usage (monthly and rolling-window limits) from Fireworks nexusPlanUsage.
set -euo pipefail
PATH="/opt/homebrew/bin:/usr/local/bin:${PATH}"
key=$(plutil -extract fireworks.key raw -o - "$HOME/.pi/agent/auth.json" 2>/dev/null || true)
[ -n "$key" ] || exit 1
user=$(jq -r '.userName // empty' "$HOME/.nexus/minted-key.json" 2>/dev/null || true)
[ -n "$user" ] || user="accounts/kkk4oru/users/kkk4oru"
curl --silent --fail --max-time 20 -H "Authorization: Bearer $key" "https://api.fireworks.ai/v1/$user/nexusPlanUsage"
