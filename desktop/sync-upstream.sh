#!/bin/sh
# SPDX-License-Identifier: MIT
# Refresh desktop/{web,js,assets} from the pristine upstream source (default:
# newest vendor/src/unkernel-*), then re-apply desktop/overlay and
# desktop/patches and the index.html/package.json transforms.
# Usage: sh desktop/sync-upstream.sh [upstream-source-dir]
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
NODE="$ROOT/vendor/node-v24.9.0-linux-x64/bin/node"
[ -x "$NODE" ] || NODE=node
exec "$NODE" "$ROOT/desktop/tools/sync-upstream.mjs" "$@"
