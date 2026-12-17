#!/bin/sh
# Runs the bundled harness inside the agent's pinned node:24-alpine image as uid 1000.
# Bundle first, from the repository root:
#   npx esbuild docs/evidence/guard-pacing-921eedb0/harness/guard-pacing.ts --bundle --platform=node \
#     --format=esm --outfile=<dir>/h.mjs --banner:js="import{createRequire as __cr}from'module';const require=__cr(import.meta.url);"
# then, with this script copied into <dir>:
#   docker run --rm --cpus=1 --memory=256m --pids-limit=64 --mount type=volume,dst=/work -v <dir>:/h \
#     -v "$PWD/contracts/fixtures:/repo/contracts/fixtures:ro" <node:24-alpine image> \
#     /h/container.sh <out.json> 20 <paced|unpaced> 8,16,32,64
# Usage: container.sh <output file name in /h> <seconds per trial> <paced|unpaced> <watch counts> [paced tasks]
# The optional fifth argument sets PACED_TASKS, an exploration of another pacing limit.
# The default thread pool (4) throughout: the agent does not set UV_THREADPOOL_SIZE.
chown 1000:1000 /work
if [ -n "$5" ]; then T="PACED_TASKS=$5"; else T=""; fi
su node -s /bin/sh -c "cd /repo && env TMPDIR=/work $T node /h/h.mjs /h/$1 $2 $3 $4"
