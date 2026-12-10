# Phone backup over WebDAV with a real client (chunk 17; ADR-0011 D11.4, ADR-0012 D12.3).
# Sourced by smoke.sh.
step "A device password backs up the fixture photos with rclone, twice (D12.3)"
dp=$(api -H 'content-type: application/json' -d "{\"label\":\"Smoke phone\",\"libraryId\":\"$id\"}" "$BASE/api/device-passwords")
dp_user=$(printf '%s' "$dp" | json "d['username']")
dp_pass=$(printf '%s' "$dp" | json "d['password']")
[[ $(printf '%s' "$dp" | json "d['serverUrl']") == "$BASE/dav/" ]] || fail "device password: ${dp:0:200}"
api "$BASE/api/device-passwords" | json "[d['label'] for d in d['devicePasswords']]" | grep -q "Smoke phone" \
  || fail "device password not listed"

rclone() {
  docker run --rm --network host -v "$WORK/photos:/src:ro" \
    -e RCLONE_CONFIG_PHONE_TYPE=webdav -e RCLONE_CONFIG_PHONE_VENDOR=other \
    -e RCLONE_CONFIG_PHONE_URL="$BASE/dav/" -e RCLONE_CONFIG_PHONE_USER="$dp_user" \
    -e RCLONE_CONFIG_PHONE_PASS="$(docker run --rm rclone/rclone:1.69 obscure "$dp_pass")" \
    rclone/rclone:1.69 "$@"
}
items_before=$(api "$BASE$L/library/stats" | json "d['items']")
# The fixture photos, not the uploads folder the app writes into the same photos root.
photos=$(find "$WORK/photos" -path "$WORK/photos/Uploads" -prune -o -type f \( -iname '*.jpg' -o -iname '*.heic' -o -iname '*.png' \) -print | wc -l)
only_photos=(--filter '- Uploads/**' --filter '+ *.{jpg,JPG,jpeg,heic,HEIC,png}' --filter '- *')
rclone copy /src phone: "${only_photos[@]}" -v >"$WORK/rclone1.log" 2>&1 \
  || { tail -20 "$WORK/rclone1.log"; fail "rclone copy failed"; }
copied=$(grep -c 'Copied (new)' "$WORK/rclone1.log" || true)
[[ $copied == "$photos" ]] || { tail -20 "$WORK/rclone1.log"; fail "rclone copied $copied of $photos photos"; }
rclone copy /src phone: "${only_photos[@]}" -v >"$WORK/rclone2.log" 2>&1 \
  || { tail -20 "$WORK/rclone2.log"; fail "second rclone copy failed"; }
again=$(grep -cE 'Copied \((new|replaced)' "$WORK/rclone2.log" || true)
[[ $again == 0 ]] || { tail -20 "$WORK/rclone2.log"; fail "the second run uploaded $again files again"; }
echo "  $copied photos uploaded; the second run sent nothing"
# Kept in the originals folder at their paths, under the library and the device's folder (D14.1).
# (The browser upload spec has already put its own folder next to the phone's.)
on_disk=$(find "$WORK/photos/Uploads/$id/Smoke-phone" -type f | wc -l)
[[ $on_disk == "$photos" ]] || fail "$on_disk of $photos uploads are in Uploads/$id/Smoke-phone"
[[ -f "$WORK/photos/Uploads/$id/Smoke-phone/2024/Japan/kyoto.jpg" ]] \
  || fail "uploads don't keep their paths: $(find "$WORK/photos/Uploads/$id" -type f | head -3)"

step "Uploads are processed: the photos were already in the library, so nothing new appears (D12.3)"
uploads_left() {
  "${DC[@]}" exec -T db psql -U photos -d photos -Atqc \
    "select count(*) filter (where status = 'pending'), count(*) filter (where status = 'failed'), count(*) from uploads where path like 'Smoke-phone/%'"
}
for _ in $(seq 1 120); do [[ $(uploads_left) == 0\|0\|* ]] && break; sleep 1; done
[[ $(uploads_left) == "0|0|$photos" ]] || fail "uploads not processed: $(uploads_left)"
api "$BASE$L/library/stats" | json "d['items']" | grep -qx "$items_before" \
  || fail "uploading copies created items: $(api "$BASE$L/library/stats")"

step "The next backup copies the uploads from the originals folder to the backup bucket (D14.5)"
cli backup:run >"$WORK/backup-uploads.txt" 2>&1 || fail "backup:run: $(cat "$WORK/backup-uploads.txt")"
grep -q '^Uploaded originals: copied, [1-9]' "$WORK/backup-uploads.txt" \
  || fail "uploads not copied: $(cat "$WORK/backup-uploads.txt")"

step "A rescan of the photos root never reads the uploads folder in it (D14.2)"
prev=$(api "$BASE$L/scans/current" | json "d['scan']['id']")
api -X POST "$BASE$L/scans" >/dev/null
wait_for $L/scans/current "d['scan']['id']!='$prev' and d['scan']['status']=='completed'" 60
api "$BASE$L/scans/current" | json "sum(d['scan']['result'].values())" | grep -qx 0 \
  || fail "the rescan picked up uploads: $(api "$BASE$L/scans/current")"
api "$BASE$L/library/stats" | json "d['items']" | grep -qx "$items_before" \
  || fail "the rescan added items: $(api "$BASE$L/library/stats")"

step "WebDAV refuses reading, deleting, moving and deep listing; wrong passwords get 401"
cred="$dp_user:$dp_pass"
code() { curl -sS -o /dev/null -w '%{http_code}' -u "$cred" "$@"; }
[[ $(code -X GET "$BASE/dav/2024/Japan/kyoto.jpg") == 403 ]] || fail "GET of an upload"
[[ $(code -X DELETE "$BASE/dav/2024/Japan/kyoto.jpg") == 403 ]] || fail "DELETE"
[[ $(code -X MOVE -H "Destination: $BASE/dav/x.jpg" "$BASE/dav/2024/Japan/kyoto.jpg") == 403 ]] || fail "MOVE"
[[ $(code -X PROPFIND -H 'Depth: infinity' "$BASE/dav/") == 403 ]] || fail "Depth: infinity"
[[ $(code -X PUT --data-binary 'hello' "$BASE/dav/notes.txt") == 415 ]] || fail "a text file was accepted"
[[ $(curl -sS -o /dev/null -w '%{http_code}' -u "$dp_user:wrong" -X PROPFIND "$BASE/dav/") == 401 ]] || fail "wrong password"
[[ $(code "$BASE/api/me") == 401 ]] || fail "a device password opened the API"

step "Revoking the device password stops it at once (D11.4)"
[[ $(api -o /dev/null -w '%{http_code}' -X DELETE "$BASE/api/device-passwords/$dp_user") == 204 ]] || fail "revoke"
[[ $(code -X PROPFIND -H 'Depth: 0' "$BASE/dav/") == 401 ]] || fail "a revoked device password still works"
