#!/usr/bin/env bash
# Print the personal AWS account's Amazon Bedrock cost for the latest complete UTC day, in USD.
# Ergo 1.0 is billed through Bedrock, so this is the day's spend for the model pi talks to.
set -euo pipefail
exec "$(cd "$(dirname "$0")" && pwd)/aws-cost.sh" "Amazon Bedrock"
