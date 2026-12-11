# Photo analysis with the stand-in model service (ADR-0015, chunk 20). Sourced by smoke.sh.
step "Every photo is analyzed in the background (D15.4)"
wait_for "$L/analysis" "d['service'] and d['total']>0 and d['done']==d['total'] and d['waiting']==0" 180
sq() { "${DC[@]}" exec -T db psql -U photos -d photos -Atqc "$1"; }
# Photos uploaded by the browser tests may still be arriving: wait until the counts agree.
for _ in $(seq 1 90); do
  total=$(api "$BASE$L/analysis" | json "d['total']")
  done_n=$(sq "select count(*) from analysis_results where library_id = '$id' and status = 'done'")
  [[ $done_n == "$total" ]] && break
  sleep 2
done
[[ $done_n == "$total" ]] \
  || fail "analysis results: $(sq "select status, count(*) from analysis_results group by 1") (photos: $total)"
[[ $(sq "select count(*) from analysis_tags where library_id = '$id' and tag = 'fixture'") == "$total" ]] \
  || fail "suggested tags missing"
st=$(cli status)
grep -q "analysis.*fake-vision (self-hosted): reachable" <<<"$st" || fail "status: $st"

step "The monthly allowance is set by a server command (D15.5)"
out=$(cli libraries:analysis-allowance "$id" 5)
grep -qE "5 analyses per month, [0-9]+ used this month" <<<"$out" || fail "allowance command: $out"
api "$BASE$L/analysis" | json "d['allowance']" | grep -q "'limit': 5" || fail "allowance not shown"
cli libraries:analysis-allowance "$id" unlimited >/dev/null

step "Switching analysis off deletes its results; on analyzes again (D15.6)"
api -X PUT -H 'content-type: application/json' -d '{"enabled":false}' "$BASE$L/analysis" \
  | json "d['enabled'], d['done']" | grep -qx "False 0" || fail "switch off"
[[ $(sq "select count(*) from analysis_results where library_id = '$id'") == 0 ]] || fail "results left"
api -X PUT -H 'content-type: application/json' -d '{"enabled":true}' "$BASE$L/analysis" >/dev/null
wait_for "$L/analysis" "d['enabled'] and d['total']>0 and d['done']==d['total'] and d['waiting']==0" 180
