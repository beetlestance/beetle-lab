#!/bin/sh
# Host driver: bundles the harness, writes one archive per shape on a task-owned Docker volume, then
# measures the recovery read in a fresh container limited like the agent service in compose.rewrite.yml
# (1 CPU, 256 MiB, pids 64, uid 1000) on the agent's pinned node:24-alpine image.
#
# Usage, from the repository root:  run.sh <image> <results dir> <repeats> <shape>...
# Set COLD=1 to drop the Docker VM's page cache (a privileged one-shot container) before each
# shape's measurement, so its first repeat reads from disk. BALLAST_MIB and CONTEND are passed to recovery.mjs.
set -eu
IMAGE=$1 RESULTS=$2 REPEATS=$3
shift 3
HERE=$(cd "$(dirname "$0")" && pwd)
BUNDLE=$(mktemp -d)
VOLUME=beetle-stopped-archive-$$
trap 'docker volume rm -f "$VOLUME" >/dev/null; rm -rf "$BUNDLE"' EXIT
for name in archive recovery; do
  npx esbuild "$HERE/$name.ts" --bundle --platform=node --format=esm --log-level=warning \
    --outfile="$BUNDLE/$name.mjs" \
    --banner:js="import{createRequire as __cr}from'module';const require=__cr(import.meta.url);"
done
mkdir -p "$RESULTS"
docker volume create "$VOLUME" >/dev/null
docker run --rm -v "$VOLUME:/work" "$IMAGE" chown 1000:1000 /work
for shape in "$@"; do
  docker run --rm --network none --user 1000:1000 -v "$VOLUME:/work" -v "$BUNDLE:/h:ro" "$IMAGE" \
    sh -c "mkdir /work/$shape && node /h/archive.mjs /work/$shape $shape"
  if [ "${COLD:-0}" = 1 ]; then
    docker run --rm --privileged "$IMAGE" sh -c 'sync; echo 3 > /proc/sys/vm/drop_caches'
  fi
  docker run --rm --network none --cpus=1 --memory=256m --pids-limit=64 --user 1000:1000 \
    -e "BALLAST_MIB=${BALLAST_MIB:-0}" -e "CONTEND=${CONTEND:-0}" \
    -v "$VOLUME:/work" -v "$BUNDLE:/h:ro" -v "$RESULTS:/out" "$IMAGE" \
    node --expose-gc /h/recovery.mjs "/work/$shape" "/out/$shape.json" "$REPEATS"
  docker run --rm -v "$VOLUME:/work" "$IMAGE" rm -rf "/work/$shape"
done
