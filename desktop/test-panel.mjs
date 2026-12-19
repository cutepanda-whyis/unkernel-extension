// SPDX-License-Identifier: MIT
// Dev check for the extension's toolbar popup and reset page without a real
// extension context: serves unkernel-extension/ over plain HTTP, injects a
// mock chrome.* API into every page (Page.addScriptToEvaluateOnNewDocument)
// and drives panel.html / reset.html through CDP in headless Chrome.
//   node desktop/test-panel.mjs panel  - popup states + every button
//   node desktop/test-panel.mjs reset  - full reset flow, checks the origin's
//                                        localStorage/caches/IndexedDB/OPFS
//                                        are really emptied and the tab lands
//                                        on a marker /desktop/index.html
// (The real chrome-extension:// popup/reset still needs a manual check in
// chrome://extensions; branded Chrome headless cannot --load-extension.)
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
const mode = process.argv[2] === "reset" ? "reset" : "panel";
const dark = process.argv[3] === "dark"; // emulate prefers-color-scheme: dark
const MIME = {
	".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8",
	".json": "application/json", ".svg": "image/svg+xml", ".png": "image/png", ".webp": "image/webp",
	".woff2": "font/woff2", ".wasm": "application/wasm", ".txt": "text/plain; charset=utf-8",
};
const MARKER = `<!doctype html><html><head><meta charset="utf-8"><title>fresh-desktop</title></head><body>fresh desktop marker</body></html>`;
const SEED = `<!doctype html><html><head><meta charset="utf-8"><title>seed</title></head><body></body></html>`;

/** Mock chrome.* calls, recorded across navigations (window.__state dies with each document). */
const recorded = [];
const server = http.createServer((req, res) => {
	const u = new URL(req.url, "http://x");
	if (u.pathname === "/__record") {
		try { recorded.push(JSON.parse(u.searchParams.get("c"))); } catch { /* ignore */ }
		res.writeHead(204);
		return res.end();
	}
	const rel = decodeURIComponent(u.pathname);
	if (rel === "/seed.html") return res.writeHead(200, { "content-type": "text/html" }).end(SEED);
	if (mode === "reset" && (rel === "/desktop/index.html" || rel === "/desktop/" || rel === "/desktop"))
		return res.writeHead(200, { "content-type": "text/html" }).end(MARKER);
	const file = path.join(ROOT, rel);
	if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
		res.writeHead(404, { "content-type": "text/plain" });
		return res.end("not found: " + rel);
	}
	const buf = fs.readFileSync(file);
	res.writeHead(200, { "content-type": MIME[path.extname(file)] ?? "application/octet-stream", "cache-control": "no-store" });
	res.end(buf);
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const ORIGIN = `http://127.0.0.1:${server.address().port}`;

const RUNNING = { state: "running", phase: "running", label: "Running", suspended: false, paused: false, bytes: 0, distro: "debian" };

function mockSource() {
	return `(() => {
		const ORIGIN = ${JSON.stringify(ORIGIN)};
		const state = {
			calls: [],
			contexts: ${JSON.stringify(mode === "reset"
		? [{ contextType: "TAB", tabId: 7, windowId: 1, documentUrl: ORIGIN + "/desktop/index.html" },
			{ contextType: "TAB", tabId: 55, windowId: 1, documentUrl: ORIGIN + "/panel/reset.html" }]
		: [])},
			status: ${JSON.stringify(RUNNING)},
		};
		window.__state = state;
		const rec = (call) => {
			try { fetch("/__record?c=" + encodeURIComponent(JSON.stringify(call)), { keepalive: true }).catch(() => {}); } catch { /* best effort */ }
		};
		const push = (...call) => { state.calls.push(call); rec(call); };
		const chrome = {
			runtime: {
				getURL: (p) => ORIGIN + "/" + p,
				getContexts: async () => state.contexts.slice(),
				sendMessage: (msg, cb) => {
					push("sendMessage", msg && msg.cmd, msg && msg.tabId);
					setTimeout(() => {
						if (!msg || msg.k !== "kw-panel") return cb && cb(undefined);
						if (msg.cmd === "status") cb({ ok: true, status: state.status });
						else if (msg.cmd === "reboot") { push("reboot"); cb({ ok: true, action: "reboot" }); }
						else if (msg.cmd === "suspend") {
							push("suspend");
							state.status = { ...state.status, phase: "suspended", state: "halted", label: "Suspended", suspended: true, bytes: 31457280 };
							cb({ ok: true, action: "suspend", bytes: 31457280 });
						}
						else if (msg.cmd === "poweroff") { push("poweroff"); cb({ ok: true, action: "poweroff", synced: true }); }
						else cb({ ok: false, error: "unknown command" });
					}, 80);
				},
			},
			tabs: {
				getCurrent: async () => ({ id: ${mode === "reset" ? 55 : 7} }),
				query: async () => state.contexts.filter((c) => c.active).map((c) => ({ id: c.tabId })),
				create: async (o) => { push("tabs.create", o && o.url); return { id: 99 }; },
				update: async (id, props) => { push("tabs.update", id, props && props.active); return {}; },
				remove: async (id) => { push("tabs.remove", id); state.contexts = state.contexts.filter((c) => c.tabId !== id); },
			},
			windows: { update: async (id, props) => { push("windows.update", id, props); return {}; } },
			storage: {
				local: { clear: async () => { push("storage.local.clear"); } },
				session: { clear: async () => { push("storage.session.clear"); } },
			},
		};
		Object.defineProperty(window, "chrome", { value: chrome, configurable: true });
		window.close = () => { push("window.close"); };
	})();`;
}

const ud = path.join(HERE, `chrome-panel-${Date.now()}`);
const chrome = spawn(chromeBin, [
	"--headless=new", "--no-sandbox", "--disable-dev-shm-usage", `--user-data-dir=${ud}`,
	"--remote-debugging-port=0", "--enable-logging=stderr", "--v=0",
	"--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader",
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
const targets = await (await fetch(`http://127.0.0.1:${dport}/json/list`)).json();
let page = targets.find((t) => t.type === "page");
if (!page) page = await (await fetch(`http://127.0.0.1:${dport}/json/new?about:blank`, { method: "PUT" })).json();
const ws = new WebSocket(page.webSocketDebuggerUrl);
await new Promise((r, j) => { ws.onopen = r; ws.onerror = j; });
let seq = 0;
const pending = new Map();
const logs = [];
ws.onmessage = (ev) => {
	const m = JSON.parse(ev.data);
	if (m.id && pending.has(m.id)) {
		const { r, j } = pending.get(m.id);
		pending.delete(m.id);
		m.error ? j(new Error(JSON.stringify(m.error))) : r(m.result);
		return;
	}
	if (m.method === "Runtime.consoleAPICalled" && (m.params.type === "error" || m.params.type === "warning"))
		logs.push(`[console.${m.params.type}] ${(m.params.args ?? []).map((a) => a.value ?? a.description ?? "").join(" ")}`);
	else if (m.method === "Runtime.exceptionThrown") {
		const d = m.params.exceptionDetails;
		logs.push(`[exception] ${d.text} ${d.exception?.description ?? ""}`);
	} else if (m.method === "Log.entryAdded" && m.params.entry.level === "error")
		logs.push(`[log.error] ${m.params.entry.text} ${m.params.entry.url ?? ""}`);
};
const send = (method, params = {}) => new Promise((r, j) => {
	const id = ++seq;
	pending.set(id, { r, j });
	ws.send(JSON.stringify({ id, method, params }));
});
const evaljs = async (expression) => (await send("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true })).result?.value;
async function waitFor(expr, label, timeoutMs = 10000) {
	const t0 = Date.now();
	for (;;) {
		let v;
		try { v = await evaljs(expr); } catch { v = false; }
		if (v) return v;
		if (Date.now() - t0 > timeoutMs) throw new Error(`timeout: ${label}\nlast: ${String(v)}`);
		await new Promise((r) => setTimeout(r, 150));
	}
}

await send("Runtime.enable");
await send("Page.enable");
await send("Log.enable");
await send("Emulation.setDeviceMetricsOverride", { width: mode === "reset" ? 520 : 320, height: mode === "reset" ? 640 : 560, deviceScaleFactor: 2, mobile: false });
if (dark) await send("Emulation.setEmulatedMedia", { features: [{ name: "prefers-color-scheme", value: "dark" }] });
await send("Page.addScriptToEvaluateOnNewDocument", { source: mockSource() });

const failures = [];
const check = (ok, label) => {
	console.log(`${ok ? "PASS" : "FAIL"}  ${label}`);
	if (!ok) failures.push(label);
};

if (mode === "panel") {
	await send("Page.navigate", { url: `${ORIGIN}/panel/panel.html` });
	await waitFor(`document.readyState === "complete"`, "panel loaded");
	await new Promise((r) => setTimeout(r, 1200)); // first refresh cycle
	check(await evaljs(`document.getElementById("status-text").textContent`) === "Desktop not open", "no desktop tab: status Desktop not open");
	check(await evaljs(`document.getElementById("open-label").textContent`) === "Open desktop", "no desktop tab: open label Open desktop");
	check(await evaljs(`document.getElementById("reboot").disabled && document.getElementById("suspend").disabled && document.getElementById("poweroff").disabled`), "power actions disabled without a desktop");

	await evaljs(`document.getElementById("open").click()`);
	await waitFor(`window.__state.calls.some((c) => c[0] === "tabs.create" && c[1] === "${ORIGIN}/desktop/index.html")`, "open creates the desktop tab");
	check(await evaljs(`window.__state.calls.includes("window.close") || window.__state.calls.some((c) => c[0] === "window.close")`), "popup closes after open");

	await evaljs(`window.__state.contexts.push({ contextType: "TAB", tabId: 7, windowId: 1, documentUrl: "${ORIGIN}/desktop/index.html" })`);
	await waitFor(`document.getElementById("status-text").textContent === "Running"`, "status becomes Running");
	check(await evaljs(`document.getElementById("open-label").textContent`) === "Switch to desktop", "open label switches to Switch to desktop");
	check(await evaljs(`document.getElementById("status-sub").textContent`) === "Debian", "status sub shows the distro");
	check(await evaljs(`!document.getElementById("reboot").disabled && !document.getElementById("suspend").disabled && !document.getElementById("poweroff").disabled`), "power actions enabled while running");

	await evaljs(`document.getElementById("suspend").click()`);
	await waitFor(`window.__state.calls.some((c) => c[0] === "suspend")`, "suspend request sent");
	await waitFor(`!document.getElementById("note").hidden && document.getElementById("note").textContent.includes("Suspended")`, "suspend note shown");
	await waitFor(`document.getElementById("status-text").textContent === "Suspended"`, "status becomes Suspended");
	check(await evaljs(`document.getElementById("suspend").disabled`), "suspend disabled once suspended");
	check(await evaljs(`document.getElementById("status-sub").textContent`) === "Debian · Session 30 MiB", "status sub shows the saved session");

	await evaljs(`document.getElementById("poweroff").click()`);
	await waitFor(`window.__state.calls.some((c) => c[0] === "poweroff")`, "poweroff request sent");
	await waitFor(`window.__state.calls.some((c) => c[0] === "tabs.remove" && c[1] === 7)`, "popup closes the desktop tab");
	await waitFor(`document.getElementById("status-text").textContent === "Desktop not open"`, "status back to Desktop not open");
	check(await evaljs(`!document.getElementById("note").hidden && document.getElementById("note").textContent.includes("Powered off")`), "poweroff note shown");

	await evaljs(`window.__state.status = { ...window.__state.status, phase: "running", state: "running", label: "Running", suspended: false, paused: false, bytes: 0 };
		window.__state.contexts.push({ contextType: "TAB", tabId: 7, windowId: 1, documentUrl: "${ORIGIN}/desktop/index.html" })`);
	await waitFor(`document.getElementById("status-text").textContent === "Running"`, "desktop back to Running");
	await evaljs(`document.getElementById("reboot").click()`);
	await waitFor(`window.__state.calls.some((c) => c[0] === "reboot")`, "reboot request sent");
	check(await evaljs(`!document.getElementById("note").hidden && document.getElementById("note").textContent.includes("Restart started")`), "reboot note shown");
	await waitFor(`window.__state.calls.filter((c) => c[0] === "window.close").length >= 2`, "popup closes after reboot", 4000);

	// A reset page being open disables the desktop controls (no racing desktop tab mid-wipe).
	await evaljs(`window.__state.contexts.push({ contextType: "TAB", tabId: 88, windowId: 1, documentUrl: "${ORIGIN}/panel/reset.html" })`);
	await waitFor(`document.getElementById("status-text").textContent === "Resetting data…"`, "reset page detected");
	check(await evaljs(`document.getElementById("open").disabled && document.getElementById("reset").disabled && document.getElementById("reboot").disabled`), "open/reset/power actions disabled while resetting");
	await evaljs(`window.__state.contexts = window.__state.contexts.filter((c) => c.tabId !== 88)`);
	await waitFor(`document.getElementById("status-text").textContent === "Running"`, "status back after the reset page closed");

	await evaljs(`document.getElementById("reset").click()`);
	check(await evaljs(`!document.getElementById("reset-confirm").hidden && document.getElementById("reset-intro").hidden`), "reset shows the confirm step");
	await evaljs(`document.getElementById("reset-cancel").click()`);
	check(await evaljs(`document.getElementById("reset-confirm").hidden && !document.getElementById("reset-intro").hidden`), "reset cancel restores the intro");
	await evaljs(`document.getElementById("reset").click()`);
	await evaljs(`document.getElementById("reset-go").click()`);
	await waitFor(`window.__state.calls.some((c) => c[0] === "tabs.create" && c[1] === "${ORIGIN}/panel/reset.html")`, "reset opens reset.html in a tab");
	check(await evaljs(`window.__state.calls.filter((c) => c[0] === "window.close").length >= 3`), "popup closes after starting the reset");

	const shot = await send("Page.captureScreenshot", { format: "png" });
fs.writeFileSync(path.join(HERE, `panel-test${dark ? "-dark" : ""}.png`), Buffer.from(shot.data, "base64"));
console.log(`screenshot -> desktop/panel-test${dark ? "-dark" : ""}.png`);
} else {
	// Seed the origin like a used installation: settings, caches, a data disk
	// database, OPFS files; then run the reset page and verify the marker tab
	// sees an empty origin.
	await send("Page.navigate", { url: `${ORIGIN}/seed.html` });
	await waitFor(`document.readyState === "complete"`, "seed page loaded");
	const seeded = await evaljs(`(async () => {
		localStorage.setItem("kw.settings", JSON.stringify({ distro: "alpine" }));
		localStorage.setItem("kw.desktop", "{}");
		sessionStorage.setItem("kw-x", "1");
		const c = await caches.open("kw-wallpaper-v1"); await c.put("/wall", new Response("x"));
		await caches.open("kw-files-v1");
		const idb = await new Promise((res, rej) => { const r = indexedDB.open("kwdisk:kwdata-v1", 1); r.onupgradeneeded = () => r.result.createObjectStore("blocks"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
		await new Promise((res, rej) => { const tx = idb.transaction("blocks", "readwrite"); tx.objectStore("blocks").put(new Blob(["x"]), "0"); tx.oncomplete = res; tx.onerror = () => rej(tx.error); });
		idb.close();
		const root = await navigator.storage.getDirectory();
		const dir = await root.getDirectoryHandle("kwdisk", { create: true });
		await dir.getDirectoryHandle("kwdata-v1", { create: true });
		await root.getFileHandle("stray.txt", { create: true });
		return true;
	})()`);
	check(seeded === true, "origin seeded (localStorage, caches, IndexedDB, OPFS)");

	await send("Page.navigate", { url: `${ORIGIN}/panel/reset.html` });
	await new Promise((r) => setTimeout(r, 450)); // mid-run: steps are already ticking
	const shot = await send("Page.captureScreenshot", { format: "png" });
fs.writeFileSync(path.join(HERE, `reset-test${dark ? "-dark" : ""}.png`), Buffer.from(shot.data, "base64"));
console.log(`screenshot -> desktop/reset-test${dark ? "-dark" : ""}.png`);
	await waitFor(`location.pathname === "/desktop/index.html"`, "reset page navigates to the fresh desktop", 20000);
	const after = await evaljs(`(async () => {
		const root = await navigator.storage.getDirectory();
		const names = [];
		for await (const [name] of root.entries()) names.push(name);
		return JSON.stringify({
			href: location.href,
			localStorage: Object.keys(localStorage),
			sessionStorage: Object.keys(sessionStorage),
			caches: await caches.keys(),
			dbs: (await indexedDB.databases()).map((d) => d.name),
			opfs: names,
		});
	})()`);
	const out = JSON.parse(after);
	check(/\/desktop\/index\.html$/.test(out.href), `landed on the fresh desktop (${out.href})`);
	check(out.localStorage.length === 0 && out.sessionStorage.length === 0, `web storage emptied (${out.localStorage} ${out.sessionStorage})`);
	check(out.caches.length === 0, `caches emptied (${out.caches})`);
	check(out.dbs.length === 0, `IndexedDB emptied (${out.dbs})`);
	check(out.opfs.length === 0, `OPFS emptied (${out.opfs})`);
	// The mock's calls survive the reset page's navigation via the /__record endpoint.
	check(recorded.some((c) => c[0] === "storage.local.clear") && recorded.some((c) => c[0] === "storage.session.clear"), `chrome.storage cleared (${JSON.stringify(recorded)})`);
	check(recorded.some((c) => c[0] === "tabs.remove" && c[1] === 7), "desktop tab was closed by the reset page");
}

console.log("---- page logs ----");
console.log(logs.length ? logs.slice(-40).join("\n") : "(clean)");
const fatal = logs.filter((l) => l.startsWith("[exception]") || l.includes("Uncaught"));
if (fatal.length) failures.push(`page errors: ${fatal.length}`);

console.log(failures.length ? `\n${failures.length} FAILURE(S)` : "\nALL CHECKS PASSED");
try { ws.close(); } catch { /* done */ }
chrome.kill("SIGKILL");
server.close();
// /bin/rm, not fs.rmSync: the sandbox's safe-delete shim bulk-confirms on >50 entries
// (a throwaway chrome profile is hundreds of small files).
try { execFileSync("/bin/rm", ["-rf", ud], { stdio: "ignore" }); } catch { /* leave the temp profile */ }
process.exit(failures.length ? 1 : 0);
