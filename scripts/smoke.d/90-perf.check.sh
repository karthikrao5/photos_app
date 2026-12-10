# Scale checks at 100k items (plan chunk 12, D1.2), only with SMOKE_PERF=1. Sourced by smoke.sh
# after the other checks: seeds the stack's database, then runs the server benchmarks and the
# browser checks against the production containers.
if [[ "${SMOKE_PERF:-}" == 1 ]]; then
  db_ip=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$("${DC[@]}" ps -q db)")
  # The app role (row-level security applies) and the owner (for ANALYZE).
  PERF_DB="postgres://photos_app:smoke-app@$db_ip:5432/photos"
  PERF_ADMIN_DB="postgres://photos:smoke-test@$db_ip:5432/photos"

  step "Seeding 100,000 items"
  DATABASE_URL="$PERF_DB" DATABASE_ADMIN_URL="$PERF_ADMIN_DB" pnpm --silent --filter @photos/api seed:perf >"$WORK/seed.log" 2>&1 \
    || { cat "$WORK/seed.log"; fail "seed failed"; }
  tail -1 "$WORK/seed.log"

  step "Server benchmarks at 100k (apps/api/bench)"
  DATABASE_URL="$PERF_DB" DATABASE_ADMIN_URL="$PERF_ADMIN_DB" pnpm --silent --filter @photos/api bench --json "$WORK/bench.json" 2>&1 \
    | grep -v 'env.local' || fail "benchmark targets missed"

  step "Browser at 100k: scrolling, triage, select all (Playwright)"
  (cd apps/web && E2E_PERF=1 E2E_BASE_URL="$BASE" E2E_PASSWORD="smoke test password" \
    E2E_OUTPUT_DIR="$WORK/e2e-perf" pnpm exec playwright test e2e/perf --reporter=list) \
    || fail "browser perf checks failed"
fi
