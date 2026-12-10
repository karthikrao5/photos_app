# Place names from the GeoNames data baked into the image (ADR-0016, D16.3; chunk 22).
step "Photos are named from their location, offline; place: finds them (D16.3, D16.4)"
mlog=$("${DC[@]}" logs migrate 2>&1)
grep -qE "Places: [0-9,]+ (loaded|already loaded)" <<<"$mlog" || fail "migrate didn't load places: ${mlog: -400}"
count() { api -G "$BASE$L/lists/search" --data-urlencode "q=$1" | json "d['total']"; }
kyoto=$(count place:kyoto)
[[ $kyoto -gt 0 ]] || fail "place:kyoto found nothing"
[[ $(count place:japan) == "$kyoto" ]] || fail "place:japan ($(count place:japan)) and place:kyoto ($kyoto) differ"
[[ $(count place:KYŌTO) == "$kyoto" ]] || fail "accents aren't ignored"
