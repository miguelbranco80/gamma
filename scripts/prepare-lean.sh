#!/usr/bin/env bash
# Pin the release archive. Install only in the checkout's ignored tools folder.
set -euo pipefail
cd "$(dirname "$0")/.."
version=4.22.0
dest="tools/lean-$version"
case "$(uname -sm)" in
  'Linux x86_64')
    platform=linux
    sha=85097a4d659fe388193a5efb0c413b880e101f1290cc41d00eb60847b18f064e ;;
  'Darwin arm64')
    platform=darwin_aarch64
    sha=84b21a78dc2d3b08b235178faeee4da5c650dad5a9fcafb121022a697d6c56e2 ;;
  *) echo "Set LEAN to an installed Lean $version executable for this platform." >&2; exit 1 ;;
esac

if [[ -e "$dest" ]]; then
  "$dest/bin/lean" --version | grep -F "Lean (version $version,"
  exit 0
fi
mkdir -p tools
stage=$(mktemp -d tools/.lean-XXXXXXXX)
trap 'rm -rf -- "$stage"' EXIT
archive="$stage/lean.tar.zst"
if [[ -n "${LEAN_ARCHIVE:-}" ]]; then
  cp "$LEAN_ARCHIVE" "$archive"
else
  curl --fail --location --retry 3 --output "$archive" \
    "https://github.com/leanprover/lean4/releases/download/v$version/lean-$version-$platform.tar.zst"
fi
echo "$sha  $archive" | shasum -a 256 --check
mkdir "$stage/release"
zstd -dc "$archive" | tar -xf - -C "$stage/release" --strip-components=1
"$stage/release/bin/lean" --version | grep -F "Lean (version $version,"
mv "$stage/release" "$dest"
