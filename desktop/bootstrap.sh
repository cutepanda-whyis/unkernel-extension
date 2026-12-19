#!/bin/sh
# SPDX-License-Identifier: MIT
# Fetch what this repo does not commit: the pristine upstream source tree
# (vendor/src/unkernel-<tag>/, read by desktop/tools/sync-upstream.mjs) and the
# release binaries the desktop page loads at runtime (unkernel-extension/vendor/).
# Existing files are skipped, so re-running is a no-op; delete a file (or vendor/)
# to refetch it. Bump UPSTREAM_TAG here, then re-run sync-upstream.sh/build.sh.
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

UPSTREAM_REPO="pithings/unkernel"
UPSTREAM_TAG="v0.3.0-261211-8c60aa6"
SRC_NAME="unkernel-${UPSTREAM_TAG#v}"  # GitHub's tag tarball extracts to <repo>-<tag without the leading v>
SRC_DIR="$ROOT/vendor/src/$SRC_NAME"
VENDOR="$ROOT/unkernel-extension/vendor"
# Runtime files the desktop page loads from vendor/ (same names as upstream's release assets).
ASSETS="unkernel-up.wasm unkernel-smp.wasm virgl.mjs virgl.wasm kwvk-naga.wasm alpine.erofs debian.erofs"

fetch() { # fetch <url> <dest>
	if [ ! -s "$2" ]; then
		echo "bootstrap: fetching $2"
		if command -v curl >/dev/null 2>&1; then
			curl -fL --retry 3 --retry-delay 2 -o "$2.part" "$1"
		elif command -v wget >/dev/null 2>&1; then
			wget -q -O "$2.part" "$1"
		else
			echo "bootstrap: need curl or wget to fetch $1" >&2
			return 1
		fi
		mv "$2.part" "$2"
	fi
}

# 1. Upstream sources (GitHub tag tarball). Extracts the whole pristine tree so
#    `diff -ru vendor/src/unkernel-*/... desktop/...` stays meaningful.
if [ ! -f "$SRC_DIR/web/index.html" ]; then
	mkdir -p "$ROOT/vendor/src"
	ARCHIVE="$ROOT/vendor/upstream-$UPSTREAM_TAG.tar.gz"
	fetch "https://codeload.github.com/$UPSTREAM_REPO/tar.gz/refs/tags/$UPSTREAM_TAG" "$ARCHIVE"
	tar -xzf "$ARCHIVE" -C "$ROOT/vendor/src"
	rm -f "$ARCHIVE"
fi

# 2. Release binaries + the SDK MIT text they ship next to.
mkdir -p "$VENDOR"
for name in $ASSETS; do
	fetch "https://github.com/$UPSTREAM_REPO/releases/download/$UPSTREAM_TAG/$name" "$VENDOR/$name"
done
cp "$SRC_DIR/LICENSE-MIT" "$VENDOR/LICENSE-MIT"

echo "bootstrap: done. Next: sh desktop/sync-upstream.sh && (cd desktop/web && npm install) && sh desktop/build.sh"
