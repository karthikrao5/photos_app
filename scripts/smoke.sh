#!/usr/bin/env bash
# End-to-end check of the Docker Compose stack: build, start, first-run setup, sign in, status,
# backups. Runs as compose project "photos-test" on port 18080 (SMOKE_PORT) and removes it,
# including its volumes, when done. Set SMOKE_KEEP=1 to leave the stack running.
set -euo pipefail
cd "$(dirname "$0")/.."

PROJECT=photos-test
PORT=${SMOKE_PORT:-18080}
BASE="http://localhost:$PORT"
WORK=$(mktemp -d)
JAR="$WORK/cookies"
mkdir -p "$WORK/photos" "$WORK/backups"
chmod 0777 "$WORK/backups"

cat >"$WORK/env" <<ENV
PHOTOS_DIR=$WORK/photos
BACKUPS_DIR=$WORK/backups
COMPOSE_PROFILES=db
POSTGRES_PASSWORD=smoke-test
APP_DB_PASSWORD=smoke-app
HTTP_PORT=$PORT
HTTPS_PORT=$((PORT + 363))
IMAGE_TAG=smoke
SHARING_ENABLED=true
ENV

DC=(docker compose -p "$PROJECT" --env-file "$WORK/env")

cleanup() {
  if [[ "${SMOKE_KEEP:-}" == 1 ]]; then
    echo "Stack left running (project $PROJECT, $BASE). Work dir: $WORK"
  else
    "${DC[@]}" down -v --remove-orphans >/dev/null 2>&1 || true
    rm -rf "$WORK"
  fi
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

step "First run redirects to setup"
# The web container can answer before it reaches the API on a cold start; give it a few tries.
for _ in $(seq 1 15); do
  loc=$(curl -sS -o /dev/null -w '%{redirect_url}' "$BASE/login" || true)
  [[ "$loc" == "$BASE/setup" ]] && break
  sleep 1
done
[[ "$loc" == "$BASE/setup" ]] || fail "expected redirect to /setup, got '$loc'"

step "Setup and sign-in"
api -H 'content-type: application/json' -d '{"password":"smoke test password"}' \
  "$BASE/api/auth/password/setup" | grep -q '"ok":true' || fail "setup failed"
# Library routes live under /api/libraries/<id> (plan M1); first-run setup creates one.
L="/api/libraries/$(api "$BASE/api/libraries" | json "d['libraries'][0]['id']")"
# The home page opens the first library (/l/<id>).
home=$(api -L -o /dev/null -w '%{http_code} %{url_effective}' "$BASE/")
home_re='^200 .*/l/[0-9a-f-]{36}$'
[[ $home =~ $home_re ]] || fail "owner page not reachable ($home)"

step "Status: database, worker, read-only originals"
wait_for /api/status "d['database']['status']=='ok' and d['worker']['status']=='ok'" 60
api "$BASE/api/status" | json "d['source']" | grep -q "'writable': False" || fail "photos mount is writable"

step "Initial backup runs on a fresh install (D7.1)"
wait_for /api/backups "d['state']=='ok'" 90
ls "$WORK"/backups/photos-*.dump >/dev/null || fail "no backup file in BACKUPS_DIR"

step "Back up now"
[[ $(api -o /dev/null -w '%{http_code}' -X POST "$BASE/api/backups") == 202 ]] || fail "backup request refused"
wait_for /api/backups "sum(r['status']=='succeeded' for r in d['runs'])>=2 and not d['running']" 90

for f in scripts/smoke.d/*.check.sh; do [[ -e "$f" ]] && source "$f"; done

printf '\n✓ smoke test passed\n'
