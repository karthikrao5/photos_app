# Timeline, media and the browser UI against the container stack (chunk 5). Sourced by smoke.sh.
step "Timeline index counts every photo, undated last (D5.3)"
api "$BASE$L/timeline/index" | json "d['total'], d['undated']" | grep -qx "$((4 + SMOKE_BULK)) 1" \
  || fail "timeline index: $(api "$BASE$L/timeline/index" | head -c 300)"

step "Thumbnails are served by content hash and cached forever"
hash=$(api "$BASE$L/timeline/days?from=2024-04-03&to=2024-04-02" | json "d['items'][0]['hash']")
headers=$(api -o /dev/null -D - "$BASE$L/media/h/$hash/thumb")
grep -qi '^content-type: image/webp' <<<"$headers" || fail "thumb content type: $headers"
grep -qi 'immutable' <<<"$headers" || fail "thumb not immutable: $headers"

step "HEIC originals are shown as a full-size JPEG (D2.2)"
heic=$(api "$BASE$L/timeline/days?from=2023-08-15&to=2023-08-15" | json "d['items'][0]['id']")
ct=$(api -o "$WORK/original" -w '%{content_type} %{http_code}' "$BASE$L/media/items/$heic/original")
[[ $ct == "image/jpeg 200" ]] || fail "HEIC original: $ct"

step "Browser: timeline, viewer, curation, triage, bulk edits, Trash, albums, folders, search, missing, duplicates (Playwright)"
if (cd apps/web && pnpm exec playwright --version >/dev/null 2>&1); then
  (cd apps/web && E2E_BASE_URL="$BASE" E2E_STATE_FILE="$WORK/state.json" E2E_CLI="${DC[*]} exec -T api node dist/cli.js" E2E_OUTPUT_DIR="$WORK/e2e" \
    pnpm exec playwright test --reporter=line) || fail "e2e tests failed (rerun with SMOKE_KEEP=1 to keep traces in $WORK/e2e)"
else
  echo "  (skipped: Playwright not installed; run 'pnpm --filter @photos/web exec playwright install chromium-headless-shell')"
fi
