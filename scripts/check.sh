#!/usr/bin/env bash
# Definition of done for a chunk (docs/plan): every step must pass. Stops at the first failure.
# Needs the dev database (`pnpm db:up`) for test:db. Pass --smoke to also run the Docker smoke test.
set -euo pipefail
cd "$(dirname "$0")/.."
run() { printf '\n▶ %s\n' "$*"; "$@"; }
run pnpm format:check
run pnpm typecheck
run pnpm test
run pnpm test:db
run pnpm build
if [[ "${1:-}" == --smoke ]]; then run scripts/smoke.sh; fi
printf '\n✓ all checks passed\n'
