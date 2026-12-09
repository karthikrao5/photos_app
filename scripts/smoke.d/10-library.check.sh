# Scan the fixture library and wait for thumbnails (ADR-0002). Sourced by smoke.sh.
step "Scan now indexes the fixture library (D2.3–D2.6)"
[[ $(api -o /dev/null -w '%{http_code}' -X POST "$BASE/api/scans") == 202 ]] || fail "scan request refused"
wait_for /api/scans/current "d['scan'] and d['scan']['status']=='completed'" 120
api "$BASE/api/scans/current" | json "d['scan']['result']['new'], d['scan']['result']['duplicate'], d['scan']['ignored']" \
  | grep -q "^$((4 + SMOKE_BULK)) 1 {'video': 1, 'raw': 0, 'other': 1}$" || fail "unexpected scan result: $(api "$BASE/api/scans/current")"

step "Thumbnails generated for JPEG, PNG and HEIC"
wait_for /api/library/stats "d['thumbnails']['pending']==0" 300
items=$((4 + SMOKE_BULK))
api "$BASE/api/library/stats" | json "d['items'], d['thumbnails']['ready'], d['thumbnails']['failed']" \
  | grep -q "^$items $items 0$" || fail "thumbnails: $(api "$BASE/api/library/stats")"

step "A second scan reads nothing again and finds nothing new"
first=$(api "$BASE/api/scans/current" | json "d['scan']['id']")
api -X POST "$BASE/api/scans" >/dev/null
wait_for /api/scans/current "d['scan']['id']!='$first' and d['scan']['status']=='completed'" 60
api "$BASE/api/scans/current" | json "sum(d['scan']['result'].values())" | grep -qx 0 || fail "second scan changed things"
