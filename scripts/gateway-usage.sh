#!/usr/bin/env bash
# Cloudflare Workers AI Gateway usage for the last 24h, falling back to 30d when 24h is empty.
set -euo pipefail
PATH="/opt/homebrew/bin:/usr/local/bin:${PATH}"
repo=$(cd "$(dirname "$0")/.." && pwd)
secret=$(bash "$repo/scripts/secrets.sh" decrypt gateway-cost 2>/dev/null || true)
field() { printf '%s' "$secret" | plutil -extract "$1" raw -o - - 2>/dev/null || true; }
account="${CLOUDFLARE_ACCOUNT_ID:-$(field accountId)}"
token="${CLOUDFLARE_API_TOKEN:-$(field token)}"
gateway=$(plutil -extract pi-gateway-cost.gateway raw -o - "$HOME/.pi/agent/settings.json" 2>/dev/null || true)
[ -n "$account" ] && [ -n "$token" ] && [ -n "$gateway" ] || exit 1
ask() {
  printf 'authorization: Bearer %s\n' "$1" |
    curl --silent --max-time 20 -H @- -H 'content-type: application/json' --data "$2" -w '\n%{http_code}' https://api.cloudflare.com/client/v4/graphql
}
window() {
  local hours="$1" start end query body answer cost
  start=$(date -u -v-"${hours}"H +%Y-%m-%dT%H:%M:%S.000Z)
  end=$(date -u +%Y-%m-%dT%H:%M:%S.000Z)
  query=$(printf '{ viewer { accounts(filter: { accountTag: "%s" }) { aiGatewayRequestsAdaptiveGroups(limit: 1, filter: { gateway: "%s", datetime_geq: "%s", datetime_leq: "%s" }) { count sum { cost } } } } }' "$account" "$gateway" "$start" "$end")
  body=$(jq -nc --arg q "$query" '{query: $q}')
  answer=$(ask "$token" "$body")
  if [ "$(printf '%s' "$answer" | tail -n 1)" = 401 ] && command -v wrangler >/dev/null 2>&1; then
    wrangler whoami >/dev/null 2>&1 || true
    local wt
    wt=$(sed -n 's/^ *oauth_token *= *"\(.*\)"/\1/p' "$HOME/.wrangler/config/default.toml" 2>/dev/null | head -n 1)
    answer=$(ask "$wt" "$body")
  fi
  cost=$(printf '%s' "$answer" | sed '$d' | jq -r '.data.viewer.accounts[0].aiGatewayRequestsAdaptiveGroups[0].sum.cost // empty' 2>/dev/null || true)
  if [ -n "$cost" ]; then awk -v c="$cost" -v h="$hours" 'BEGIN{label=(h==720?"30d":(h "h")); printf "$%.2f/%s", c, label}'; fi
}
out=$(window 24 || true)
if [ -z "$out" ]; then out=$(window 720 || true); fi
[ -n "$out" ] || exit 1
printf '%s\n' "$out"
