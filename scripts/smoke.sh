#!/usr/bin/env bash
# End-to-end check of the Docker Compose stack: build, start, sign in through Auth0, ask for a
# library and approve it, status, backups. Runs as compose project "photos-test" on port 18080
# (SMOKE_PORT) and removes it, including its volumes and this run's Auth0 test users, when
# done. Set SMOKE_KEEP=1 to leave the stack running. Needs .env.auth0 (plan M3).
set -euo pipefail
cd "$(dirname "$0")/.."

PROJECT=photos-test
PORT=${SMOKE_PORT:-18080}
BASE="http://localhost:$PORT"
WORK=$(mktemp -d)
JAR="$WORK/cookies"
mkdir -p "$WORK/photos"

[[ -f .env.auth0 ]] || { echo "✗ .env.auth0 is missing: see docs/plan/multi-user-plan.md" >&2; exit 1; }
# Only the sign-in settings go to the containers; the Management API credentials stay with the
# test tooling (apps/web/e2e/auth0.ts).
oidc() { grep -E "^$1=" .env.auth0 | head -1 | cut -d= -f2-; }
export E2E_RUN_ID="smoke$(date +%s)$RANDOM"

cat >"$WORK/env" <<ENV
PHOTOS_DIR=$WORK/photos
# Uploads go to the originals folder (ADR-0014); the restore drill covers uploads in the bucket.
ORIGINALS_STORE=folder
PHOTOS_MOUNT=rw
COMPOSE_PROFILES=db,storage,fake-model
# Photo analysis with the stand-in model service (plan A2).
ANALYSIS_BASE_URL=http://fake-model:8090/v1
ANALYSIS_MODEL=fake-vision
S3_ACCESS_KEY_ID=smoke
S3_SECRET_ACCESS_KEY=smoke-storage-secret
POSTGRES_PASSWORD=smoke-test
APP_DB_PASSWORD=smoke-app
HTTP_PORT=$PORT
HTTPS_PORT=$((PORT + 363))
IMAGE_TAG=smoke
SHARING_ENABLED=true
OIDC_ISSUER=$(oidc OIDC_ISSUER)
OIDC_CLIENT_ID=$(oidc OIDC_CLIENT_ID)
OIDC_CLIENT_SECRET=$(oidc OIDC_CLIENT_SECRET)
PUBLIC_URL=$BASE
ENV
chmod 0600 "$WORK/env"

DC=(docker compose -p "$PROJECT" --env-file "$WORK/env")

cleanup() {
  if [[ "${SMOKE_KEEP:-}" == 1 ]]; then
    echo "Stack left running (project $PROJECT, $BASE). Work dir: $WORK"
  else
    "${DC[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
    rm -rf "$WORK"
  fi
  (cd apps/web && node e2e/auth0-cli.ts cleanup >/dev/null 2>&1) || echo "  (could not delete Auth0 test users; run 'pnpm auth0:cleanup')"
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
# Poll until a Python expression over the JSON from GET $1 is true (timeout $3 seconds).
wait_for() {
  local url=$1 expr=$2 timeout=${3:-60} body
  for ((i = 0; i < timeout; i++)); do
    body=$(api "$BASE$url" || true)
    if [[ $(printf '%s' "$body" | json "bool($expr)" 2>/dev/null) == True ]]; then return 0; fi
    sleep 1
  done
  fail "timed out waiting for $url: $expr (last: ${body:0:300})"
}

# Later chunks add steps in scripts/smoke.d/: *.setup.sh run before start (fixtures in $WORK),
# *.check.sh run after the core checks. Both are sourced, so they can use api/json/wait_for/fail.
for f in scripts/smoke.d/*.setup.sh; do [[ -e "$f" ]] && source "$f"; done

step "Building and starting the stack"
"${DC[@]}" up -d --build --wait >"$WORK/up.log" 2>&1 || { cat "$WORK/up.log"; fail "compose up failed"; }

# Server commands, as an operator runs them (ADR-0011, D11.2). Checks on their output use
# `grep … >/dev/null`, not `grep -q`: -q stops reading at the first match, and with pipefail
# the broken pipe fails the check.
cli() { "${DC[@]}" exec -T api node dist/cli.js "$@"; }

step "Signed-out visits go to sign-in"
# The web container can answer before it reaches the API on a cold start; give it a few tries.
for _ in $(seq 1 15); do
  loc=$(curl -sS -o /dev/null -w '%{redirect_url}' "$BASE/" || true)
  [[ "$loc" == "$BASE/signin?next=%2F" ]] && break
  sleep 1
done
[[ "$loc" == "$BASE/signin?next=%2F" ]] || fail "expected redirect to /signin, got '$loc'"
[[ $(curl -sS -o /dev/null -w '%{http_code}' "$BASE/api/me") == 401 ]] || fail "/api/me without a session"

step "Sign in through Auth0, ask for a library, approve it with a server command"
(cd apps/web && node e2e/auth0-cli.ts signin "$BASE" alice "$WORK/state.json" "$JAR") >"$WORK/signin.log" 2>&1 \
  || { sed -E 's#https://[a-z0-9.-]+auth0\.com#https://<tenant>#g' "$WORK/signin.log" | tail -20; fail "Auth0 sign-in failed"; }
id=$(api -H 'content-type: application/json' -d '{"name":"Smoke library"}' "$BASE/api/libraries" | json "d['id']")
api "$BASE/api/me" | json "[p['id'] for p in d['pending']]" | grep -q "$id" || fail "library not pending"
cli actions | grep "library $id" >/dev/null || fail "no server action for the library request"
cli libraries:approve "$id" | grep '^Approved' >/dev/null || fail "approval failed"
# The whole photos root becomes this library's folder (ADR-0012, D12.1).
cli libraries:attach-folder "$id" / | grep '^Attached' >/dev/null || fail "attaching the folder failed"
L="/api/libraries/$id"
# The home page opens the library (/l/<id>).
home=$(api -L -o /dev/null -w '%{http_code} %{url_effective}' "$BASE/")
[[ $home == "200 $BASE/l/$id" ]] || fail "library page not reachable ($home)"

step "Status: database, worker, object storage, the originals folder writable for uploads"
wait_for "$L/status" "d['processing']=='ok' and d['folderReadable'] is True" 60
cli status >"$WORK/status.txt" || true
grep -q '✓ database' "$WORK/status.txt" || fail "database: $(cat "$WORK/status.txt")"
grep -q '✓ storage .*photos: reachable, photos-backups: reachable' "$WORK/status.txt" || fail "storage: $(cat "$WORK/status.txt")"
grep -q 'photos root .*writable: uploads go to Uploads/' "$WORK/status.txt" || fail "photos mount: $(cat "$WORK/status.txt")"

step "Nothing on server disk: the app containers' filesystems are read-only (D12.5)"
for svc in api worker migrate; do
  cid=$("${DC[@]}" ps -a -q "$svc")
  [[ $(docker inspect -f '{{.HostConfig.ReadonlyRootfs}}' "$cid") == true ]] || fail "$svc is writable"
done
"${DC[@]}" exec -T api sh -c 'touch /app/x 2>/dev/null' && fail "the api container could write to /app"
"${DC[@]}" exec -T api sh -c 'touch /tmp/x && rm /tmp/x' || fail "the api container has no in-memory /tmp"

step "Initial backup runs on a fresh install (D7.1)"
for _ in $(seq 1 90); do cli backup:status | grep '^Backups: ok' >/dev/null && break; sleep 1; done
cli backup:status | grep '^Backups: ok' >/dev/null || fail "no initial backup: $(cli backup:status)"
# The dump is in the backup bucket (ADR-0012, D12.7).
dumps() { cli backup:list | grep -c '^photos-.*\.dump ' || true; }
[[ $(dumps) -ge 1 ]] || fail "no dump in the backup bucket"

step "Back up now (server command)"
cli backup:run >"$WORK/backup-run.txt" 2>&1 || fail "backup:run: $(cat "$WORK/backup-run.txt")"
[[ $(dumps) -ge 2 ]] || fail "backup:run stored no new dump"
# Uploads are in the originals folder: protected by copying to the backup bucket (ADR-0014, D14.5).
grep -q '^Uploaded originals: copied' "$WORK/backup-run.txt" || fail "originals: $(cat "$WORK/backup-run.txt")"
cli backup:status | grep '^Uploaded originals: protection copy, last protected' >/dev/null \
  || fail "backup:status: $(cli backup:status)"

for f in scripts/smoke.d/*.check.sh; do [[ -e "$f" ]] && source "$f"; done

printf '\n✓ smoke test passed\n'
