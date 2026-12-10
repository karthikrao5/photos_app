#!/usr/bin/env bash
# Fetches the GeoNames place files into apps/api/geonames for development (ADR-0016, D16.3),
# then `pnpm db:migrate` (or `pnpm --filter @photos/api cli places:load`) loads them.
set -euo pipefail
cd "$(dirname "$0")/.."
mkdir -p geonames && cd geonames
base=${GEONAMES_URL:-https://download.geonames.org/export/dump}
curl -fsSLO "$base/cities1000.zip" && unzip -oq cities1000.zip && rm cities1000.zip
curl -fsSLO "$base/admin1CodesASCII.txt"
curl -fsSLO "$base/countryInfo.txt"
wc -l cities1000.txt admin1CodesASCII.txt countryInfo.txt
