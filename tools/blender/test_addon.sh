#!/bin/sh
# Round-trip test for the Blender region add-on (needs the blender and server images).
#   tools/blender/test_addon.sh
set -e
cd "$(dirname "$0")/../.."
OUT=.data/addon-test
mkdir -p "$OUT"
# The containers run as uid 1000; let them write here whoever owns the checkout.
chmod a+rwx .data "$OUT"
docker compose run --rm --no-deps server npx tsx tools/pipeline/export-region.ts oljaer --out "$OUT/oljaer.manifest.json"
docker compose --profile tools run --rm blender blender -b --factory-startup --python-exit-code 1 \
  -P tools/blender/test_addon.py -- "$OUT/oljaer.manifest.json" "$OUT/oljaer.exported.manifest.json"
docker compose run --rm --no-deps server npx tsx tools/pipeline/verify-manifest.ts "$OUT/oljaer.manifest.json" "$OUT/oljaer.exported.manifest.json"
