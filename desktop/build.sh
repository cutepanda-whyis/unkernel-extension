#!/bin/sh
# SPDX-License-Identifier: MIT
# Rebuild the extension's desktop page: sync upstream + overlay + patches
# (desktop/sync-upstream.sh), Vite build (desktop/web) -> unkernel-extension/desktop/,
# and the public/ files copied with cp after Vite (see vite.config.ts:
# publicDir is false because Vite's copyFileSync trips this sandbox's node shim).
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NODE="$ROOT/vendor/node-v24.9.0-linux-x64/bin/node"
[ -x "$NODE" ] || NODE=node
sh "$ROOT/desktop/sync-upstream.sh"
if command -v python3 >/dev/null 2>&1; then
	python3 "$ROOT/desktop/tools/make-icons.py" || echo "build: icon generation failed (using existing unkernel-extension/icons/)" >&2
fi
cd "$ROOT/desktop/web"
# Vite's outDir sits outside the web project, so it never clears it and hashed
# chunks would pile up across builds. assets/ is purely Vite output (the
# public/ files land in the delivery root, not under assets/), so drop it.
rm -rf "$ROOT/unkernel-extension/desktop/assets"
"$NODE" "$ROOT/desktop/web/node_modules/vite/bin/vite.js" build
cp -r public/. "$ROOT/unkernel-extension/desktop/"
# Upstream's /reset.html is the website's reset page (inline script, root-relative links):
# the extension's reset is panel/reset.html, and MV3's CSP blocks that page's script anyway.
rm -f "$ROOT/unkernel-extension/desktop/reset.html"

# Licence files. The Vite licenses plugin emits desktop/licenses.md (upstream
# THIRD-PARTY.md + bundled npm package texts + theme notices); the About
# dialog links to the absolute /licenses.md, which resolves at the extension
# root, so move it there. Full licence texts and the theme notices also sit
# under licenses/ (GPL-2.0.txt is upstream's LICENSE; LICENSE-MIT.txt is the
# SDK/page MIT text; THIRD-PARTY.md and the themes' NOTICE.md/LICENSE*/OFL*
# are copied verbatim). unkernel-extension/LICENSE is the hand-written summary.
EXT="$ROOT/unkernel-extension"
mv "$EXT/desktop/licenses.md" "$EXT/licenses.md"
rm -rf "$EXT/licenses"
mkdir -p "$EXT/licenses/themes"
cp "$ROOT/desktop/LICENSE" "$EXT/licenses/GPL-2.0.txt"
cp "$ROOT/desktop/LICENSE-MIT" "$EXT/licenses/LICENSE-MIT.txt"
cp "$ROOT/desktop/THIRD-PARTY.md" "$EXT/licenses/THIRD-PARTY.md"
if command -v rsync >/dev/null 2>&1; then
	rsync -a --prune-empty-dirs --include='*/' --include='NOTICE.md' --include='LICENSE*' --include='OFL*.txt' --exclude='*' \
		"$ROOT/desktop/web/src/themes/" "$EXT/licenses/themes/"
else
	# Portable fallback: copy only the licence/notice files, keeping the tree.
	(cd "$ROOT/desktop/web/src/themes" && find . -type f \( -name 'NOTICE.md' -o -name 'LICENSE*' -o -name 'OFL*.txt' \)) \
		| while IFS= read -r f; do
			mkdir -p "$EXT/licenses/themes/$(dirname "$f")"
			cp "$ROOT/desktop/web/src/themes/$f" "$EXT/licenses/themes/$f"
		done
fi
# LICENSE and README live at the repo root; the built extension stays self-contained.
cp "$ROOT/LICENSE" "$EXT/LICENSE"
cp "$ROOT/README.md" "$EXT/README.md"
echo "built -> $EXT/desktop (licences -> $EXT/licenses.md, $EXT/licenses/)"
