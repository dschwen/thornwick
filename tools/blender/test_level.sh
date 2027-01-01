#!/bin/sh
# Region level file test (DESIGN.md §13.1): needs the family .blend files the asset
# factory writes (docker compose --profile tools run --rm blender).
#   tools/blender/test_level.sh
set -e
cd "$(dirname "$0")/../.."
OUT=.data/level-test
mkdir -p "$OUT"
chmod a+rwx .data "$OUT"
docker compose run --rm --no-deps server npx tsx tools/pipeline/export-region.ts oljaer --out "$OUT/oljaer.manifest.json"
docker compose --profile tools run --rm blender blender -b --factory-startup --python-exit-code 1 \
  -P tools/blender/test_level.py -- "$OUT/oljaer.manifest.json" assets/blend assets/blend/region_oljaer.blend "$OUT/oljaer.level.manifest.json" | tee "$OUT/log.txt"
grep -q LEVEL_OK "$OUT/log.txt"
docker compose run --rm --no-deps server npx tsx tools/pipeline/verify-manifest.ts "$OUT/oljaer.manifest.json" "$OUT/oljaer.level.manifest.json" --plain
