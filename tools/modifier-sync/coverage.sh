#!/bin/sh
# Reports line coverage for the platform-independent core.
#
# The HID and event-tap layers need real keyboards and TCC grants, so they are
# verified by `modifier-sync status` and a manual press on two keyboards.

set -eu

cd "$(dirname "$0")"

swift test --enable-code-coverage >/dev/null
report=$(xcrun llvm-cov report \
  .build/out/Products/Debug/ModifierSyncCoreTests.xctest/Contents/MacOS/ModifierSyncCoreTests \
  -instr-profile .build/out/Products/Debug/codecov/default.profdata \
  -ignore-filename-regex='Tests/|DerivedSources/|Sources/ModifierSync/')

coverage=$(printf '%s\n' "$report" | awk '/^TOTAL/ {sub(/%/, "", $10); print $10}')
awk -v coverage="$coverage" 'BEGIN { exit !(coverage >= 95) }'
printf 'Swift core line coverage: %s%%\n' "$coverage"
