// SPDX-License-Identifier: MIT
// Build for the Chrome extension page: the upstream unkernel web app
// (web/, MIT) with the SDK from source (../js/, MIT), built to a static
// page under unkernel-extension/desktop/ instead of the Nitro/Vercel site.
// Differences from the upstream web/vite.config.ts:
//   - no Nitro server: the extension's page is local files;
//   - `virtual:unkernel-kernel` is src/kernel-assets.ts (the extension's
//     vendor/ files, not the release mirror), and __KW_WISP__ is empty;
//   - js/core/net-wisp.ts resolves to src/net-fetchbridge.ts (same API), so
//     the page and the worker get the extension's fetch bridge instead of a
//     Wisp WebSocket server;
//   - base /desktop/ so the page's files resolve under the extension root,
//     next to the unchanged vendor/ directory;
//   - licenses.md is generated from desktop/THIRD-PARTY.md + the bundled npm
//     packages + the theme NOTICE files (the upstream plugin, extended with
//     the themes; see licenses() below). No dev-server route: builds only.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const here = path.dirname(fileURLToPath(import.meta.url));
const outDir = fileURLToPath(new URL("../../unkernel-extension/desktop", import.meta.url));
const assetsModule = fileURLToPath(new URL("./src/kernel-assets.ts", import.meta.url));
const bridgeModule = fileURLToPath(new URL("./src/net-fetchbridge.ts", import.meta.url));

/** The SDK's Wisp backend module -> the extension's fetch bridge (same module API). */
const netBridge: Plugin = {
	name: "extension-net-bridge",
	enforce: "pre",
	resolveId(source) {
		if (/(^|\/)net-wisp\.ts$/.test(source)) return bridgeModule;
	},
};

// --- licenses.md (ported from upstream web/vite.config.ts, plus themes) ---

/** Where Vite lists the client's bundled packages (build.license), replaced by licenses.md. */
const BUNDLED_LICENSES = ".vite/license.json";

/** A package in Vite's build.license list. */
type BundledPackage = { name: string; version: string; identifier?: string; text?: string };

/**
 * Packages the page carries that Vite's list misses: it follows the JS
 * module graph, and src/style.css's @import of the fonts is not in it.
 */
const CSS_PACKAGES = ["@fontsource-variable/geist", "@fontsource-variable/geist-mono"];

const require = createRequire(import.meta.url);

/** Every NOTICE.md / LICENSE* / OFL*.txt under src/themes, sorted by path. */
function themeFiles(): string[] {
	const dir = path.join(here, "src", "themes");
	const found: string[] = [];
	const walk = (d: string) => {
		for (const e of readdirSync(d, { withFileTypes: true })) {
			const p = path.join(d, e.name);
			if (e.isDirectory()) walk(p);
			else if (/^(NOTICE\.md|LICENSE[^/]*|OFL[^/]*\.txt)$/.test(e.name)) found.push(p);
		}
	};
	if (existsSync(dir)) walk(dir);
	return found.sort();
}

/**
 * licenses.md: THIRD-PARTY.md (its relative links made links into the
 * repository), then the bundled packages and CSS_PACKAGES with their
 * license texts, then the desktop themes' notices and vendored licences
 * (upstream keeps these next to each theme; Vite never copies them).
 */
function licenses(bundled: BundledPackage[]): string {
	const repo = "https://github.com/pithings/unkernel/blob/main/"; // src/config.ts REPO
	const notice = readFileSync(path.join(here, "..", "THIRD-PARTY.md"), "utf8")
		.replace(/^<!--.*-->\n/gm, "")
		.replace(/\]\((?![a-z]+:)([^)]+)\)/g, (_, p: string) => `](${repo}${p})`);
	const all = new Map(bundled.map((p) => [p.name, p]));
	for (const name of CSS_PACKAGES) {
		if (all.has(name)) continue;
		const dir = path.dirname(require.resolve(`${name}/package.json`));
		const pkg = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")) as { version: string; license?: string };
		const file = ["LICENSE", "LICENSE.md", "OFL.txt"].map((f) => path.join(dir, f)).find((f) => existsSync(f));
		if (!file) throw new Error(`[licenses] ${name} has no license file`);
		all.set(name, { name, version: pkg.version, identifier: pkg.license, text: readFileSync(file, "utf8").trim() });
	}
	const packages = [...all.values()]
		.sort((a, b) => a.name.localeCompare(b.name))
		.map(
			(p) =>
				`### ${p.name} ${p.version}${p.identifier ? ` (${p.identifier})` : ""}\n\n${
					p.text ? `\`\`\`\n${p.text.replaceAll("```", "'''")}\n\`\`\`` : "No license text in the package."
				}\n`,
		);
	const themes = themeFiles().map((file) => {
		const rel = path.relative(path.join(here, "src"), file).split(path.sep).join("/");
		const text = readFileSync(file, "utf8")
			.replace(/^<!--.*-->\n/gm, "")
			.trim()
			.replaceAll("```", "'''");
		return `### src/${rel}\n\n\`\`\`\`markdown\n${text}\n\`\`\`\`\n`;
	});
	return (
		`${notice}\n## The page's packages\n\n${packages.join("\n")}` +
		`\n## The desktop themes\n\nThese ship inside the page bundle (fonts, icons, wallpapers); their notices and vendored licences live next to them in upstream's ` +
		`src/themes/, and are reproduced here verbatim.\n\n${themes.join("\n")}`
	);
}

/**
 * Emits desktop/licenses.md in place of Vite's JSON list of bundled packages
 * (same mechanism as upstream's "unkernel:licenses", build only: the
 * extension has no dev server). build.sh moves the file to the extension
 * root, where the About dialog's /licenses.md link resolves.
 */
const licensesPlugin: Plugin = {
	name: "extension-licenses",
	generateBundle: {
		order: "post", // after vite:license
		handler(_, bundle) {
			if (this.environment.name !== "client") return;
			const list = bundle[BUNDLED_LICENSES];
			if (list?.type !== "asset") throw new Error(`[licenses] Vite gave no ${BUNDLED_LICENSES}`);
			delete bundle[BUNDLED_LICENSES];
			this.emitFile({
				type: "asset",
				fileName: "licenses.md",
				source: licenses(JSON.parse(String(list.source)) as BundledPackage[]),
			});
		},
	},
};

export default defineConfig({
	base: "/desktop/",
	// public/ is copied over the output by build.sh (cp): this sandbox's node
	// shim aborts the process on Vite's fs.copyFileSync of the public dir.
	publicDir: false,
	build: {
		target: "esnext",
		outDir,
		emptyOutDir: true,
		// The page's bundled packages, as JSON for extension-licenses (client only).
		license: { fileName: BUNDLED_LICENSES },
	},
	// The SDK's worker mode (?worker=1): js/web/worker.ts starts a module worker.
	worker: { format: "es", plugins: () => [netBridge] },
	resolve: {
		alias: { "virtual:unkernel-kernel": assetsModule },
	},
	define: {
		__KW_WISP__: "[]",
		// The About dialog's build details (src/env.d.ts): the bundled release v0.3.0-261211-8c60aa6 (Linux 7.3.8+).
		__KW_BUILD__: JSON.stringify({ linux: "7.3.8+", kernel: "v0.3.0-261211-8c60aa6", commit: "8c60aa6", date: "2026-12-11T00:00:00.000Z" }),
	},
	plugins: [netBridge, licensesPlugin, react(), tailwindcss()],
});
