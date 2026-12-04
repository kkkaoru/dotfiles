#!/usr/bin/env bash
# Print the personal AWS account's estimated cost for the latest complete UTC day, in USD.
# An optional argument narrows it to one Cost Explorer service, e.g. `bedrock-cost.sh`.
#
# Cost Explorer charges for every request and its daily totals arrive with a delay, so the
# Herdr.app row that calls this uses its own hourly timer, not the gateway's one-minute timer.
set -euo pipefail
# Herdr.app and other Dock-launched callers get no shell PATH; aws and its credential helper are
# in Homebrew on this Mac, while date lives in /bin.
PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:${PATH:-}"

profile="${AWS_COST_PROFILE:-personal}"
start=$(date -u -v-1d +%Y-%m-%d)
end=$(date -u +%Y-%m-%d)

service="${1:-}"
if [ -n "$service" ]; then
  set -- --filter "{\"Dimensions\":{\"Key\":\"SERVICE\",\"Values\":[\"$service\"]}}"
else
  set --
fi

# A locked login keychain makes the credential helper wait on a password dialog that a background
# poll can never answer, so give up instead of hanging the row.
timeout 25 aws ce get-cost-and-usage "$@" \
  --profile "$profile" \
  --time-period "Start=$start,End=$end" \
  --granularity DAILY \
  --metrics UnblendedCost \
  --query 'ResultsByTime[0].Total.UnblendedCost.Amount' \
  --output text