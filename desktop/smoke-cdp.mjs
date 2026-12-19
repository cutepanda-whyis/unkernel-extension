// SPDX-License-Identifier: MIT
// Headless CDP smoke test of the built extension page over plain HTTP.
// Starts a static server (optionally ignoring Range, to exercise the blob:
// fallback like chrome-extension://), launches headless Chrome with remote
// debugging, navigates to /desktop/index.html, watches console/errors and
// polls the page's KW state.
// Usage: node smoke-cdp.mjs [--ignore-range] [--seconds=40] [--keep] [extra chrome args...]
import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawn, execFileSync } from "node:child_process";

// Derived from this script's location (desktop/): the delivery dir is its
// sibling unkernel-extension/, and dev artifacts land next to the script.
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(path.dirname(HERE), "unkernel-extension");

// Headless Chrome/Chromium, found in PATH (override with CHROME_BIN).
function findChrome() {
	for (const name of ["google-chrome", "google-chrome-stable", "chromium", "chromium-browser", "chrome"]) {
		try {
			execFileSync(name, ["--version"], { stdio: "ignore" });
			return name;
		} catch {}
	}
	throw new Error("no Chrome/Chromium in PATH (tried google-chrome, google-chrome-stable, chromium, chromium-browser, chrome; set CHROME_BIN)");
}
const chromeBin = process.env.CHROME_BIN || findChrome();
const args = process.argv.slice(2);
const ignoreRange = args.includes("--ignore-range");
const keep = args.includes("--keep");
const secArg = args.find((a) => a.startsWith("--seconds="));
const seconds = secArg ? Number(secArg.split("=")[1]) : 40;
const extra = args.filter((a) => !["--ignore-range", "--keep"].includes(a) && !a.startsWith("--seconds="));
const MIME = {
	".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
	".css": "text/css; charset=utf-8", ".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png",
	".woff2": "font/woff2", ".wasm": "application/wasm", ".txt": "text/plain; charset=utf-8",
	".webmanifest": "application/manifest+json", ".erofs": "application/octet-stream",
};
const reqs = [];
const server = http.createServer((req, res) => {
	const u = new URL(req.url, "http://x");
	let rel = decodeURIComponent(u.pathname);
	if (rel === "/" || rel === "/desktop/" || rel === "/desktop") rel = "/desktop/index.html";
	const file = path.join(ROOT, rel);
	if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
		res.writeHead(404, { "content-type": "text/plain" });
		res.end("not found: " + rel);
		return;
	}
	const ext = path.extname(file);
	const type = MIME[ext] ?? "application/octet-stream";
	const buf = fs.readFileSync(file);
	const range = req.headers.range;
	let m = range && /^bytes=(\d+)-(\d*)$/.exec(range);
	if (ext === ".erofs") reqs.push(`${rel} range=${range ?? "-"} (${ignoreRange ? "200" : m ? "206" : "200"})`);
	else if (rel.endsWith(".wasm")) reqs.push(`${rel} range=${range ?? "-"}`);
	if (m && !ignoreRange) {
		const a = Number(m[1]), b = m[2] ? Number(m[2]) : buf.length - 1;
		const part = buf.subarray(a, Math.min(b + 1, buf.length));
		res.writeHead(206, { "content-type": type, "content-length": part.length, "content-range": `bytes ${a}-${a + part.length - 1}/${buf.length}`, "accept-ranges": "bytes" });
		res.end(part);
		return;
	}
	res.writeHead(200, { "content-type": type, "content-length": buf.length, "accept-ranges": ignoreRange ? "none" : "bytes", "cache-control": "no-store" });
	res.end(buf);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const port = server.address().port;
const url = `http://127.0.0.1:${port}/desktop/index.html`;

const ud = path.join(HERE, `chrome-cdp-${Date.now()}`);
const chrome = spawn(chromeBin, [
	"--headless=new", "--no-sandbox", "--disable-dev-shm-usage", `--user-data-dir=${ud}`,
	"--remote-debugging-port=0", "--enable-logging=stderr", "--v=0",
	...(extra.length ? extra : ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"]),
	"about:blank",
], { stdio: ["ignore", "ignore", "pipe"] });
let stderr = "";
const wsEndpoint = await new Promise((resolve, reject) => {
	let buf = "";
	chrome.stderr.on("data", (d) => {
		const s = d.toString();
		stderr += s; buf += s;
		const m = /DevTools listening on (ws:\/\/\S+)/.exec(buf);
		if (m) resolve(m[1]);
	});
	setTimeout(() => reject(new Error("no devtools endpoint\n" + stderr)), 15000);
});
const dport = new URL(wsEndpoint).port;
async function listTargets() {
	const r = await fetch(`http://127.0.0.1:${dport}/json/list`);
	return await r.json();
}
let targets = await listTargets();
let page = targets.find((t) => t.type === "page");
if (!page) { // open a new tab
	page = await (await fetch(`http://127.0.0.1:${dport}/json/new?about:blank`, { method: "PUT" })).json();
}
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let seq = 0;
const pending = new Map();
const logs = [];
ws.onmessage = (ev) => {
	const m = JSON.parse(ev.data);
	if (m.id && pending.has(m.id)) { const { r, j } = pending.get(m.id); pending.delete(m.id); m.error ? j(new Error(JSON.stringify(m.error))) : r(m.result); return; }
	if (m.method === "Runtime.consoleAPICalled") {
		const txt = (m.params.args ?? []).map((a) => a.value ?? a.description ?? a.unserializableValue ?? "").join(" ");
		logs.push(`[console.${m.params.type}] ${txt}`);
	} else if (m.method === "Runtime.exceptionThrown") {
		const d = m.params.exceptionDetails;
		logs.push(`[exception] ${d.text} ${d.exception?.description ?? ""}`);
	} else if (m.method === "Log.entryAdded") {
		const e = m.params.entry;
		if (e.level === "error") logs.push(`[log.${e.source}] ${e.text} ${e.url ?? ""}`);
	}
};
const send = (method, params = {}) => new Promise((r, j) => { const id = ++seq; pending.set(id, { r, j }); ws.send(JSON.stringify({ id, method, params })); });
await send("Runtime.enable");
await send("Page.enable");
await send("Log.enable");
await send("Page.navigate", { url });
console.log("[harness] navigating", url, "ignoreRange=" + ignoreRange);

const probe = `JSON.stringify((() => { const K = window.KW || {}; const app = document.getElementById("app"); const t = K.term; return {
	href: location.href, state: app?.getAttribute("data-state") ?? null, staticSplash: !!document.querySelector("#app[data-static]"),
	started: !!K.started, bootMs: K.t0 ? Date.now() - K.t0 : null, errors: (K.errors || []).map((e) => e.kind + ": " + e.message),
	stage: K.ui?.stage?.() ?? null, blank: app?.getAttribute("data-blank") ?? null,
	termText: (() => { try { return (t?.text?.() ?? K.screenText?.() ?? "").slice(-400); } catch { return "?"; } })(),
	bodyTail: (app?.innerText ?? document.body.innerText ?? "").slice(-500) }; })())`;
const t0 = Date.now();
let last;
for (;;) {
	await new Promise((r) => setTimeout(r, 1500));
	let val;
	try {
		const res = await send("Runtime.evaluate", { expression: probe, returnByValue: true });
		val = res.result?.value;
	} catch (e) { val = JSON.stringify({ evalErr: String(e) }); }
	if (val !== last) { console.log(`[t=${((Date.now() - t0) / 1000).toFixed(1)}s]`, val); last = val; }
	if (Date.now() - t0 > seconds * 1000) break;
}
console.log("---- server requests:"); console.log(reqs.slice(0, 30).join("\n"));
console.log("---- page logs (last 80):"); console.log(logs.slice(-80).join("\n"));
if (!keep) { try { ws.close(); } catch {} chrome.kill("SIGKILL"); server.close(); }
fs.writeFileSync(path.join(HERE, "smoke-cdp.log"), logs.join("\n") + "\n----stderr----\n" + stderr);
process.exit(0);
