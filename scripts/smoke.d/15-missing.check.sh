# Missing items and duplicates (chunk 10). Sourced by smoke.sh, before the browser tests.
step "Files removed from the drive become missing, metadata kept (D2.4)"
mkdir -p "$WORK/away"
mv "$WORK/photos/Bulk/bulk-0001.jpg" "$WORK/photos/Bulk/bulk-0002.jpg" "$WORK/away/"
prev=$(api "$BASE/api/scans/current" | json "d['scan']['id']")
api -X POST "$BASE/api/scans" >/dev/null
wait_for /api/scans/current "d['scan']['id']!='$prev' and d['scan']['status']=='completed'" 60
api "$BASE/api/counts" | json "d['missing']" | grep -qx 2 || fail "missing count: $(api "$BASE/api/counts")"
api "$BASE/api/missing" | json "sorted(p['path'] for i in d['items'] for p in i['paths'])" \
  | grep -q "Bulk/bulk-0001.jpg" || fail "missing list: $(api "$BASE/api/missing" | head -c 300)"

step "Duplicates report lists the copy (D2.5)"
api "$BASE/api/duplicates" | json "d['groups'], d['items'][0]['count']" | grep -qx "1 2" \
  || fail "duplicates: $(api "$BASE/api/duplicates" | head -c 300)"
api "$BASE/api/duplicates/export" | grep -q "Backup/kyoto-copy.jpg" || fail "duplicates export"
