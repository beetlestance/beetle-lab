#!/usr/bin/env bash
# Qualifies the `task-runner` engine provider (decision 061) against a runner built from a local checkout and the local
# Docker daemon. Free. It builds Lab's images from this checkout, starts a task-owned S3 double, image registry and
# runner, registers the engine as a task, installs Lab with Compose and the provider set to `task-runner`, and runs
# five cases through Lab's public API: a finished run, a cancel, an out-of-memory run, an engine container killed
# mid-run, and a start the runner holds at its concurrency (429) and then admits. Everything is named after $ID and
# removed at the end.
#
#   RUNNER_CHECKOUT=/path/to/runner RUNNER_TASK_LABEL=... RUNNER_HOLDER_LABELS=... RUNNER_ACTIVATE_PATH=... \
#     tools/qualification/task-runner/qualify.sh          # up, cases, down
#   KEEP=1 RUNNER_CHECKOUT=... tools/qualification/task-runner/qualify.sh               # leave it up (down: `down`)
#   ID=<id> tools/qualification/task-runner/qualify.sh down
#
# RUNNER_CHECKOUT is a directory holding the runner's source (a Rust crate whose `serve --port` binary speaks the
# contract in docs/system/contracts/task-runner.md and takes the environment set in `runner_up` below). The build
# happens in $WORK with a task-owned target folder; nothing in the checkout is touched. cargo comes from PATH, or set
# CARGO_HOME and RUSTUP_HOME for an existing toolchain. Needs Docker, curl, python3 and free ports.
set -euo pipefail

SOURCE=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)
ID=${ID:-$(od -An -N3 -tx1 /dev/urandom | tr -d ' \n')}
WORK=${WORK:-${TMPDIR:-/tmp}/beetle-runner-qual-$ID}
PORT=${PORT:-14611}          # Lab's browser port
RUNNER_PORT=${RUNNER_PORT:-18111}
S3_PORT=${S3_PORT:-19111}
REGISTRY_PORT=${REGISTRY_PORT:-15111}
S3_IMAGE=${S3_IMAGE:-motoserver/moto:5.1.22}
DRIVER_IMAGE=${DRIVER_IMAGE:-node:24-alpine}
INSTANCE=trq-$ID
PROJECT=beetle-$INSTANCE
NET=beetle-qual-$ID-net
PREFIX=bqual$ID
SERVICE=beetle-engines TASK=k6
export BEETLE_INSTANCE=$INSTANCE BEETLE_PORT=$PORT
for role in agent:agent backend:backend frontend:frontend installer:installer engine:k6 export:k6-export; do
  export "BEETLE_$(echo "${role%%:*}" | tr a-z A-Z)_IMAGE=beetle-qual-$ID-${role##*:}:qual"
done
ENGINE_REF=127.0.0.1:$REGISTRY_PORT/beetle-qual-$ID/k6:qual
FAILED=0

log() { printf '%s %s\n' "$(date +%H:%M:%S)" "$*"; }
compose() { (cd "$SOURCE" && docker compose -f docker-compose.yml -f "$WORK/override.yml" --env-file "$WORK/compose.env" "$@"); }
drive() {
  docker run --rm --user "$(id -u):$(id -g)" --network host -e "BEETLE_ORIGIN=http://127.0.0.1:$PORT" \
    -e DRIVE_STATE=/w/state.json -v "$WORK/drive:/w" -v "$SOURCE/tools/qualification/kubernetes/drive.ts:/w/drive.ts:ro" \
    "$DRIVER_IMAGE" node /w/drive.ts "$@"
}
expect() { # name, wanted fragment, got
  if [[ $3 == *"$2"* ]]; then log "PASS  $1: $3"; else log "FAIL  $1: wanted $2, got $3"; FAILED=1; fi
}
# Runner-specific, so the operator supplies them (the runner's documentation says): the label its task containers carry,
# the labels that make a container count against one task's concurrency (__SERVICE__ and __TASK__ are replaced), and the
# path that makes an uploaded revision the active one.
: "${RUNNER_TASK_LABEL:?set RUNNER_TASK_LABEL (key=value on every task container the runner starts)}"
: "${RUNNER_HOLDER_LABELS:?set RUNNER_HOLDER_LABELS (space-separated key=value labels, with __SERVICE__ and __TASK__)}"
: "${RUNNER_ACTIVATE_PATH:?set RUNNER_ACTIVATE_PATH (the API path that activates an uploaded revision)}"
active() { docker ps -q --filter "label=$RUNNER_TASK_LABEL" --filter "name=$PREFIX"; }

# The runner's own state lives in an S3 double and an image registry, both task-owned.
runner_up() {
  [[ -n ${RUNNER_CHECKOUT:-} ]] || { echo "set RUNNER_CHECKOUT to the runner's source directory" >&2; exit 2; }
  mkdir -p "$WORK/runner-src" "$WORK/runner-target" "$WORK/drive"
  tar -C "$RUNNER_CHECKOUT" -cf - --exclude target --exclude node_modules --exclude .git . | tar -C "$WORK/runner-src" -xf -
  (cd "$WORK/runner-src" && CARGO_TARGET_DIR="$WORK/runner-target" cargo build --release --quiet) >"$WORK/runner-build.log" 2>&1 \
    || { tail -30 "$WORK/runner-build.log"; exit 1; }
  docker network create "$NET" >/dev/null
  docker run -d --name "beetle-qual-$ID-s3" -p "127.0.0.1:$S3_PORT:5000" "$S3_IMAGE" >/dev/null
  docker run -d --name "beetle-qual-$ID-registry" -p "127.0.0.1:$REGISTRY_PORT:5000" registry:2 >/dev/null
  until curl -fsS -X PUT "http://127.0.0.1:$S3_PORT/task-defs" >/dev/null 2>&1; do sleep 1; done
  local binary
  binary=$WORK/runner-target/release/$(sed -n 's/^name *= *"\(.*\)"/\1/p' "$WORK/runner-src/Cargo.toml" | head -1)
  cd "$WORK" # the runner writes its own scratch files to its working directory
  MINIO_ENDPOINT=http://127.0.0.1:$S3_PORT MINIO_ACCESS_KEY=qual MINIO_SECRET_KEY=qualqualqual MINIO_BUCKET=task-defs \
    DOCKER_NETWORK=$NET CONTAINER_PREFIX=$PREFIX REGISTRY_URL=http://127.0.0.1:$REGISTRY_PORT REGISTRY_USERNAME=qual \
    REGISTRY_PASSWORD=qual AWS_REGION=us-east-1 nohup "$binary" serve --port "$RUNNER_PORT" >"$WORK/runner.log" 2>&1 &
  echo $! >"$WORK/runner.pid"; disown
  cd "$SOURCE"
  until curl -fsS "http://127.0.0.1:$RUNNER_PORT/api/services" >/dev/null 2>&1; do sleep 1; done
}
# Registers the engine task: the image's own entrypoint, root with only SETUID and SETGID, a read-only root, the three
# scratch folders, /tmp in memory, Lab's targets network, and ceilings and environment keys for what Lab overrides.
register() {
  docker build -q -t "$BEETLE_ENGINE_IMAGE" --target engine -f "$SOURCE/engines/k6/Dockerfile" "$SOURCE" >/dev/null
  docker tag "$BEETLE_ENGINE_IMAGE" "$ENGINE_REF" && docker push "$ENGINE_REF" >/dev/null
  cat >"$WORK/taskdef.json" <<JSON
{"service":"$SERVICE","containers":[],"tasks":[{"name":"$TASK","image":"$ENGINE_REF","user":"0:0",
"resources":{"memory_mb":512,"cpus":1,"pids_limit":256},"cap_drop":["ALL"],"cap_add":["SETUID","SETGID"],
"read_only_rootfs":true,"tmpfs":["/tmp:size=64m"],"scratch":["/beetle/input","/beetle/output","/beetle/secrets"],
"networks":["beetle-$INSTANCE-targets"],
"on_demand":{"max_concurrent":1,"allow":{"resources":{"memory_mb":1024,"cpus":2,"pids_limit":512},
"env":["BEETLE_ENGINE_REPORT_URL","BEETLE_ENGINE_LAUNCH"],"command":false}},
"max_runtime_secs":600,"stop_grace_secs":10,"retain_secs":120}]}
JSON
  local revision
  revision=$(curl -fsS -X POST -H 'content-type: application/json' --data "@$WORK/taskdef.json" \
    "http://127.0.0.1:$RUNNER_PORT/api/services/$SERVICE/upload" | python3 -c 'import sys,json;print(json.load(sys.stdin)["revision"])')
  curl -fsS -X POST -H 'content-type: application/json' -d "{\"service\":\"$SERVICE\",\"revision\":$revision}" \
    "http://127.0.0.1:$RUNNER_PORT$RUNNER_ACTIVATE_PATH" >/dev/null
}
lab_up() {
  cat >"$WORK/override.yml" <<YML
services:
  agent:
    extra_hosts: ["host.docker.internal:host-gateway"]
YML
  cat >"$WORK/compose.env" <<ENV
BEETLE_ENGINE_PROVIDER=task-runner
BEETLE_TASK_RUNNER_URL=http://host.docker.internal:$RUNNER_PORT
BEETLE_TASK_RUNNER_SERVICE=$SERVICE
BEETLE_TASK_RUNNER_TASK=$TASK
ENV
  log "building Lab's images and installing it as $PROJECT on port $PORT"
  compose build >"$WORK/build.log" 2>&1 || { tail -30 "$WORK/build.log"; exit 1; }
  compose up -d >"$WORK/up.log" 2>&1 || { tail -30 "$WORK/up.log"; exit 1; }
  until [[ $(docker inspect -f '{{.State.Health.Status}}' "$PROJECT-agent" 2>/dev/null) == healthy ]]; do sleep 2; done
  register
  docker run -d --name "beetle-qual-$ID-target" --network "beetle-$INSTANCE-targets" --read-only --memory 128m "$DRIVER_IMAGE" node -e '
    const big = Buffer.alloc(1024, 97);
    require("http").createServer((q, r) => r.end(q.url === "/big" ? big : "ok")).listen(8080)' >/dev/null
  drive login && drive setup "http://beetle-qual-$ID-target:8080"
}
cases() {
  local run
  log "case 1: finished run"
  run=$(drive start ok); expect finished '"outcome":"passed"' "$(drive wait "$run" 120)"
  log "case 2: cancel"
  run=$(drive start long); sleep 15; drive cancel "$run"; expect cancel '"state":"cancelled"' "$(drive wait "$run" 60)"
  log "case 3: out of memory"
  run=$(drive start oom); expect oom '"reason":"memory_limit"' "$(drive wait "$run" 120)"
  log "case 4: engine container killed mid-run"
  run=$(drive start long); sleep 15; docker kill $(active) >/dev/null
  expect lost '"reason":"runtime_lost"' "$(drive wait "$run" 90)"
  log "case 5: the runner is at its concurrency (429), then admits"
  # A container carrying the runner's task labels holds the task's one slot, as another caller's run would.
  local labels=() item
  for item in ${RUNNER_HOLDER_LABELS//__SERVICE__/$SERVICE}; do labels+=(--label "${item//__TASK__/$TASK}"); done
  docker run -d --name "$PREFIX-holder" "${labels[@]}" alpine sleep 300 >/dev/null
  run=$(drive start ok); sleep 14; docker rm -f "$PREFIX-holder" >/dev/null
  expect held-then-admitted '"outcome":"passed"' "$(drive wait "$run" 120)"
  expect runner-429 held "$([[ $(grep -c '"status":429' "$WORK/runner.log" || true) -gt 0 ]] && echo held || echo never-refused)"
  log "cleanup: no engine container may be active"
  sleep 5; expect none-active 0 "$(active | wc -l | tr -d ' ')"
}
down() {
  log "removing everything of $ID"
  docker rm -f "beetle-qual-$ID-target" >/dev/null 2>&1 || true
  [[ -f $WORK/override.yml ]] && compose down -v >/dev/null 2>&1 || true
  [[ -f $WORK/runner.pid ]] && kill "$(cat "$WORK/runner.pid")" >/dev/null 2>&1 || true
  docker rm -f "beetle-qual-$ID-target" "beetle-qual-$ID-s3" "beetle-qual-$ID-registry" "$PREFIX-holder" >/dev/null 2>&1 || true
  docker ps -aq --filter "name=$PREFIX" | xargs docker rm -f >/dev/null 2>&1 || true
  docker network rm "$NET" >/dev/null 2>&1 || true
  docker rmi -f "$ENGINE_REF" >/dev/null 2>&1 || true
  for role in agent backend frontend installer k6 k6-export; do docker rmi -f "beetle-qual-$ID-$role:qual" >/dev/null 2>&1 || true; done
  rm -rf "$WORK"
}
case ${1:-all} in
  down) down ;;
  up) runner_up; lab_up; log "up: ID=$ID WORK=$WORK (run \`ID=$ID $0 down\` to remove)" ;;
  all)
    [[ ${KEEP:-} == 1 ]] || trap down EXIT
    runner_up; lab_up; cases
    exit $FAILED ;;
  *) echo "usage: $0 [all|up|down]" >&2; exit 2 ;;
esac
