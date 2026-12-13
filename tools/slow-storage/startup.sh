#!/usr/bin/env bash
# Injected-latency startup lane (decisions 041 and 042). The Linux equivalent of the local #50
# experiments (docs/evidence/slow-storage-acfd88df): a fresh and an upgrade start of the backend
# metadata database and of the agent Journal, with every fsync and fdatasync under TMPDIR delayed
# by each of SLOWFS_STARTUP_DELAYS (default 200 and 1000 ms) through the LD_PRELOAD shim
# slowfs.c. Each start must succeed; the durations go to the job log, the step summary and
# SLOWFS_STARTUP_RECORD. Linux only.
#
#   TMPDIR=/scratch/on/a/real/disk SLOWFS_STARTUP_RECORD=/abs/startup.json tools/slow-storage/startup.sh
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${TMPDIR:?Set TMPDIR to scratch space on the disk under test}"
scratch=$(realpath "$TMPDIR")
if [[ $(stat -f -c %T "$scratch") == tmpfs ]]; then
  echo "TMPDIR $scratch is tmpfs; the startup lane needs a real disk" >&2
  exit 2
fi
record="${SLOWFS_STARTUP_RECORD:?Set SLOWFS_STARTUP_RECORD to an absolute output path}"
delays="${SLOWFS_STARTUP_DELAYS:-200 1000}"
work=$(mktemp -d "$scratch/slowstart.XXXXXX")
cc -shared -fPIC -O2 -Wall -Wextra -Werror -o "$work/slowfs.so" tools/slow-storage/slowfs.c -ldl
rows="$work/startup.jsonl"
files=(app/test/storage/slow-startup.test.ts agent/test/journal/slow-startup.test.ts)

status=0
for ms in $delays; do
  # The product's 5 s startup and no-progress bounds are unchanged; only vitest's per-test limit
  # is raised, because at 1 s per fsync a fresh start takes tens of seconds without anything wrong.
  LD_PRELOAD="$work/slowfs.so" SLOWFS_MS="$ms" SLOWFS_MATCH="$scratch/" SLOWFS_LOG="$work/sync-$ms.log" \
    SLOWFS_STARTUP_OUT="$rows" \
    npx --no-install vitest run --maxWorkers=1 --testTimeout=600000 --hookTimeout=60000 "${files[@]}" || status=$?
done
touch "$rows"
node --import tsx tools/slow-storage/startup-summary.ts "$rows" "$record" "$delays" || status=1
exit "$status"
