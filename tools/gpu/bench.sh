#!/bin/sh
# Frame-rate benchmark on the host's NVIDIA GPU (DESIGN.md §20).
# Needs the dev stack (`docker compose up`) and a host driver matching the image's
# NVIDIA_VERSION (see Dockerfile). Usage: tools/gpu/bench.sh [extra env, e.g. BENCH_PRESETS=high]
set -e
here=$(cd "$(dirname "$0")" && pwd)
# The userspace must match the *loaded* kernel module, which can lag the installed
# packages (an unattended upgrade before the next reboot), so take the number from it.
installed=$(dpkg-query -W -f='${Version}' 'nvidia-kernel-common-*' 2>/dev/null | head -1)
loaded=$(sed -n 's/.*Kernel Module  *\([0-9][0-9.]*\).*/\1/p' /proc/driver/nvidia/version 2>/dev/null)
ver=${loaded:+$loaded-${installed#*-}}
ver=${ver:-$installed}
[ -n "$loaded" ] && [ "${installed%%-*}" != "$loaded" ] && echo "note: driver $loaded is loaded, $installed installed: using $ver (a reboot loads the new one)" >&2
flavour=$(dpkg-query -W -f='${Package}\n' 'nvidia-kernel-common-*' 2>/dev/null | head -1 | sed -n 's/.*-[0-9]*\(-server\)$/\1/p')
branch=$(echo "$ver" | cut -d. -f1)
docker build -q -t 3dworld-gpu-bench --build-arg NVIDIA_VERSION="$ver" --build-arg NVIDIA_BRANCH="$branch" --build-arg NVIDIA_FLAVOUR="$flavour" "$here" >/dev/null
devs=""
for d in /dev/nvidia0 /dev/nvidiactl /dev/nvidia-modeset /dev/dri; do [ -e "$d" ] && devs="$devs --device $d"; done
# shellcheck disable=SC2086
exec docker run --rm --network host $devs -e BENCH_URL -e BENCH_PRESETS -e BENCH_BACKENDS -e BENCH_SECONDS -e BENCH_SCENES -e BENCH_LINEUP -e BENCH_JSON=/out/bench.json \
  -v "$here/bench.mjs:/bench/bench.mjs:ro" -v "${BENCH_OUT:-$here}:/out" 3dworld-gpu-bench \
  sh -c 'cd /bench && npm init -y >/dev/null && npm i -s playwright@1.66.1 >/dev/null 2>&1 && node bench.mjs'
