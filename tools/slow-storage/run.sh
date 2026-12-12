#!/usr/bin/env bash
# Slow-storage unit lane (slow-storage plan, decision 7). Runs storage-heavy test files on a
# real disk with every fsync and fdatasync under TMPDIR delayed by SLOWFS_MS (default 50)
# through the LD_PRELOAD shim slowfs.c. Linux only.
#
#   TMPDIR=/scratch/on/a/real/disk tools/slow-storage/run.sh [extra vitest arguments]
set -euo pipefail
cd "$(dirname "$0")/../.."
: "${TMPDIR:?Set TMPDIR to scratch space on the disk under test}"
scratch=$(realpath "$TMPDIR")
# ci/tests keeps scratch in tmpfs (PR #41); this lane exists to measure a real disk instead.
if [[ $(stat -f -c %T "$scratch") == tmpfs ]]; then
  echo "TMPDIR $scratch is tmpfs; the slow-storage lane needs a real disk" >&2
  exit 2
fi
work=$(mktemp -d "$scratch/slowfs.XXXXXX")
cc -shared -fPIC -O2 -Wall -Wextra -Werror -o "$work/slowfs.so" tools/slow-storage/slowfs.c -ldl
log="$work/sync.log"

# One or two files per storage owner, chosen for durable-write volume. The agent's Journal and
# the backend's metadata store each open, migrate and commit with synchronous=FULL; staging and
# output transfer sync files and directories; admission commits per decision. reader and
# ownership are the two files that failed `startup_timeout` and `progress_timeout` in the
# 2.1.0 run before PR #41 moved ci/tests scratch into memory.
#
# Not here: the staging prepare files (close, races, prepare). Their fixture gives the attempt a
# 1 s wall budget (offer timeoutMs 1000), which bounds the whole prepare. At 50 ms per fsync a
# prepare takes longer, so it correctly fails `deadline`. The fixture's budget, not the
# product, is too tight for slow storage.
files=(
  agent/test/journal/journal.test.ts
  agent/test/journal/progress.test.ts
  agent/test/journal/checkpoint.test.ts
  app/test/storage/transactions.test.ts
  app/test/storage/runs.test.ts
  app/test/storage/execution-foundation-upgrade.test.ts
  agent/test/staging/output-scan.test.ts
  agent/test/staging-namespace/native.test.ts
  agent/test/output-transfer/reader.test.ts
  agent/test/output-transfer/sticky-close.test.ts
  app/test/output-transfer/composed.test.ts
  agent/test/admission/ownership.test.ts
  agent/test/admission/settlement.test.ts
  agent/test/admission/staging.test.ts
)

status=0
# The product's own 5 s startup and no-progress watchdogs are unchanged. Only vitest's 10 s
# per-test harness limit is raised: a test that makes 100 serial durable commits needs more
# than 10 s at 50 ms per commit without anything being wrong.
LD_PRELOAD="$work/slowfs.so" SLOWFS_MS="${SLOWFS_MS:-50}" SLOWFS_MATCH="$scratch/" SLOWFS_LOG="$log" \
  npx --no-install vitest run --testTimeout=60000 --hookTimeout=60000 "${files[@]}" "$@" || status=$?

# Prove the shim was in the test processes: a lane that delayed nothing tested nothing.
touch "$log"
awk '{calls[$2]++; waited += $3} END {
  for (op in calls) printf "%s: %d calls\n", op, calls[op]
  printf "delayed sync calls: %d, total injected wait: %.1f s\n", NR, waited / 1000
}' "$log"
delayed=$(wc -l <"$log")
if ((delayed < 500)); then
  echo "Only $delayed sync calls were delayed; the shim did not reach the storage tests" >&2
  status=1
fi
exit "$status"
