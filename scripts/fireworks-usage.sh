#!/usr/bin/env bash
# Fireworks AI remaining account balance from firectl account get (gateway GetBalance).
set -euo pipefail
PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:${PATH}"
key=$(plutil -extract fireworks.key raw -o - "$HOME/.pi/agent/auth.json" 2>/dev/null || true)
[ -n "$key" ] || exit 1
account=$(curl --silent --fail --max-time 20 -H "Authorization: Bearer $key" https://api.fireworks.ai/v1/accounts | jq -r '.accounts[0].name // empty' | sed 's#^accounts/##')
[ -n "$account" ] || account=kkk4oru
out=$("$HOME/.local/bin/firectl" -a "$account" --api-key "$key" account get 2>/dev/null || true)
balance=$(printf '%s' "$out" | sed -n 's/^Balance: USD \([0-9][0-9.]*\).*/\1/p' | head -n 1)
if [ -z "$balance" ]; then
  # Fallback to the account balance REST endpoint if firectl is unavailable.
  balance=$(curl --silent --fail --max-time 20 -H "Authorization: Bearer $key" "https://api.fireworks.ai/v1/accounts/$account/balance" | jq -r '(.money.units // "0") + "." + (((.money.nanos // 0) / 1000000000) | tostring | .[2:4] // "00")' 2>/dev/null || true)
fi
[ -n "$balance" ] || exit 1
awk -v b="$balance" 'BEGIN{printf "$%.2f\n", b}'
