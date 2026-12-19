// SPDX-License-Identifier: MIT
// A NetBackend for the Chrome extension: zero servers, zero host tools.
// Ported from unkernel-extension/app/net-bridge.mjs (MIT, adapted from
// the SDK's js/core/net-fetch.ts).
//
// Design (see js/core/net.ts NetBackend and js/core/net-fetch.ts):
//   - lookup(name): hands out placeholder addresses in 198.51.100.0/24
//     (TEST-NET-2, the range NetStack already treats as a backend name
//     range) and remembers the name, so connect() can map back.
//   - connect({host, port}): guest plain HTTP (port 80) is parsed as
//     HTTP/1.1 (GET/HEAD, keep-alive, Range forwarded) and answered with
//     the extension's privileged fetch(), upgraded to https:// first
//     (falling back to http://) so the browser does the TLS and the
//     request inherits the host network stack (system proxy, VPN, DoH).
//     Host loopback (NetStack hostLoopback: the guest's 10.0.2.2 arrives
//     here as 127.0.0.1) proxies any port to the host's own localhost.
//   - udp/ping: none (DNS is answered by lookup; ICMP echo answers true;
//     other UDP is port-unreachable, as with fetchRoutes()).
//
// The Chrome extension's host_permissions (http://*/*, https://*/*) let
// fetch() reach any host without CORS: this is the page's network bridge.

import type { NetBackend, NetConnection, NetConnectionEvents } from "../../js/core/net.ts";

const BASE = (198 << 24 | 51 << 16 | 100 << 8) >>> 0; // 198.51.100.0/24
const MAX_HOSTS = 254;
const MAX_HEAD = 16 * 1024;

const FORWARD_HEADERS = ["range", "if-range", "if-modified-since", "if-none-match"];
const COPY_HEADERS = ["Content-Range", "ETag", "Last-Modified", "Accept-Ranges", "Content-Type"];
const HOP_HEADERS = new Set(["host", "connection", "keep-alive", "transfer-encoding", "content-length", "upgrade", "proxy-connection", "te"]);

const REASONS: Record<number, string> = {
	200: "OK", 204: "No Content", 206: "Partial Content", 301: "Moved Permanently", 302: "Found", 304: "Not Modified",
	400: "Bad Request", 403: "Forbidden", 404: "Not Found", 405: "Method Not Allowed", 416: "Range Not Satisfiable",
	431: "Request Header Fields Too Large", 500: "Internal Server Error", 502: "Bad Gateway", 503: "Service Unavailable",
};

const enc = new TextEncoder();
const latin1 = new TextDecoder("latin1");
const ipStr = (ip: number) => `${ip >>> 24}.${(ip >>> 16) & 255}.${(ip >>> 8) & 255}.${ip & 255}`;
const normName = (s: string) => s.toLowerCase().replace(/\.$/, "");

// A dotted-quad IPv4 literal (never a DNS name: lookup refuses it, connect
// treats it as a raw-IP host, fetchFor must not treat it as a name).
const IPV4 = /^\d+\.\d+\.\d+\.\d+$/;
// A real DNS hostname (letters, digits, hyphen, dot): the only guest-supplied
// names that may become placeholders and reach the privileged fetch URL's
// authority. Everything else ('host:port', '/', '@', spaces, control chars)
// would rewrite the authority of the fetched URL and bypass the connect-path
// port-80-only control (audit: net-fetchbridge.dns-name-url-port-injection).
const HOSTNAME = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*\.?$/;

interface BridgeRequest {
	method: string;
	path: string;
	headers: [string, string][];
	close: boolean;
	status?: number;
	signal?: AbortSignal;
}

interface BridgeHooks {
	log?: (m: string) => void;
	credentials?: RequestCredentials;
}

function parseHead(head: string): BridgeRequest {
	const lines = head.split("\r\n");
	const [method = "", target = "", version = "", ...rest] = (lines[0] ?? "").split(" ");
	const bad = (status: number): BridgeRequest => ({ method, path: "/", headers: [], close: true, status });
	if (rest.length || !/^HTTP\/1\.[01]$/.test(version)) return bad(400);
	const headers: [string, string][] = [];
	for (const l of lines.slice(1)) {
		const i = l.indexOf(":");
		if (i <= 0) return bad(400);
		headers.push([l.slice(0, i).trim().toLowerCase(), l.slice(i + 1).trim()]);
	}
	const get = (n: string) => headers.find(([k]) => k === n)?.[1];
	const conn = get("connection") ?? "";
	const close = version === "HTTP/1.0" ? !/keep-alive/i.test(conn) : /\bclose\b/i.test(conn);
	if (method !== "GET" && method !== "HEAD") return bad(405);
	if (get("transfer-encoding") || Number(get("content-length") ?? 0) > 0) return bad(400);
	const path = /^https?:\/\//i.test(target) ? target.replace(/^https?:\/\/[^/]*/i, "") || "/" : target;
	if (!path.startsWith("/")) return bad(400);
	return { method, path, headers, close };
}

/** Proxy one plain-HTTP connection through privileged fetch(). */
function serve(hostName: string, port: number, ev: NetConnectionEvents, opts: BridgeHooks): NetConnection {
	const log = opts?.log;
	const creds: RequestCredentials = opts?.credentials ?? "include";
	let text = "";
	const queue: BridgeRequest[] = [];
	let guestEnded = false, closing = false, dead = false, running = false;
	let paused = false, wake: (() => void) | null = null;

	const emit = (b: string | Uint8Array) => { if (!dead) ev.onData(typeof b === "string" ? enc.encode(b) : b); };
	const finish = (err?: Error | null) => {
		if (dead) return;
		dead = true;
		if (!err) ev.onEnd();
		ev.onClose(err);
	};

	async function fetchFor(req: BridgeRequest): Promise<Response> {
		const headers = new Headers();
		for (const [k, v] of req.headers) {
			if (HOP_HEADERS.has(k)) continue;
			if (FORWARD_HEADERS.includes(k)) headers.append(k, v);
		}
		// Defense in depth (audit: net-fetchbridge.dns-name-url-port-injection):
		// the authority must be a validated hostname, a dotted-quad raw IP or a
		// documented loopback name -- refuse anything that could rewrite the URL
		// authority (e.g. a ':port' suffix) even if a caller ever bypasses lookup.
		if (hostName !== "127.0.0.1" && hostName !== "localhost" && !IPV4.test(hostName) && !HOSTNAME.test(hostName)) {
			throw new Error(`bridge: refusing non-hostname authority ${JSON.stringify(hostName)}`);
		}
		const portPart = port === 80 ? "" : `:${port}`;
		if (hostName === "127.0.0.1" || hostName === "localhost") {
			return fetch(`http://${hostName}${portPart}${req.path}`, { method: req.method, headers, signal: req.signal, credentials: "include", cache: "no-cache" });
		}
		try {
			return await fetch(`https://${hostName}${portPart}${req.path}`, { method: req.method, headers, signal: req.signal, credentials: creds });
		} catch (e) {
			if (req.signal?.aborted) throw e;
			return fetch(`http://${hostName}${portPart}${req.path}`, { method: req.method, headers, signal: req.signal, credentials: creds });
		}
	}

	function schedule() {
		if (running || dead) return;
		running = true;
		Promise.resolve().then(run).finally(() => { running = false; });
	}

	async function run() {
		while (!dead && queue.length) await answer(queue.shift()!);
		if (!dead && !queue.length && (closing || guestEnded)) finish(null);
	}

	function simple(req: BridgeRequest, status: number, body = `${status} ${REASONS[status] ?? ""}\n`) {
		const b = enc.encode(body);
		emit(`HTTP/1.1 ${status} ${REASONS[status] ?? ""}\r\nContent-Type: text/plain\r\nContent-Length: ${b.length}\r\n` +
			`Connection: ${req.close ? "close" : "keep-alive"}\r\n\r\n`);
		if (req.method !== "HEAD") emit(b);
	}

	async function answer(req: BridgeRequest) {
		if (req.status) return simple(req, req.status);
		const ctl = new AbortController();
		req.signal = ctl.signal;
		let res: Response;
		try {
			res = await fetchFor(req);
		} catch (e) {
			if (dead) return;
			log?.(`[bridge] fetch ${hostName}${req.path}: ${(e as Error)?.message ?? e}`);
			return simple(req, 503, `bridge fetch failed: ${(e as Error)?.message ?? e}\n`);
		}
		if (dead) { res.body?.cancel().catch(() => {}); return; }
		const status = res.status;
		const len = res.headers.get("content-length"), coding = res.headers.get("content-encoding");
		const noBody = req.method === "HEAD" || status === 204 || status === 304 || status < 200;
		const chunked = !noBody && (len === null || coding !== null);
		let head = `HTTP/1.1 ${status} ${res.statusText || REASONS[status] || ""}\r\n`;
		if (len !== null && coding === null && status !== 204 && status !== 304) head += `Content-Length: ${len}\r\n`;
		else if (chunked) head += "Transfer-Encoding: chunked\r\n";
		for (const h of COPY_HEADERS) {
			const v = res.headers.get(h);
			if (v !== null) head += `${h}: ${v}\r\n`;
		}
		head += `Connection: ${req.close ? "close" : "keep-alive"}\r\n\r\n`;
		emit(head);
		if (noBody || !res.body) {
			res.body?.cancel().catch(() => {});
			if (chunked) emit("0\r\n\r\n");
			return;
		}
		const reader = res.body.getReader();
		try {
			for (;;) {
				while (paused && !dead) await new Promise<void>((r) => { wake = r; });
				if (dead) break;
				const { done, value } = await reader.read();
				if (dead || done) break;
				if (!value.length) continue;
				if (!chunked) { emit(value); continue; }
				const pre = enc.encode(`${value.length.toString(16)}\r\n`);
				const b = new Uint8Array(pre.length + value.length + 2);
				b.set(pre); b.set(value, pre.length); b[b.length - 2] = 13; b[b.length - 1] = 10;
				emit(b);
			}
			if (!dead && chunked) emit("0\r\n\r\n");
		} catch (e) {
			if (dead) return;
			log?.(`[bridge] stream ${hostName}${req.path}: ${(e as Error)?.message ?? e}`);
			finish(e instanceof Error ? e : new Error(String(e)));
		} finally {
			if (dead) reader.cancel().catch(() => {});
		}
	}

	queueMicrotask(() => { if (!dead) ev.onConnect(); });
	return {
		write(u8: Uint8Array) {
			if (dead || closing) return;
			text += latin1.decode(u8);
			while (!closing) {
				text = text.replace(/^(\r\n)+/, "");
				const i = text.indexOf("\r\n\r\n");
				if (i < 0) {
					if (text.length > MAX_HEAD) { queue.push({ method: "GET", path: "/", headers: [], close: true, status: 431 }); closing = true; }
					break;
				}
				const req = parseHead(text.slice(0, i));
				text = text.slice(i + 4);
				queue.push(req);
				if (req.close) closing = true;
			}
			if (closing) text = "";
			schedule();
		},
		end() {
			if (dead) return;
			guestEnded = true;
			schedule();
		},
		destroy() { if (!dead) finish(new Error("aborted")); },
		pause() { paused = true; },
		resume() {
			paused = false;
			const w = wake;
			wake = null;
			w?.();
		},
		buffered: 0,
	} as unknown as NetConnection;
}

function refused(ev: NetConnectionEvents, why: string): NetConnection {
	let dead = false;
	queueMicrotask(() => { if (!dead) ev.onClose(new Error(why)); });
	return { write() {}, end() {}, destroy() { dead = true; }, pause() {}, resume() {}, buffered: 0 } as unknown as NetConnection;
}

/**
 * The extension's network backend.
 * opts.credentials: fetch credentials mode for internet hosts (default
 * "include": the guest's requests carry the host's cookies where the
 * host_permissions match; set "omit" to isolate).
 */
export function httpBridgeBackend(opts: { log?: (m: string) => void; credentials?: RequestCredentials } = {}): NetBackend {
	const log = opts?.log;
	const nameToIp = new Map<string, string>();
	const ipToName = new Map<string, string>();
	let next = 1;

	function allocIp(name: string): string {
		let ip = nameToIp.get(name);
		if (ip) return ip;
		if (nameToIp.size >= MAX_HOSTS) { // hard cap: reset the table (stale IPs only break unconnected lookups)
			nameToIp.clear();
			ipToName.clear();
			next = 1;
		}
		ip = ipStr(BASE + next);
		next++;
		nameToIp.set(name, ip);
		ipToName.set(ip, name);
		return ip;
	}

	return {
		lookup(name: string) {
			const n = normName(name);
			if (!n || IPV4.test(n)) return Promise.reject({ code: "ENOTFOUND" });
			// Only real hostnames may become placeholders (audit:
			// net-fetchbridge.dns-name-url-port-injection): 'host:port' and any
			// other authority-changing characters are refused as ENOTFOUND.
			if (!HOSTNAME.test(n)) return Promise.reject({ code: "ENOTFOUND" });
			return Promise.resolve([allocIp(n)]);
		},
		connect(addr: { host: string; port: number }, ev: NetConnectionEvents): NetConnection {
			const name = ipToName.get(addr.host);
			if (addr.host === "127.0.0.1" || addr.host === "localhost") {
				return serve(addr.host, addr.port, ev, opts); // host loopback (10.0.2.2 in the guest)
			}
			if (name) {
				if (addr.port !== 80) return refused(ev, `bridge: ${name}:${addr.port} is TCP, not served (http on port 80 only)`);
				return serve(name, addr.port, ev, opts);
			}
			if (addr.port === 80) return serve(addr.host, addr.port, ev, opts); // raw IP, plain http
			return refused(ev, "bridge: no route (placeholder DNS + plain HTTP only)");
		},
		ping() { return Promise.resolve(true); },
		close() { ipToName.clear(); nameToIp.clear(); },
	} as NetBackend;
}

/**
 * Drop-in for the SDK's js/core/net-wisp.ts: vite.config.ts resolves that
 * module to this file, so `wisp` network specs and the page's direct
 * `wispBackend(...)` calls (apk.ts, download.ts) get this fetch bridge
 * instead of a WebSocket Wisp server. The server list and headers are
 * ignored; there is no UDP (plain HTTP only).
 */
export interface WispBackendOptions {
	log?: (msg: string) => void;
	headers?: Record<string, string>;
	lookup?: (name: string) => Promise<string[]>;
}

export interface WispBackend extends NetBackend {
	udp: NonNullable<NetBackend["udp"]>;
	close(): void;
}

export function wispBackend(_url?: string | readonly string[] | null, opts: WispBackendOptions = {}): WispBackend {
	return httpBridgeBackend({ log: opts.log }) as unknown as WispBackend;
}
