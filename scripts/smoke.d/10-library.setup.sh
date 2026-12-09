# Fixture photo library for the library checks (sourced by smoke.sh before start): the sample
# photos plus SMOKE_BULK dated photos spread over ~2 years, enough to scroll and scrub.
SMOKE_BULK=240
(cd apps/api && node --import tsx scripts/make-fixtures.ts "$WORK/photos" --bulk "$SMOKE_BULK" >/dev/null)
