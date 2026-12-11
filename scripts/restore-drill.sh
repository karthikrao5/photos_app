#!/usr/bin/env bash
# Restore drill (ADR-0007, D7.1): proves a backup brings everything back on a fresh install.
#
#   1. Start a stack (ORIGINALS_PROTECTION=copy), scan a fixture library, curate a sample
#      (titles, tags, people, albums, trash, reject, history, a share invite), and upload a
#      photo over WebDAV.
#   2. Back up, and fingerprint everything a backup must hold.
#   3. Destroy the stack, its database, and every object in the main bucket (uploaded
#      originals and generated images). The backup bucket survives, as a backup kept
#      elsewhere would.
#   4. Start a fresh stack on the same photos folder and restore, following
#      docs/operations/restore.md step by step.
#   5. Check the fingerprint matches, the same Auth0 user signs back in to the same library,
#      the invite still works, the uploaded photo is back byte for byte without re-uploading,
#      and thumbnails rebuild.
#
# Runs as compose project "photos-drill" on port 18080 (DRILL_PORT: it must be an allowed
# callback in Auth0, so don't run it alongside the smoke test) and removes it, and its Auth0
# test user, when done. Set DRILL_KEEP=1 to leave the restored stack running. Needs .env.auth0.
set -euo pipefail
cd "$(dirname "$0")/.."

PROJECT=photos-drill
PORT=${DRILL_PORT:-18080}
BASE="http://localhost:$PORT"
WORK=$(mktemp -d)
JAR="$WORK/cookies"
mkdir -p "$WORK/photos"
[[ -f .env.auth0 ]] || { echo "✗ .env.auth0 is missing: see docs/plan/multi-user-plan.md" >&2; exit 1; }
oidc() { grep -E "^$1=" .env.auth0 | head -1 | cut -d= -f2-; }
export E2E_RUN_ID="drill$(date +%s)$RANDOM" E2E_USER_FILE="$WORK/user.json"
cat >"$WORK/env" <<ENV
PHOTOS_DIR=$WORK/photos
COMPOSE_PROFILES=db,storage,fake-model
ANALYSIS_BASE_URL=http://fake-model:8090/v1
ANALYSIS_MODEL=fake-vision
S3_ACCESS_KEY_ID=drill
S3_SECRET_ACCESS_KEY=drill-storage-secret
ORIGINALS_PROTECTION=copy
POSTGRES_PASSWORD=drill
APP_DB_PASSWORD=drill-app
HTTP_PORT=$PORT
HTTPS_PORT=$((PORT + 363))
IMAGE_TAG=drill
SHARING_ENABLED=true
OIDC_ISSUER=$(oidc OIDC_ISSUER)
OIDC_CLIENT_ID=$(oidc OIDC_CLIENT_ID)
OIDC_CLIENT_SECRET=$(oidc OIDC_CLIENT_SECRET)
PUBLIC_URL=$BASE
ENV
chmod 0600 "$WORK/env"
DC=(docker compose -p "$PROJECT" --env-file "$WORK/env")

cleanup() {
  if [[ "${DRILL_KEEP:-}" == 1 ]]; then
    echo "Stack left running (project $PROJECT, $BASE). Work dir: $WORK"
  else
    "${DC[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
    rm -rf "$WORK"
  fi
  (cd apps/web && node e2e/auth0-cli.ts cleanup >/dev/null 2>&1) || echo "  (could not delete the Auth0 test user; run 'pnpm auth0:cleanup')"
}
trap cleanup EXIT

step() { printf '\n• %s\n' "$*"; }
fail() {
  printf '✗ %s\n' "$*" >&2
  "${DC[@]}" logs --tail 40 api worker >&2 || true
  exit 1
}
json() { python3 -c "import json,sys; d=json.load(sys.stdin); print($1)"; }
api() { curl -sS -b "$JAR" -c "$JAR" -H "origin: $BASE" "$@"; }
# post <path> <json> [extra curl args]
post() {
  local url=$1 body=$2
  shift 2
  api -H 'content-type: application/json' -d "$body" "$@" "$BASE$url"
}
wait_for() {
  local url=$1 expr=$2 timeout=${3:-60} body
  for ((i = 0; i < timeout; i++)); do
    body=$(api "$BASE$url" || true)
    if [[ $(printf '%s' "$body" | json "bool($expr)" 2>/dev/null) == True ]]; then return 0; fi
    sleep 1
  done
  fail "timed out waiting for $url: $expr (last: ${body:0:300})"
}
psql_db() { "${DC[@]}" exec -T db psql -U photos -d photos -Atq "$@"; }
cli() { "${DC[@]}" exec -T api node dist/cli.js "$@"; }
# Signs in through Auth0, as the same test user every time (E2E_USER_FILE).
sign_in() {
  rm -f "$JAR"
  (cd apps/web && node e2e/auth0-cli.ts signin "$BASE" admin "$WORK/state.json" "$JAR") >"$WORK/signin.log" 2>&1 \
    || { sed -E 's#https://[a-z0-9.-]+auth0\.com#https://<tenant>#g' "$WORK/signin.log" | tail -20; fail "Auth0 sign-in failed"; }
}

# Everything a backup must bring back (ADR-0007): curated data by file path, tags, people,
# albums in order, edit history, invites, accounts and memberships. Ids are compared too, since
# history, albums and sessions refer to them.
fingerprint() {
  psql_db <<'SQL'
select 'item', f.path, i.id, coalesce(i.title,''), coalesce(i.caption,''), i.favorite, i.rejected,
  i.inbox, i.trashed_at is not null, coalesce(i.cur_date_precision::text,''),
  coalesce(i.cur_local_time::text,''), coalesce(i.cur_place,''), coalesce(i.eff_local_date::text,'')
from items i join files f on f.id = i.primary_file_id order by f.path;
select 'tag', f.path, t.name from item_tags x join tags t on t.id = x.tag_id
  join items i on i.id = x.item_id join files f on f.id = i.primary_file_id order by 2, 3;
select 'person', f.path, p.name from item_people x join people p on p.id = x.person_id
  join items i on i.id = x.item_id join files f on f.id = i.primary_file_id order by 2, 3;
select 'album', a.id, a.title, coalesce(a.description,''), coalesce(a.cover_item_id::text,'') from albums a order by 2;
select 'member', ai.album_id, ai.position, f.path from album_items ai
  join items i on i.id = ai.item_id join files f on f.id = i.primary_file_id order by 2, 3;
select 'op', o.seq, o.id, o.kind, o.summary, o.item_count, coalesce(o.undo_of::text,'') from edit_operations o order by o.seq;
select 'changes', operation_id, count(*), md5(string_agg(item_id || field || coalesce(old::text,'') || coalesce(new::text,''), ',' order by id))
  from edit_changes group by 2 order by 2;
select 'invite', v.id, v.label, v.code_hash, coalesce(v.expires_at::text,''),
  (select string_agg(album_id::text, ',' order by album_id) from invite_albums where invite_id = v.id)
from invites v order by 2;
select 'account', a.id, a.email, coalesce(a.disabled_at::text,'') from accounts a order by 2;
select 'identity', i.issuer, i.subject, i.account_id from identities i order by 2, 3;
select 'membership', m.library_id, m.account_id, m.role from memberships m order by 2, 3;
select 'library', l.id, l.name, l.status, coalesce(l.quota_bytes::text,'') from libraries l order by 2;
select 'settings', key, value::text from settings order by 2;
select 'source', s.id, s.kind, s.name, coalesce(s.root_path,'') from sources s order by 2;
select 'analysis', r.content_hash, r.status, r.model, coalesce(r.description,''), coalesce(r.ocr_text,''),
  array_to_string(r.categories, ','), coalesce(r.place_guess,'') from analysis_results r order by 2;
select 'aitag', t.content_hash, t.tag, t.hidden_at is not null from analysis_tags t order by 2, 3;
select 'facegroup', g.id, coalesce(p.name,''), g.hidden, g.face_count from face_groups g
  left join people p on p.id = g.person_id order by 2;
select 'face', fa.id, fa.content_hash, fa.group_id, fa.removed, fa.pinned from faces fa order by 2;
select 'embedding', e.content_hash, e.model from image_embeddings e order by 2;
SQL
}

(cd apps/api && node --import tsx scripts/make-fixtures.ts "$WORK/photos" --bulk 40 >/dev/null)

step "Starting the original stack"
"${DC[@]}" up -d --build --wait >"$WORK/up.log" 2>&1 || { cat "$WORK/up.log"; fail "compose up failed"; }
sign_in
lib_id=$(post /api/libraries '{"name":"Drill library"}' | json "d['id']")
cli libraries:approve "$lib_id" | grep '^Approved' >/dev/null || fail "approval failed"
cli libraries:attach-folder "$lib_id" / | grep '^Attached' >/dev/null || fail "attaching the folder failed"
L="/api/libraries/$lib_id"

step "Scanning the fixture library"
api -X POST "$BASE$L/scans" >/dev/null
wait_for $L/scans/current "d['scan'] and d['scan']['status']=='completed'" 120
wait_for $L/library/stats "d['thumbnails']['pending']==0" 300

step "Curating a sample"
ids=$(api "$BASE$L/lists/timeline?offset=0&limit=12" | json "' '.join(i['id'] for i in d['items'])")
read -r -a id <<<"$ids"
[[ ${#id[@]} -ge 12 ]] || fail "expected at least 12 items, got ${#id[@]}"
q() { printf '"%s",' "$@" | sed 's/,$//'; }
post $L/edits "{\"selection\":{\"ids\":[$(q "${id[@]:0:6}")]},\"addTags\":[\"beach\",\"summer\"],\"addPeople\":[\"Anna\"]}" >/dev/null
post $L/edits "{\"selection\":{\"ids\":[\"${id[0]}\"]},\"set\":{\"title\":\"Drill title\",\"caption\":\"A caption\",\"favorite\":true,\"location\":{\"lat\":null,\"lon\":null,\"place\":\"Lisbon\"}}}" >/dev/null
post $L/edits "{\"selection\":{\"ids\":[\"${id[1]}\"]},\"set\":{\"date\":{\"precision\":\"month\",\"year\":2019,\"month\":7}}}" >/dev/null
post $L/edits "{\"selection\":{\"ids\":[\"${id[2]}\"]},\"set\":{\"rejected\":true}}" >/dev/null
post $L/edits "{\"selection\":{\"ids\":[\"${id[3]}\"]},\"trash\":true}" >/dev/null
post $L/edits "{\"selection\":{\"ids\":[$(q "${id[@]:6:4}")]},\"markReviewed\":true}" >/dev/null
undone=$(post $L/edits "{\"selection\":{\"ids\":[\"${id[4]}\"]},\"set\":{\"caption\":\"undo me\"}}" | json "d['operation']['id']")
api -X POST "$BASE$L/edits/$undone/undo" >/dev/null
album=$(post $L/albums '{"title":"Drill album","description":"Restored?"}' | json "d['id']")
post $L/edits "{\"selection\":{\"ids\":[$(q "${id[5]}" "${id[0]}" "${id[7]}")]},\"addToAlbum\":\"$album\"}" >/dev/null
post $L/edits "{\"selection\":{\"ids\":[\"${id[7]}\"]},\"moveInAlbum\":{\"albumId\":\"$album\",\"itemId\":\"${id[7]}\",\"afterItemId\":null}}" >/dev/null
api -X PATCH -H 'content-type: application/json' -d "{\"coverItemId\":\"${id[0]}\"}" "$BASE$L/albums/$album" >/dev/null
code=$(post $L/invites "{\"label\":\"Grandma\",\"albumIds\":[\"$album\"]}" | json "d['code']")
api -X PATCH -H 'content-type: application/json' -d '{"hemisphere":"south"}' "$BASE$L/settings" >/dev/null

step "Photo analysis, a hidden suggestion and a named face group (ADR-0015, ADR-0016)"
wait_for $L/analysis "d['waiting']==0 and d['done']>=12" 300
read -r hash tag < <(psql_db -F ' ' -c "select content_hash, tag from analysis_tags order by 1, 2 limit 1")
[[ -n $tag ]] || fail "no suggested tags after analysis"
[[ $(api -o /dev/null -w '%{http_code}' -X PUT -H 'content-type: application/json' \
  -d "{\"hash\":\"$hash\",\"tag\":\"$tag\",\"hidden\":true}" "$BASE$L/suggestions/hidden") == 204 ]] \
  || fail "hiding a suggestion failed"
api -X PUT -H 'content-type: application/json' -d '{"enabled":true}' "$BASE$L/faces" >/dev/null
# The fixtures have no faces: one detected face is written directly, then named through the API.
group=$(psql_db -c "
  with g as (insert into face_groups (library_id, centroid, face_count)
    values ('$lib_id', (select array_agg(case when i = 1 then 1 else 0 end)::vector(128) from generate_series(1, 128) i), 1)
    returning id)
  insert into faces (library_id, content_hash, x, y, w, h, score, embedding, group_id)
  select '$lib_id', '$hash', 0.2, 0.2, 0.3, 0.3, 0.9,
    (select array_agg(case when i = 1 then 1 else 0 end)::vector(128) from generate_series(1, 128) i), g.id from g
  returning group_id" | head -1)
[[ $(api -o /dev/null -w '%{http_code}' -X PATCH -H 'content-type: application/json' \
  -d '{"name":"Drill Person","hidden":false}' "$BASE$L/face-groups/$group") == 200 ]] || fail "naming the face group failed"

step "Uploading a photo over WebDAV (ADR-0012, D12.3)"
dp=$(post /api/device-passwords "{\"label\":\"Drill phone\",\"libraryId\":\"$lib_id\"}")
dp_cred="$(printf '%s' "$dp" | json "d['username']"):$(printf '%s' "$dp" | json "d['password']")"
(cd apps/api && node --input-type=module -e "
  import sharp from 'sharp';
  await sharp({ create: { width: 64, height: 48, channels: 3, background: { r: $RANDOM % 256, g: 90, b: 160 } } })
    .jpeg().withExifMerge({ IFD0: { Make: 'DrillPhone' }, IFD2: { DateTimeOriginal: '2025:05:01 10:00:00' } })
    .toFile('$WORK/drill-upload.jpg');")
[[ $(curl -sS -o /dev/null -w '%{http_code}' -u "$dp_cred" -T "$WORK/drill-upload.jpg" "$BASE/dav/drill-upload.jpg") == 201 ]] \
  || fail "WebDAV upload refused"
upload_sha=$(sha256sum "$WORK/drill-upload.jpg" | cut -d' ' -f1)
for _ in $(seq 1 60); do
  [[ $(psql_db -c "select status from uploads where path = 'Drill-phone/drill-upload.jpg'") == done ]] && break
  sleep 1
done
upload_item=$(psql_db -c "select i.id from items i join files f on f.id = i.primary_file_id where f.path = 'Drill-phone/drill-upload.jpg'")
[[ -n $upload_item ]] || fail "the upload wasn't processed into an item"

fingerprint >"$WORK/before.txt"
[[ $(grep -c '^op|' "$WORK/before.txt") -ge 8 ]] || fail "expected edit history: $(grep '^op|' "$WORK/before.txt")"
grep -q '^invite|' "$WORK/before.txt" || fail "no invite in the fingerprint"
grep -q '^facegroup|.*|Drill Person|' "$WORK/before.txt" || fail "no named face group in the fingerprint"
grep -q '^aitag|.*|t$' "$WORK/before.txt" || fail "no hidden suggestion in the fingerprint"
printf '  %s rows fingerprinted (%s items, %s history operations)\n' "$(wc -l <"$WORK/before.txt")" \
  "$(grep -c '^item|' "$WORK/before.txt")" "$(grep -c '^op|' "$WORK/before.txt")"

step "Backing up"
cli backup:run >"$WORK/backup-run.txt" 2>&1 || fail "backup:run: $(cat "$WORK/backup-run.txt")"
grep -q '^Uploaded originals: copied, [1-9]' "$WORK/backup-run.txt" || fail "originals not copied: $(cat "$WORK/backup-run.txt")"
backup=$(cli backup:list | head -1 | cut -d' ' -f1)
[[ $backup == photos-*.dump ]] || fail "no dump in the backup bucket: $(cli backup:list)"
cli backup:verify "$backup" | grep '^OK' >/dev/null || fail "backup checksum mismatch: $(cli backup:verify "$backup")"
echo "  $backup in the backup bucket, SHA-256 matches backup:status"

step "Destroying the stack, its database and the main bucket's objects"
s3() {
  docker run --rm --network "${PROJECT}_default" \
    -e RCLONE_CONFIG_S3_TYPE=s3 -e RCLONE_CONFIG_S3_PROVIDER=Other \
    -e RCLONE_CONFIG_S3_ENDPOINT=http://storage:8333 -e RCLONE_CONFIG_S3_ACCESS_KEY_ID=drill \
    -e RCLONE_CONFIG_S3_SECRET_ACCESS_KEY=drill-storage-secret rclone/rclone:1.69 "$@"
}
s3 delete s3:photos >/dev/null 2>&1 || fail "could not empty the main bucket"
[[ -z $(s3 lsf -R s3:photos 2>/dev/null) ]] || fail "the main bucket still has objects"
[[ -n $(s3 lsf -R s3:photos-backups/originals 2>/dev/null) ]] || fail "no originals in the backup bucket"
"${DC[@]}" down >/dev/null 2>&1
docker volume rm "${PROJECT}_pgdata" >/dev/null || fail "could not remove the database volume"
step "Fresh install: database and migrations (restore.md step 1)"
"${DC[@]}" up -d --wait db storage >/dev/null 2>&1 || fail "db or storage did not start"
"${DC[@]}" run --rm migrate >/dev/null 2>&1 || fail "migrations failed"

step "Restore (step 2)"
"${DC[@]}" run --rm --no-deps worker node dist/cli.js restore "$backup" --originals >"$WORK/restore.txt" 2>&1 \
  || { cat "$WORK/restore.txt"; fail "restore failed"; }
tail -3 "$WORK/restore.txt"
grep -q '^Every uploaded original is in place' "$WORK/restore.txt" || fail "originals check: $(cat "$WORK/restore.txt")"
# A second restore without --force must refuse: the library is no longer empty.
if "${DC[@]}" run --rm --no-deps worker node dist/cli.js restore "$backup" >/dev/null 2>&1; then
  fail "restore over a non-empty library ran without --force"
fi

step "Start everything; the same Auth0 user signs back in to the same library (steps 3–4)"
"${DC[@]}" up -d --wait >"$WORK/up2.log" 2>&1 || { cat "$WORK/up2.log"; fail "compose up failed"; }
sign_in
[[ $(api "$BASE/api/libraries" | json "[l['id'] for l in d['libraries']]") == "['$lib_id']" ]] || fail "library or membership not restored"

step "Curated data, albums, history, invites and settings match the backup"
fingerprint >"$WORK/after.txt"
diff -u "$WORK/before.txt" "$WORK/after.txt" >"$WORK/diff.txt" || { head -40 "$WORK/diff.txt"; fail "restored data differs"; }
echo "  identical ($(wc -l <"$WORK/after.txt") rows)"

step "Undo still works on restored history (D3.4)"
last=$(api "$BASE$L/edits/recent" | json "[o for o in d['operations'] if o['undoable'] and not o['undone']][0]['id']")
[[ $(api -o /dev/null -w '%{http_code}' -X POST "$BASE$L/edits/$last/undo") == 200 ]] || fail "undo after restore failed"

step "The share invite still opens its album (D9.3)"
rm -f "$WORK/viewer"
curl -sS -c "$WORK/viewer" -H "origin: $BASE" -H 'content-type: application/json' \
  -d "{\"code\":\"$code\"}" "$BASE/api/public/s/redeem" | grep -q '"ok":true' || fail "invite code refused after restore"
curl -sS -b "$WORK/viewer" "$BASE/api/public/s/albums" | json "[a['title'] for a in d['albums']]" | grep -q "Drill album" \
  || fail "invite albums after restore"

step "The uploaded photo is back, byte for byte, without re-uploading (D12.7)"
[[ $(api "$BASE$L/media/items/$upload_item/original" | sha256sum | cut -d' ' -f1) == "$upload_sha" ]] \
  || fail "the uploaded original differs after restore"

step "Thumbnails rebuild (step 5, D7.2); a scan finds nothing new"
api -X POST "$BASE$L/scans" >/dev/null
wait_for $L/scans/current "d['scan'] and d['scan']['status']=='completed'" 120
api "$BASE$L/scans/current" | json "d['scan']['result']['new']" | grep -qx 0 || fail "the scan created new items: nothing should be curated twice"
items=$(api "$BASE$L/library/stats" | json "d['items']")
wait_for $L/library/stats "d['thumbnails']['pending']==0 and d['thumbnails']['ready']==$items" 300
hash=$(api "$BASE$L/lists/timeline?offset=0&limit=1" | json "d['items'][0]['hash']")
[[ $(api -o /dev/null -w '%{http_code}' "$BASE$L/media/h/$hash/thumb") == 200 ]] || fail "thumbnail not served"
echo "  $items thumbnails rebuilt; the scan found 0 new items"

printf '\n✓ restore drill passed\n'
