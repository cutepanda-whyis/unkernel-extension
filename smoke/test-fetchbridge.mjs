// SPDX-License-Identifier: MIT
// Regression tests for the net-fetchbridge DNS-name/URL-authority injection fix
// (audit finding net-fetchbridge.dns-name-url-port-injection, run 1, medium).
//
// Runs the TypeScript source directly under the vendored Node 24 (type
// stripping; the bridge's only runtime dependencies are fetch/Headers/Response,
// which Node provides). globalThis.fetch is stubbed, so no network is touched:
// the bridge's outgoing URLs are recorded and asserted instead.
//
// The invariant under test: a guest-supplied DNS name can only ever become the
// URL authority if it is a real hostname (letters, digits, hyphen, dot), so the
// connect-path "port 80 only" control cannot be bypassed with 'host:port'.

import assert from "node:assert/strict";
import { httpBridgeBackend } from "../desktop/overlay/web/src/net-fetchbridge.ts";

// --- fetch stub: record every outgoing URL, answer a canned 200 ---

const calls = [];
globalThis.fetch = (url, _opts) => {
	calls.push(String(url));
	return Promise.resolve(new Response("ok", { status: 200, headers: { "content-length": 2 } }));
};

const enc = new TextEncoder();
const until = async (fn, ms = 2000) => {
	const t0 = Date.now();
	for (;;) {
		if (fn()) return;
		if (Date.now() - t0 > ms) throw new Error("test timeout");
		await new Promise((r) => setTimeout(r, 5));
	}
};

// NetConnectionEvents collector (this-bound methods, as serve() calls them).
const ev = () => {
	const e = {
		chunks: [], ended: false, closed: null, connected: false,
		onData(u8) { e.chunks.push(new TextDecoder().decode(u8)); },
		onEnd() { e.ended = true; },
		onClose(err) { e.closed = err; },
		onConnect() { e.connected = true; },
	};
	return e;
};

// --- 1. lookup(): only real hostnames get placeholders ---

const backend = httpBridgeBackend({});

for (const bad of [
	"example.com:8443", // the audit's bypass name
	"192.168.1.1:8080", // dotted-quad with an injected port
	"intranet-host:9200",
	"evil:8080",
	"a/b",
	"//example.com",
	"a@b",
	"bad name",
	"a b c",
	"exa\tple.com",
	"",
	"1.2.3.4", // dotted-quads are raw IPs, never DNS names
]) {
	await assert.rejects(backend.lookup(bad), (e) => e?.code === "ENOTFOUND", `lookup(${JSON.stringify(bad)}) must be refused`);
}

for (const good of ["example.com", "EXAMPLE.com", "example.com.", "localhost", "a", "my-host.example.com", "xn--e1afmkfd.xn--p1ai"]) {
	const [ip] = await backend.lookup(good);
	assert.match(ip, /^198\.51\.100\./, `lookup(${JSON.stringify(good)}) must yield a placeholder`);
}

// --- 2. end-to-end: the fetched URL authority equals the looked-up name ---

{
	const [ip] = await backend.lookup("example.com");
	const e = ev();
	const conn = backend.connect({ host: ip, port: 80 }, e);
	await until(() => e.connected);
	conn.write(enc.encode("GET /admin HTTP/1.1\r\n\r\n"));
	await until(() => calls.some((u) => u.startsWith("https://example.com/")));
	assert(calls.includes("https://example.com/admin"), `expected fetch https://example.com/admin, got ${calls}`);
}

// --- 3. defense in depth: a non-hostname authority is refused before fetch ---

{
	const before = calls.length;
	const e = ev();
	const conn = backend.connect({ host: "evil:8080", port: 80 }, e); // bypasses lookup on purpose
	await until(() => e.connected);
	conn.write(enc.encode("GET / HTTP/1.1\r\n\r\n"));
	await until(() => e.chunks.join("").startsWith("HTTP/1.1 503"));
	assert(!calls.slice(before).some((u) => u.includes("evil")), "the bridge must not fetch a non-hostname authority");
	assert(calls.slice(before).length === 0, "the 503 must be produced without a privileged fetch");
}

// --- 4. the fix did not break the documented capabilities ---

// host loopback (the guest's 10.0.2.2): any port, plain http, credentials include
{
	const e = ev();
	const conn = backend.connect({ host: "127.0.0.1", port: 8080 }, e);
	await until(() => e.connected);
	conn.write(enc.encode("GET /x HTTP/1.1\r\n\r\n"));
	await until(() => calls.some((u) => u.startsWith("http://127.0.0.1:8080/x")));
}

// raw-IP connect on port 80 still reaches the internet branch (https first)
{
	const e = ev();
	const conn = backend.connect({ host: "192.168.1.1", port: 80 }, e);
	await until(() => e.connected);
	conn.write(enc.encode("GET / HTTP/1.1\r\n\r\n"));
	await until(() => calls.some((u) => u === "https://192.168.1.1/"));
}

// a placeholder on a non-80 port is still refused on the connect path
{
	const [ip] = await backend.lookup("example.com");
	const e = ev();
	const conn = backend.connect({ host: ip, port: 8443 }, e);
	await until(() => e.closed instanceof Error);
	assert.match(e.closed.message, /is TCP, not served/);
}

// Range forwarding (the original extension use case) still works end to end
{
	const before = calls.length;
	const [ip] = await backend.lookup("example.com");
	const e = ev();
	const conn = backend.connect({ host: ip, port: 80 }, e);
	await until(() => e.connected);
	conn.write(enc.encode("GET /disk.erofs HTTP/1.1\r\nRange: bytes=0-1023\r\n\r\n"));
	await until(() => calls.length > before);
	assert(calls[before].startsWith("https://example.com/disk.erofs"), `expected Range fetch, got ${calls[before]}`);
}

console.log("PASS: net-fetchbridge regression (name validation, authority defense, loopback, raw IP, port refusal, Range)");
