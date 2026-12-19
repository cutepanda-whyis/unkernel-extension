// SPDX-License-Identifier: MIT
// The extension's own kernel and distro assets: this module replaces the
// upstream build's `virtual:unkernel-kernel` (vite.config.ts alias), which
// pointed at the release mirror on the web. Everything lives in the
// extension's vendor/ directory:
//   vendor/unkernel-up.wasm / vendor/unkernel-smp.wasm  split of unkernel.wasm
//   vendor/virgl.mjs + vendor/virgl.wasm                guest GL (WebGL2)
//   vendor/kwvk-naga.wasm                               guest Vulkan (WebGPU)
//   vendor/alpine.erofs, vendor/debian.erofs            distro images
//
// chrome-extension:// resources ignore Range requests, while the SDK's
// HttpBase (the distro images) needs 206 responses. At module load (top-level
// await, before any page code runs) each image is probed once and, where
// Range is unsupported, read into a blob: URL: Chromium's blob loader honors
// Range with 206 + Content-Range (the same path <video> seeking uses), and
// with no ETag/Last-Modified the SDK's strict change validation passes. The
// image then lives in memory for the page's lifetime (a reload frees it).
// The kernel, GL, Vulkan and fs modules need no Range.

function extUrl(path: string): URL {
	const rt = (globalThis as { chrome?: { runtime?: { getURL?: (p: string) => string } } }).chrome?.runtime;
	const href = rt?.getURL ? rt.getURL(path) : new URL(`/${path}`, location.href).href;
	return new URL(href);
}

export const kernelUrl: URL = extUrl("vendor/unkernel-up.wasm");
export const kernelSmpUrl: URL | null = extUrl("vendor/unkernel-smp.wasm");
export const glUrl: URL | null = extUrl("vendor/virgl.mjs");
export const vkShaderUrl: URL | null = extUrl("vendor/kwvk-naga.wasm");
export const distros: { name: string; url: string; size: number }[] = [
	{ name: "debian", url: extUrl("vendor/debian.erofs").href, size: 77791232 },
	{ name: "alpine", url: extUrl("vendor/alpine.erofs").href, size: 4046848 },
];

/** The blob: URL of a distro image whose origin ignores Range (keyed by name). */
const blobUrls = new Map<string, string>();

async function rangeSupported(url: string): Promise<boolean> {
	try {
		const probe = await fetch(url, { headers: { range: "bytes=0-255" }, cache: "no-cache" });
		probe.body?.cancel().catch(() => {});
		return probe.status === 206;
	} catch {
		return false;
	}
}

async function asBlobUrl(url: string): Promise<string | undefined> {
	try {
		const res = await fetch(url, { cache: "no-cache" });
		if (!res.ok) throw new Error(`HTTP ${res.status}`);
		return URL.createObjectURL(await res.blob());
	} catch (e) {
		console.warn(`[assets] could not read ${url}: ${(e as Error).message}`);
		return undefined;
	}
}

for (const d of distros) {
	if (await rangeSupported(d.url)) continue;
	const blob = await asBlobUrl(d.url);
	if (blob) {
		blobUrls.set(d.name, blob);
		console.log(`[assets] ${d.name}: ${d.url} -> blob: URL (${d.size} bytes; no Range from chrome-extension://)`);
	}
}

/**
 * The URL the SDK should open for a distro: its blob: URL where Range is
 * unsupported, else its own URL. The distro's `url` stays the original for
 * session identity (session.ts compares it across reloads); boot.ts calls
 * this for the page's openDistroDisk() and for the worker's distro spec.
 */
export function diskUrl(distro: { name: string; url: string }): string {
	return blobUrls.get(distro.name) ?? distro.url;
}
