#!/bin/sh
set -eu

root=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
context=$(mktemp -d)
trap 'rm -rf "$context"' EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
image=enoia-runtime-probe:local

git -C "$root" ls-files -z --cached --others --exclude-standard -- apps/runtime-core > "$context/files"
mkdir "$context/source"
tar -cf "$context/source.tar" -C "$root" --null -T "$context/files"
tar -xf "$context/source.tar" -C "$context/source"
docker build -f "$root/scripts/Dockerfile.runtime-probe" -t "$image" "$context/source/apps/runtime-core"
if [ "${1:-}" = "--build-only" ]; then exit 0; fi
docker run --rm --init --network none \
  --mount "type=bind,source=$root/scripts,target=/enoia/scripts,readonly" \
  --mount "type=bind,source=$root/packages/runtime-daemon/src,target=/enoia/packages/runtime-daemon/src,readonly" \
  "$image" "$@"
