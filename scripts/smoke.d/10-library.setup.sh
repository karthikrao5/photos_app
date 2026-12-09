# Fixture photo library for the library checks (sourced by smoke.sh before start).
(cd apps/api && node --import tsx scripts/make-fixtures.ts "$WORK/photos" >/dev/null)
