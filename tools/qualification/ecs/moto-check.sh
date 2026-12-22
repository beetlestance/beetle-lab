#!/usr/bin/env bash
# Runs moto-check.ts against a task-owned moto container on a task-owned port, then removes it. Free; needs
# Docker, Node 24 and `npm ci` in the checkout. Fake credentials only.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/../../.."
ID=$(od -An -N3 -tx1 /dev/urandom | tr -d ' \n')
PORT=${PORT:-$((20000 + RANDOM % 20000))}
NAME=beetle-moto-$ID
IMAGE=${MOTO_IMAGE:-motoserver/moto:5.1.22}
trap 'docker rm -f "$NAME" >/dev/null 2>&1 || true' EXIT
docker run -d --name "$NAME" -p "127.0.0.1:$PORT:5000" "$IMAGE" >/dev/null
for _ in $(seq 1 60); do curl -fsS "http://127.0.0.1:$PORT/moto-api/" >/dev/null 2>&1 && break; sleep 1; done
AWS_ENDPOINT_URL_ECS=http://127.0.0.1:$PORT AWS_ACCESS_KEY_ID=test AWS_SECRET_ACCESS_KEY=test \
  node --import tsx tools/qualification/ecs/moto-check.ts
