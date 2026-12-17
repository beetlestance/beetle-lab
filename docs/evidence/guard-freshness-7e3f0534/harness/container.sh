#!/bin/sh
# Runs the bundled harness inside the agent's pinned node:24-alpine image as uid 1000.
# Bundle first, from the repository root:
#   npx esbuild docs/evidence/guard-freshness-7e3f0534/harness/guard-freshness.ts --bundle --platform=node \
#     --format=esm --outfile=<dir>/h.mjs --banner:js="import{createRequire as __cr}from'module';const require=__cr(import.meta.url);"
# then, with this script copied into <dir>:
#   docker run --rm --cpus=1 --memory=256m --pids-limit=64 --mount type=volume,dst=/work -v <dir>:/h \
#     -v "$PWD/contracts/fixtures:/repo/contracts/fixtures:ro" <node:24-alpine image> /h/container.sh <4|8|16> <out.json> 20
# Usage: container.sh <pool size, or unset for the default 4> <output file name in /h> <seconds per trial>
chown 1000:1000 /work
if [ "$1" = unset ] || [ "$1" = 4 ]; then P=""; else P="UV_THREADPOOL_SIZE=$1"; fi
su node -s /bin/sh -c "cd /repo && env TMPDIR=/work $P node /h/h.mjs /h/$2 $3"
