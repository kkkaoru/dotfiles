#!/usr/bin/env bash
# Everything this package must pass before it is installed:
#   format, lint, SourceKit diagnostics, a warning-free build, tests, and the coverage gate.
set -euo pipefail
cd "$(dirname "$0")/.."

echo '== swift format'
swift format lint --strict --recursive Sources Tests Package.swift

echo '== swiftlint'
swiftlint lint --strict --quiet

echo '== build (warnings are errors)'
# SourceKit only resolves a file's module once that module has a build plan, so the build has to
# come before the diagnostic pass: on a clean checkout sourcekit-lint otherwise reports every
# symbol as missing. --build-tests because the test targets are diagnosed too.
swift build --build-tests -Xswiftc -warnings-as-errors

echo '== sourcekit'
python3 scripts/sourcekit-lint.py

echo '== test'
# Serialized: a parallel run deadlocks once the compile tests fork protoc and coremlc, and the
# whole suite takes 4.5 s either way.
swift test --no-parallel -Xswiftc -warnings-as-errors --enable-code-coverage

echo '== coverage'
python3 scripts/coverage-gate.py "$(swift test --show-codecov-path)"
