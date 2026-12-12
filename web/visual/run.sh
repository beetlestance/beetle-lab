#!/bin/sh
# Builds the web app on the host, then renders screenshots in the pinned Playwright
# container so baselines match on every machine. Extra arguments go to `playwright test`,
# e.g. `web/visual/run.sh --update-snapshots` or `web/visual/run.sh specs/overview.visual.ts`.
# `--a11y-only` (first argument) runs only the accessibility scan, without comparing screenshots.
set -eu
if [ "${1:-}" = --a11y-only ]; then
  shift
  export VISUAL_A11Y_ONLY=1
fi
repo=$(cd "$(dirname "$0")/../.." && pwd)
cd "$repo"
if [ "${VISUAL_SKIP_BUILD:-0}" != 1 ]; then npx vite build --config web/vite.config.ts --logLevel warn; fi
[ -d web/visual/node_modules/@playwright/test ] || (cd web/visual && npm ci --no-audit --no-fund)
# A Git worktree may link its node_modules to the main checkout; mount the link targets too.
# Docker Desktop resolves links on the host, so a link reached through them points there.
links=""
for dir in node_modules contracts/node_modules web/node_modules web/visual/node_modules; do
  if [ -L "$dir" ]; then links="$links -v $(cd "$dir" && pwd -P):/repo/$dir"; fi
done
# node_modules/@beetle/contracts (-> ../../contracts, imported by world/) would land in the
# main checkout; mount this checkout's contracts entries there so its own sources are used
# (entry by entry, with its linked node_modules mounted from where the link points).
if [ -L node_modules ] && [ -L node_modules/@beetle/contracts ]; then
  target=$(cd node_modules/@beetle/contracts && pwd -P)
  for entry in contracts/*; do
    if [ "$entry" != contracts/node_modules ]; then links="$links -v $repo/$entry:$target/${entry#contracts/}"; fi
  done
  if [ -L contracts/node_modules ]; then links="$links -v $(cd contracts/node_modules && pwd -P):$target/node_modules"; fi
fi
# A real node_modules whose packages are absolute links into another checkout: mount
# that checkout's node_modules at its own path, read-only, so the links resolve.
for dir in node_modules web/node_modules; do
  if [ -d "$dir" ] && [ ! -L "$dir" ]; then
    for pkg in "$dir"/*; do
      target=$(readlink "$pkg" || true)
      case "$target" in /*) links="$links -v $(dirname "$target"):$(dirname "$target"):ro" && break ;; esac
    done
  fi
done
# shellcheck disable=SC2086 # $links is a list of separate -v arguments.
exec docker run --rm --init --ipc=host \
  -v "$repo:/repo" $links -w /repo/web/visual \
  -e VISUAL_WORKERS -e VISUAL_THROTTLE -e VISUAL_A11Y -e VISUAL_A11Y_ONLY -e CI \
  mcr.microsoft.com/playwright:v1.65.1-noble \
  npx playwright test "$@"
