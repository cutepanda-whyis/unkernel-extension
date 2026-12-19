// SPDX-License-Identifier: MIT
// Rebuild desktop/'s merged working tree from a pristine upstream source
// (pithings/unkernel: web/, js/, assets/):
//   desktop/{web,js,assets}  <-  <upstream>/{web,js,assets}   (fresh copy; node_modules and package-lock.json of web are kept)
//   desktop/{LICENSE,LICENSE-MIT,THIRD-PARTY.md} <- <upstream>/…  (licence texts and third-party notice; shipped by build.sh)
//   desktop/overlay/.        ->  desktop/                      (files the extension owns: overwrite, never delete)
//   desktop/patches/*.patch  ->  desktop/web                   (small edits to upstream files, applied with `patch -p1`)
//   tools/prepare-web.mjs                                      (transforms index.html/package.json, generates early.js)
// Usage: desktop/sync-upstream.sh [upstream-dir]
//   upstream-dir defaults to the newest vendor/src/unkernel-* directory.
// desktop/web and desktop/js are disposable: edit desktop/overlay or
// desktop/patches instead, then re-run this (or build.sh, which calls it).
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { prepareWeb } from "./prepare-web.mjs";

const desktop = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = path.resolve(desktop, "..");

function latestUpstream() {
	const dir = path.join(root, "vendor", "src");
	const names = fs.existsSync(dir)
		? fs.readdirSync(dir).filter((n) => n.startsWith("unkernel-")).sort()
		: [];
	if (!names.length) throw new Error(`sync-upstream: no vendor/src/unkernel-* directory; pass the upstream source dir as $1`);
	return path.join(dir, names[names.length - 1]);
}

const upstream = process.argv[2] ? path.resolve(process.argv[2]) : latestUpstream();
for (const rel of [
	"web/index.html",
	"web/package.json",
	"js/core/index.ts",
	"assets/logo.svg",
	"LICENSE",
	"LICENSE-MIT",
	"THIRD-PARTY.md",
]) {
	if (!fs.existsSync(path.join(upstream, rel))) {
		throw new Error(`sync-upstream: ${upstream} is not an upstream unkernel source (missing ${rel})`);
	}
}

// Copies prefer rsync (fast, and this workspace's node shim aborts on
// fs.copyFileSync — the same reason vite.config.ts sets publicDir: false),
// but fall back to node's fs on machines without rsync. Set
// SYNC_UPSTREAM_NO_RSYNC=1 to test the fallback locally.

let useRsync = process.env.SYNC_UPSTREAM_NO_RSYNC !== "1";
if (useRsync) {
	try {
		execFileSync("rsync", ["--version"], { stdio: "ignore" });
	} catch {
		useRsync = false;
	}
}

/** Mirror src/ into dst/ (deleting extras), keeping excluded top-level names. */
function mirror(src, dst, excludeTop = []) {
	if (useRsync) {
		const args = ["-a", "--delete"];
		for (const name of excludeTop) args.push(`--exclude=/${name}`);
		execFileSync("rsync", [...args, `${src}/`, `${dst}/`], { stdio: "inherit" });
		return;
	}
	// Portable fallback: rebuild dst from src, temporarily stashing the
	// excluded top-level names (a same-disk rename keeps node_modules cheap).
	const stash = path.join(path.dirname(dst), `.sync-stash-${process.pid}`);
	fs.mkdirSync(stash, { recursive: true });
	const kept = [];
	for (const name of excludeTop) {
		const p = path.join(dst, name);
		if (fs.existsSync(p)) {
			fs.renameSync(p, path.join(stash, name));
			kept.push(name);
		}
	}
	fs.rmSync(dst, { recursive: true, force: true });
	fs.cpSync(src, dst, { recursive: true });
	for (const name of kept) fs.renameSync(path.join(stash, name), path.join(dst, name));
	fs.rmSync(stash, { recursive: true, force: true });
}

/** Copy overlay files over desktop/ without deleting anything. */
function overlay(src, dst) {
	if (useRsync) {
		execFileSync("rsync", ["-a", `${src}/`, `${dst}/`], { stdio: "inherit" });
		return;
	}
	fs.cpSync(src, dst, { recursive: true, force: true });
}

console.log(`sync-upstream: upstream = ${upstream}`);

// 0. Upstream's licence texts and third-party notice: the base of
// desktop/licenses.md (read by the licenses plugin in vite.config.ts) and
// of unkernel-extension/licenses/ (filled by build.sh).
for (const name of ["LICENSE", "LICENSE-MIT", "THIRD-PARTY.md"]) {
	fs.writeFileSync(path.join(desktop, name), fs.readFileSync(path.join(upstream, name)));
}

// 1. Pristine upstream trees.
mirror(path.join(upstream, "assets"), path.join(desktop, "assets"));
mirror(path.join(upstream, "js"), path.join(desktop, "js"));
mirror(path.join(upstream, "web"), path.join(desktop, "web"), ["node_modules", "package-lock.json"]);

// 2. Overlay: files the extension owns.
overlay(path.join(desktop, "overlay"), desktop);

// 3. Patches: small edits to upstream files (paths relative to desktop/web).
const patchesDir = path.join(desktop, "patches");
const patches = fs.existsSync(patchesDir) ? fs.readdirSync(patchesDir).filter((n) => n.endsWith(".patch")).sort() : [];
for (const name of patches) {
	console.log(`sync-upstream: patch ${name}`);
	execFileSync("patch", ["--no-backup-if-mismatch", "-p1", "-d", path.join(desktop, "web"), "-i", path.join(patchesDir, name)], { stdio: "inherit" });
}

// 4. index.html / package.json / early.js.
prepareWeb();

console.log("sync-upstream: done (if upstream's devDependencies changed, run npm install in desktop/web)");
