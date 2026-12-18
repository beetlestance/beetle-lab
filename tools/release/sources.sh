#!/bin/bash
# Collects the source code for the third-party software inside one release's published images,
# so the GitHub release can offer it next to the images (the GPL and AGPL require this).
#
#   sources.sh REPOSITORY VERSION OUT_DIRECTORY
#
# For every role and architecture it reads the image's Alpine package database, then fetches
# each package's Alpine recipe (APKBUILD and patches) at the exact aports commit the package was
# built from, plus the upstream source files that recipe names. abuild runs in a throwaway Alpine
# container with no credentials. The engine images also carry the k6 binary (AGPL-3.0); its
# tagged source is added. Node.js and nginx are permissively licensed and are not collected.
# Beetle Lab's own source is the tagged GitHub archive. The result is OUT_DIRECTORY/sources.tar.gz.
set -euo pipefail

repository=$1
version=$2
out=$3
roles=(frontend backend agent installer engine export)
alpine=alpine:3.24

work=$(mktemp -d "${TMPDIR:-/tmp}/beetle-sources.XXXXXX")
trap 'rm -rf "$work"' EXIT
mkdir -p "$out" "$work/tree/alpine" "$work/tree/distfiles"
packages=$work/packages.tsv
: > "$packages"

for role in "${roles[@]}"; do
  for arch in amd64 arm64; do
    image="$repository:$version-$role"
    docker pull -q --platform "linux/$arch" "$image" > /dev/null
    container=$(docker create --platform "linux/$arch" "$image")
    docker cp "$container:/lib/apk/db/installed" - | tar -xO > "$work/installed"
    docker rm -f "$container" > /dev/null
    # One record per package: P name, V version, o origin, c aports commit, L licence.
    awk -v image="$version-$role/$arch" -F: '
      /^P:/ { p = substr($0, 3) } /^V:/ { v = substr($0, 3) } /^o:/ { o = substr($0, 3) }
      /^c:/ { c = substr($0, 3) } /^L:/ { l = substr($0, 3) }
      /^$/ { if (p != "") print image "\t" p "\t" v "\t" o "\t" c "\t" l; p = v = o = c = l = "" }
      END { if (p != "") print image "\t" p "\t" v "\t" o "\t" c "\t" l }
    ' "$work/installed" >> "$packages"
  done
done

# Packages with no aports commit come from a vendor's own repository (nginx.org's nginx, BSD
# licensed); they stay listed in packages.tsv. Strip the "-dirty" suffix abuild may record.
awk -F'\t' '$5 != ""' "$packages" | cut -f4,5 | sed 's/-dirty$//' | sort -u > "$work/origins.tsv"
echo "Collecting $(wc -l < "$work/origins.tsv") Alpine recipes from $(sort -u -k1,1 "$packages" | wc -l) image inventories."

# Recipes come from the GitHub mirror of aports: gitlab.alpinelinux.org refuses CI runners (HTTP 418).
# A shallow, blob-less fetch per commit downloads only the trees and the one recipe's files.
git init -q "$work/aports"
git -C "$work/aports" remote add origin https://github.com/alpinelinux/aports.git
while IFS=$'\t' read -r origin commit; do
  target="$work/tree/alpine/$origin-${commit:0:12}"
  git -C "$work/aports" fetch -q --depth 1 --filter=blob:none origin "$commit"
  for section in main community; do
    mkdir -p "$target"
    if git -C "$work/aports" archive "$commit" "$section/$origin" 2> /dev/null \
      | tar -x -C "$target" --strip-components=2 && [ -f "$target/APKBUILD" ]; then
      break
    fi
  done
  [ -f "$target/APKBUILD" ] || { echo "No recipe for $origin at $commit" >&2; exit 1; }
done < "$work/origins.tsv"

# abuild resolves each recipe's source= list, downloads it and checks every file against the
# recipe's sha512sums. Alpine's distfiles mirror is tried first (an upstream host can be down);
# the files are handed back to the runner's user.
docker run --rm --network bridge -v "$work/tree:/tree" -e SRCDEST=/tree/distfiles \
  -e HOST_ID="$(id -u):$(id -g)" "$alpine" sh -euc '
  trap "rm -rf /tree/alpine/*/src; chown -R \"\$HOST_ID\" /tree; chmod -R a+rX /tree" EXIT
  apk add -q abuild
  for recipe in /tree/alpine/*/; do
    cd "$recipe"
    for branch in v3.24 v3.23 edge; do
      export DISTFILES_MIRROR=https://distfiles.alpinelinux.org/distfiles/$branch
      if abuild -F fetch > /dev/null 2>&1 && abuild -F verify > /dev/null 2>&1; then continue 2; fi
    done
    echo "Could not fetch the sources for $recipe" >&2
    exit 1
  done
'

k6=$(sed -n 's/^ARG K6_IMAGE=grafana\/k6:\([^@]*\)@.*/\1/p' engines/k6/Dockerfile)
curl -fsSL --retry 3 -o "$work/tree/k6-$k6.tar.gz" "https://github.com/grafana/k6/archive/refs/tags/v$k6.tar.gz"

{
  printf 'Beetle Lab %s: source code for the third-party software in the published images.\n\n' "$version"
  printf 'alpine/      Alpine recipes (APKBUILD, patches) at the aports commit each package was built from\n'
  printf 'distfiles/   the upstream source files those recipes name, verified against their sha512sums\n'
  printf 'k6-%s.tar.gz the k6 source for the binary in the engine images (AGPL-3.0)\n' "$k6"
  printf 'packages.tsv every installed package: image, package, version, origin, aports commit, licence\n\n'
  printf 'Beetle Lab itself: https://github.com/beetlestance/beetle-lab/archive/refs/tags/v%s.tar.gz\n' "$version"
} > "$work/tree/README.txt"
sort -u "$packages" > "$work/tree/packages.tsv"

tar -czf "$out/sources.tar.gz" -C "$work/tree" \
  README.txt packages.tsv alpine distfiles "k6-$k6.tar.gz"
ls -l "$out/sources.tar.gz"
