# Missing items and duplicates (chunk 10). Sourced by smoke.sh, before the browser tests.
step "Files removed from the drive become missing, metadata kept (D2.4)"
mkdir -p "$WORK/away"
mv "$WORK/photos/Bulk/bulk-0001.jpg" "$WORK/photos/Bulk/bulk-0002.jpg" "$WORK/away/"
prev=$(api "$BASE$L/scans/current" | json "d['scan']['id']")
api -X POST "$BASE$L/scans" >/dev/null
wait_for $L/scans/current "d['scan']['id']!='$prev' and d['scan']['status']=='completed'" 60
api "$BASE$L/counts" | json "d['missing']" | grep -qx 2 || fail "missing count: $(api "$BASE$L/counts")"
api "$BASE$L/missing" | json "sorted(p['path'] for i in d['items'] for p in i['paths'])" \
  | grep -q "Bulk/bulk-0001.jpg" || fail "missing list: $(api "$BASE$L/missing" | head -c 300)"

step "Duplicates report lists the copy (D2.5)"
api "$BASE$L/duplicates" | json "d['groups'], d['items'][0]['count']" | grep -qx "1 2" \
  || fail "duplicates: $(api "$BASE$L/duplicates" | head -c 300)"
api "$BASE$L/duplicates/export" | grep -q "Backup/kyoto-copy.jpg" || fail "duplicates export"
