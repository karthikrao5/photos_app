# Scale checks at 100k items per library (plans chunk 12 and 19, D1.2), only with SMOKE_PERF=1. Sourced by smoke.sh
# after the other checks: seeds the stack's database, then runs the server benchmarks and the
# browser checks against the production containers.
if [[ "${SMOKE_PERF:-}" == 1 ]]; then
  db_ip=$(docker inspect -f '{{range .NetworkSettings.Networks}}{{.IPAddress}}{{end}}' "$("${DC[@]}" ps -q db)")
  # The app role (row-level security applies) and the owner (for ANALYZE).
  PERF_DB="postgres://photos_app:smoke-app@$db_ip:5432/photos"
  PERF_ADMIN_DB="postgres://photos:smoke-test@$db_ip:5432/photos"

  step "Library B: 1,000 photos backed up over WebDAV (upload and processing throughput)"
  lib_b=$(api -H 'content-type: application/json' -d '{"name":"Perf library B"}' "$BASE/api/libraries" | json "d['id']")
  cli libraries:approve "$lib_b" | grep '^Approved' >/dev/null || fail "approving library B failed"
  dpb=$(api -H 'content-type: application/json' -d "{\"label\":\"Perf phone\",\"libraryId\":\"$lib_b\"}" "$BASE/api/device-passwords")
  (cd apps/api && node --import tsx scripts/make-fixtures.ts "$WORK/upload-b" --bulk 1000 >/dev/null)
  n_b=$(find "$WORK/upload-b/Bulk" -name '*.jpg' | wc -l)
  t0=$(date +%s.%N)
  docker run --rm --network host -v "$WORK/upload-b/Bulk:/src:ro" \
    -e RCLONE_CONFIG_PHONE_TYPE=webdav -e RCLONE_CONFIG_PHONE_VENDOR=other \
    -e RCLONE_CONFIG_PHONE_URL="$BASE/dav/" -e RCLONE_CONFIG_PHONE_USER="$(printf '%s' "$dpb" | json "d['username']")" \
    -e RCLONE_CONFIG_PHONE_PASS="$(docker run --rm rclone/rclone:1.69 obscure "$(printf '%s' "$dpb" | json "d['password']")")" \
    rclone/rclone:1.69 copy /src phone:Bulk --transfers 4 >"$WORK/rclone-b.log" 2>&1 || { tail "$WORK/rclone-b.log"; fail "rclone to library B failed"; }
  t1=$(date +%s.%N)
  pending_b() {
    "${DC[@]}" exec -T db psql -U photos -d photos -Atqc \
      "select count(*) from uploads where library_id = '$lib_b' and status <> 'done'"
  }
  for _ in $(seq 1 600); do [[ $(pending_b) == 0 ]] && break; sleep 1; done
  [[ $(pending_b) == 0 ]] || fail "library B's uploads not processed: $(pending_b) left"
  t2=$(date +%s.%N)
  wait_for "/api/libraries/$lib_b/library/stats" "d['items']==$n_b and d['thumbnails']['pending']==0" 900
  t3=$(date +%s.%N)
  # Analysis and image embeddings (ADR-0015, ADR-0016) finish before seeding: the seed's bulk
  # writes would otherwise race the worker's updates of the same items.
  wait_for "/api/libraries/$lib_b/similarity" "d['total']==$n_b and d['done']==d['total']" 900
  wait_for "/api/libraries/$lib_b/analysis" "d['total']==$n_b and d['waiting']==0" 900
  t4=$(date +%s.%N)
  python3 - "$n_b" "$t0" "$t1" "$t2" "$t3" "$t4" <<'PY' | tee "$WORK/throughput.txt"
import sys
n, t0, t1, t2, t3, t4 = int(sys.argv[1]), *map(float, sys.argv[2:])
print(f"  {n} photos: uploaded in {t1-t0:.1f} s ({n/(t1-t0):.1f}/s), all processed "
      f"{t2-t0:.1f} s after the first byte, thumbnails done after {t3-t0:.1f} s, "
      f"analysis and image similarity after {t4-t0:.1f} s")
PY

  step "Seeding 100,000 items in each library"
  for target in "$lib_b" "$id"; do
    DATABASE_URL="$PERF_DB" DATABASE_ADMIN_URL="$PERF_ADMIN_DB" pnpm --silent --filter @photos/api seed:perf --library "$target" >"$WORK/seed.log" 2>&1 \
      || { cat "$WORK/seed.log"; fail "seed failed"; }
    tail -1 "$WORK/seed.log"
  done

  step "Server benchmarks at 100k, in library A beside another 100k library (apps/api/bench)"
  DATABASE_URL="$PERF_DB" DATABASE_ADMIN_URL="$PERF_ADMIN_DB" pnpm --silent --filter @photos/api bench --library "$id" --json "$WORK/bench.json" 2>&1 \
    | grep -v 'env.local' || fail "benchmark targets missed"

  step "Browser at 100k: scrolling, triage, select all (Playwright)"
  (cd apps/web && E2E_PERF=1 E2E_BASE_URL="$BASE" E2E_STATE_FILE="$WORK/state.json" \
    E2E_OUTPUT_DIR="$WORK/e2e-perf" pnpm exec playwright test e2e/perf --reporter=list) \
    || fail "browser perf checks failed"
fi
