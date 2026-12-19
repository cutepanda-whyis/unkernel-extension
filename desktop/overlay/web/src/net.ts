// SPDX-License-Identifier: MIT
// The page's guest network for the Chrome extension: the SDK's NetStack
// over the extension's fetch() bridge (src/net-fetchbridge.ts), instead of
// the upstream Wisp servers. vite.config.ts resolves the SDK's
// js/core/net-wisp.ts to that module, so the upstream `wisp` network spec
// (and the direct wispBackend() calls in apk.ts / download.ts) build the
// bridge on the page thread and in the worker alike.
import { NetStack, type NetSpec, type TailscaleSpec } from "./sdk.ts";
import { httpBridgeBackend } from "./net-fetchbridge.ts";

/** Kept for the page's dialogs and applets (config.ts): this build has no Wisp servers. */
export const DEFAULT_WISP_SERVERS: readonly string[] = Object.freeze([]);

/** Guest-visible host name to base URL; ignored by the bridge (fetch() reaches every host). */
type Routes = Record<string, string> | null;

/**
 * The page's network: a NetStack over the fetch bridge with host loopback
 * (10.0.2.2 -> 127.0.0.1), or none when `enabled` is false (config.ts:
 * `?net=0`). `servers` and `routes` are ignored.
 */
export function browserNet(opts: { enabled: boolean; servers: string[] | null; routes: Routes; log?: (m: string) => void }): NetStack | undefined {
	if (!opts.enabled) return undefined;
	return new NetStack({ backend: httpBridgeBackend({ log: opts.log }), hostLoopback: true, log: opts.log });
}

/**
 * The same network as a spec, for worker mode (?worker=1: the worker builds
 * the NetStack), and in both modes with `tailscale` (tailscale.ts). The
 * backend stays the upstream `wisp` kind so the SDK's type and device
 * registry need no changes; the Vite alias makes its factory the bridge.
 */
export function browserNetSpec(opts: { enabled: boolean; servers: string[] | null; routes: Routes; tailscale?: TailscaleSpec }): NetSpec | undefined {
	if (!opts.enabled) return undefined;
	return { kind: "net", backend: { kind: "wisp", servers: [] }, hostLoopback: true, ...(opts.tailscale ? { tailscale: opts.tailscale } : {}) };
}
