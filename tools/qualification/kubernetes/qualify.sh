#!/usr/bin/env bash
# Qualifies the `kubernetes` engine provider on a task-owned kind cluster (plan EP4). Free: kind runs in
# Docker. It builds Lab's images from this checkout, installs Lab with Compose and the provider set to
# `kubernetes`, and runs five cases through the public API: a finished run, a cancel, an out-of-memory run,
# an engine pod deleted mid-run (twice: forced, and with the default grace) and an agent that cannot read the
# cluster for 100 s (its status is unknown). Everything it creates is named after $ID and removed at the end.
#
#   tools/qualification/kubernetes/qualify.sh            # up, cases, down
#   KEEP=1 tools/qualification/kubernetes/qualify.sh     # leave everything up to look around (down: `down`)
#   ID=<id> tools/qualification/kubernetes/qualify.sh down
#
# Needs Docker (Linux, or Docker Desktop), curl and a free port. kind and kubectl are downloaded into $WORK
# (pinned, checksum-checked), never installed globally. Nothing outside $WORK and the names below is touched.
set -euo pipefail

SOURCE=$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)
ID=${ID:-$(od -An -N3 -tx1 /dev/urandom | tr -d ' \n')}
WORK=${WORK:-${TMPDIR:-/tmp}/beetle-k8s-qual-$ID}
KIND_VERSION=${KIND_VERSION:-v0.33.0}
KUBECTL_VERSION=${KUBECTL_VERSION:-v1.37.0}
PORT=${PORT:-14567}
CLUSTER=beetle-qual-$ID
INSTANCE=k8sq-$ID
PROJECT=beetle-$INSTANCE
NAMESPACE=beetle-engines
TARGET=beetle-qual-$ID-target
DRIVER_IMAGE=${DRIVER_IMAGE:-node:24-alpine}
export KUBECONFIG=$WORK/admin.kubeconfig
export BEETLE_INSTANCE=$INSTANCE BEETLE_PORT=$PORT
for role in agent:agent backend:backend frontend:frontend installer:installer engine:k6 export:k6-export; do
  export "BEETLE_$(echo "${role%%:*}" | tr a-z A-Z)_IMAGE=beetle-qual-$ID-${role##*:}:qual"
done
ENGINE_IMAGE=$BEETLE_ENGINE_IMAGE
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

tools() {
  mkdir -p "$WORK/bin" "$WORK/drive"
  local os arch
  os=$(uname -s | tr A-Z a-z)
  arch=$(uname -m); [[ $arch == x86_64 ]] && arch=amd64; [[ $arch == aarch64 ]] && arch=arm64
  if ! command -v kind >/dev/null; then
    curl -fsSL -o "$WORK/bin/kind" "https://github.com/kubernetes-sigs/kind/releases/download/$KIND_VERSION/kind-$os-$arch"
    curl -fsSL "https://github.com/kubernetes-sigs/kind/releases/download/$KIND_VERSION/kind-$os-$arch.sha256sum" \
      | (cd "$WORK/bin" && sed "s/kind-$os-$arch/kind/" | { sha256sum -c - 2>/dev/null || shasum -a 256 -c -; })
    chmod +x "$WORK/bin/kind"
  fi
  if ! command -v kubectl >/dev/null; then
    curl -fsSL -o "$WORK/bin/kubectl" "https://dl.k8s.io/release/$KUBECTL_VERSION/bin/$os/$arch/kubectl"
    echo "$(curl -fsSL "https://dl.k8s.io/release/$KUBECTL_VERSION/bin/$os/$arch/kubectl.sha256")  $WORK/bin/kubectl" \
      | { sha256sum -c - || shasum -a 256 -c -; }
    chmod +x "$WORK/bin/kubectl"
  fi
  export PATH=$WORK/bin:$PATH
}
cluster_up() {
  log "creating kind cluster $CLUSTER"
  docker network inspect kind >/dev/null 2>&1 || touch "$WORK/kind-network-is-ours"
  kind create cluster --name "$CLUSTER" --wait 120s >"$WORK/kind.log" 2>&1 || { cat "$WORK/kind.log"; exit 1; }
  docker build -q -t "$ENGINE_IMAGE" --target engine -f "$SOURCE/engines/k6/Dockerfile" "$SOURCE" >/dev/null
  kind load docker-image "$ENGINE_IMAGE" --name "$CLUSTER" >/dev/null
  kubectl apply -f "$SOURCE/tools/qualification/kubernetes/manifests.yaml" >/dev/null
}
# Lab's agent joins the kind network with a fixed address (engines call it there) and logs in as the
# provider's own ServiceAccount, so the run also proves the Role is enough.
lab_up() {
  local subnet base cp ca token
  subnet=$(docker network inspect kind --format '{{range .IPAM.Config}}{{.Subnet}} {{end}}' | tr ' ' '\n' | grep -E '^[0-9]+\.[0-9.]+/' | head -1)
  base=${subnet%/*}; base=${base%.*}
  cp=$CLUSTER-control-plane
  ca=$(kubectl config view --raw --minify -o 'jsonpath={.clusters[0].cluster.certificate-authority-data}')
  token=$(kubectl -n $NAMESPACE create token beetle-agent --duration=2h)
  (umask 077; cat >"$WORK/kubeconfig" <<KUBE
apiVersion: v1
kind: Config
current-context: agent
clusters: [{name: kind, cluster: {server: "https://$cp:6443", certificate-authority-data: $ca}}]
users: [{name: beetle-agent, user: {token: $token}}]
contexts: [{name: agent, context: {cluster: kind, user: beetle-agent, namespace: $NAMESPACE}}]
KUBE
  )
  chmod 0644 "$WORK/kubeconfig"
  AGENT_IP=$base.250 TARGET_IP=$base.240
  cat >"$WORK/override.yml" <<YML
services:
  agent:
    volumes:
      - {type: bind, source: $WORK/kubeconfig, target: /etc/beetle/kubeconfig, read_only: true}
    networks:
      control: {}
      targets: {}
      kind: {ipv4_address: $AGENT_IP}
networks:
  kind: {name: kind, external: true}
YML
  cat >"$WORK/compose.env" <<ENV
BEETLE_ENGINE_PROVIDER=kubernetes
BEETLE_K8S_NAMESPACE=$NAMESPACE
BEETLE_K8S_IMAGE=$ENGINE_IMAGE
BEETLE_K8S_KUBECONFIG=/etc/beetle/kubeconfig
BEETLE_ENGINE_CALLBACK_HOST=$AGENT_IP
ENV
  log "building Lab's images and installing it as $PROJECT on port $PORT"
  compose build >"$WORK/build.log" 2>&1 || { tail -30 "$WORK/build.log"; exit 1; }
  # A task-owned target for k6 to hit, on the kind network so engine pods reach it.
  docker run -d --name "$TARGET" --network kind --ip "$TARGET_IP" --read-only --memory 128m "$DRIVER_IMAGE" node -e '
    const big = Buffer.alloc(1024, 97);
    require("http").createServer((q, r) => r.end(q.url === "/big" ? big : "ok")).listen(8080)' >/dev/null
  compose up -d >"$WORK/up.log" 2>&1 || { tail -30 "$WORK/up.log"; exit 1; }
  until [[ $(docker inspect -f '{{.State.Health.Status}}' "$PROJECT-agent" 2>/dev/null) == healthy ]]; do sleep 2; done
  drive login && drive setup "http://$TARGET_IP:8080"
}
running_pod() { kubectl -n $NAMESPACE get pods -o jsonpath='{range .items[?(@.status.phase=="Running")]}{.metadata.name}{end}'; }
leftovers() { kubectl -n $NAMESPACE get jobs,pods --no-headers 2>/dev/null | wc -l | tr -d ' '; }

cases() {
  local run
  log "case 1: finished run"
  run=$(drive start ok); expect finished '"outcome":"passed"' "$(drive wait "$run" 90)"
  log "case 2: cancel"
  run=$(drive start long); sleep 15; drive cancel "$run"; expect cancel '"state":"cancelled"' "$(drive wait "$run" 60)"
  log "case 3: out of memory"
  run=$(drive start oom); expect oom '"reason":"memory_limit"' "$(drive wait "$run" 120)"
  log "case 4: engine pod force-deleted mid-run"
  run=$(drive start long); sleep 15; kubectl -n $NAMESPACE delete pod "$(running_pod)" --grace-period=0 --force >/dev/null 2>&1
  expect lost-forced '"reason":"runtime_lost"' "$(drive wait "$run" 60)"
  log "case 5: engine pod deleted mid-run with the default grace"
  run=$(drive start long); sleep 15; kubectl -n $NAMESPACE delete pod "$(running_pod)" --wait=false >/dev/null
  expect lost-graceful '"reason":"runtime_lost"' "$(drive wait "$run" 60)"
  log "case 6: the agent cannot read the cluster for 100 s (its RoleBinding is removed): unknown status"
  run=$(drive start long); sleep 15; kubectl -n $NAMESPACE delete rolebinding beetle-agent >/dev/null; sleep 100
  kubectl apply -f "$SOURCE/tools/qualification/kubernetes/manifests.yaml" >/dev/null
  expect unknown-status '"reason":"runtime_lost"' "$(drive wait "$run" 120)"
  log "cleanup: waiting for retirement to remove every Job (about a minute)"
  for _ in $(seq 1 24); do [[ $(leftovers) == 0 ]] && break; sleep 10; done
  expect reaped 0 "$(leftovers)"
}
down() {
  log "removing everything of $ID"
  export PATH=$WORK/bin:$PATH
  [[ -f $WORK/override.yml ]] && compose down -v >/dev/null 2>&1 || true
  docker rm -f "$TARGET" >/dev/null 2>&1 || true
  kind delete cluster --name "$CLUSTER" >/dev/null 2>&1 || true
  # kind leaves its network behind; remove it only if this run created it and nothing is attached.
  if [[ -f $WORK/kind-network-is-ours && $(docker network inspect kind --format '{{len .Containers}}' 2>/dev/null) == 0 ]]; then
    docker network rm kind >/dev/null 2>&1 || true
  fi
  for role in agent backend frontend installer k6 k6-export; do docker rmi -f "beetle-qual-$ID-$role:qual" >/dev/null 2>&1 || true; done
  rm -rf "$WORK"
}
case ${1:-all} in
  down) down ;;
  up) tools; cluster_up; lab_up; log "up: ID=$ID WORK=$WORK (run \`ID=$ID $0 down\` to remove)" ;;
  all)
    tools
    [[ ${KEEP:-} == 1 ]] || trap down EXIT
    cluster_up; lab_up; cases
    exit $FAILED ;;
  *) echo "usage: $0 [all|up|down]" >&2; exit 2 ;;
esac
