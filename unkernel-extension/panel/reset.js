// SPDX-License-Identifier: MIT
// Full reset for unkernel for Chromium (panel/reset.html), opened by the
// toolbar popup's Reset button in its own tab (closing the popup after
// opening it, so closing the desktop tabs cannot destroy the reset).
//
// Order matters: close every other extension page (desktop tabs hold the
// data disks in IndexedDB/OPFS and the single-tab disk lock) and wait until
// their contexts are gone, then clear everything this extension's origin
// stores: chrome.storage, localStorage/sessionStorage, Cache Storage,
// IndexedDB (kwdisk:kwdata-v1, kwsnap:session-v2, any other database), OPFS
// (kwdisk/kwdata-v1), service worker registrations. Finally this tab
// navigates to desktop/index.html, which boots a fresh-install machine:
// default distro/settings, a newly seeded data disk, no saved session.
"use strict";

const $ = (id) => document.getElementById(id);
const DESKTOP_URL = chrome.runtime.getURL("desktop/index.html");
const ROOT_URL = chrome.runtime.getURL("");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const errMsg = (e) => (e && e.message) || String(e);

/** This reset tab's id: excluded when closing the other extension tabs. */
let selfTabId;

function isOtherExtensionTab(ctx) {
	if (!ctx || ctx.contextType !== "TAB" || typeof ctx.tabId !== "number" || ctx.tabId < 0) return false;
	if (selfTabId !== undefined && ctx.tabId === selfTabId) return false;
	if (typeof ctx.documentUrl !== "string") return false;
	return selfTabId !== undefined ? ctx.documentUrl.startsWith(ROOT_URL) : ctx.documentUrl.startsWith(DESKTOP_URL);
}

/** Close the desktop tabs (and any other extension page of ours); wait until getContexts no longer lists them. */
async function closeOtherTabs() {
	let closed = 0;
	for (let i = 0; i < 50; i++) {
		let ctxs = [];
		try {
			ctxs = await chrome.runtime.getContexts({ contextTypes: ["TAB"] });
		} catch (e) {
			throw new Error(`Could not list extension tabs: ${errMsg(e)}`);
		}
		const others = ctxs.filter(isOtherExtensionTab);
		if (!others.length) {
			// Let the closed pages finish tearing down (IndexedDB connections, Web Locks).
			if (closed) await sleep(200);
			return closed ? `Closed ${closed}` : "no other extension tabs";
		}
		const res = await Promise.all(others.map((c) => chrome.tabs.remove(c.tabId).then(() => true, () => false)));
		closed += res.filter(Boolean).length;
		await sleep(150);
	}
	throw new Error("desktop tabs could not be closed (the browser may have blocked it)");
}

async function clearChromeStorage() {
	const done = [];
	for (const name of ["local", "session"]) {
		const area = chrome.storage && chrome.storage[name];
		if (!area || typeof area.clear !== "function") continue;
		try {
			await area.clear();
			done.push(name);
		} catch (e) {
			throw new Error(`chrome.storage.${name}: ${errMsg(e)}`);
		}
	}
	return done.length ? `Cleared ${done.join(" / ")}` : "n/a";
}

function clearWebStorage() {
	let n = 0;
	try {
		n = localStorage.length;
		localStorage.clear();
	} catch (e) {
		throw new Error(`localStorage: ${errMsg(e)}`);
	}
	try {
		sessionStorage.clear();
	} catch { /* per-tab, and this is the only remaining extension tab */ }
	return n ? `Cleared ${n}` : "no data";
}

async function clearCaches() {
	if (typeof caches === "undefined") return "n/a";
	const keys = await caches.keys();
	for (const key of keys) {
		if (!await caches.delete(key)) throw new Error(`cache ${key} could not be deleted`);
	}
	return keys.length ? `Deleted ${keys.length}` : "no caches";
}

function deleteDb(name) {
	return new Promise((resolve, reject) => {
		let req;
		try {
			req = indexedDB.deleteDatabase(name);
		} catch (e) {
			reject(e);
			return;
		}
		let blocked = false;
		const timer = setTimeout(() => reject(new Error(blocked ? "held by another page" : "timed out")), 8000);
		req.onsuccess = () => { clearTimeout(timer); resolve(); };
		req.onerror = () => { clearTimeout(timer); reject(req.error || new Error("delete failed")); };
		req.onblocked = () => { blocked = true; };
	});
}

async function clearIdb() {
	if (typeof indexedDB === "undefined") return "n/a";
	let names = null;
	if (typeof indexedDB.databases === "function") {
		try {
			names = (await indexedDB.databases()).map((d) => d.name).filter(Boolean);
		} catch { /* fall back to the databases the page is known to open */ }
	}
	if (!names) names = ["kwdisk:kwdata-v1", "kwsnap:session-v2", "kwsnap:session-v1"];
	for (const name of names) await deleteDb(name);
	return names.length ? `Deleted ${names.length}` : "no databases";
}

async function clearOpfs() {
	if (!navigator.storage || typeof navigator.storage.getDirectory !== "function") return "n/a";
	const root = await navigator.storage.getDirectory();
	let n = 0;
	for await (const name of root.keys()) {
		await root.removeEntry(name, { recursive: true });
		n++;
	}
	return n ? `Deleted ${n}` : "no files";
}

async function clearServiceWorkers() {
	if (!("serviceWorker" in navigator)) return "n/a";
	const regs = await navigator.serviceWorker.getRegistrations();
	for (const reg of regs) await reg.unregister();
	return regs.length ? `Unregistered ${regs.length}` : "none registered";
}

const STEPS = [
	["close", "Close the desktop and other extension tabs", closeOtherTabs],
	["storage", "Clear extension storage (chrome.storage)", clearChromeStorage],
	["web", "Clear web storage (localStorage / sessionStorage)", clearWebStorage],
	["cache", "Clear Cache Storage", clearCaches],
	["idb", "Delete IndexedDB databases (data disks, sessions)", clearIdb],
	["opfs", "Delete OPFS files (data disks)", clearOpfs],
	["sw", "Unregister service workers", clearServiceWorkers],
];
const TOTAL = STEPS.length + 1; // plus "open the fresh desktop"

// ---- UI --------------------------------------------------------------------

const stepsEl = $("steps");
const items = new Map();
function addItem(id, label) {
	const li = document.createElement("li");
	li.dataset.step = id;
	const ico = document.createElement("span");
	ico.className = "ico";
	ico.setAttribute("aria-hidden", "true");
	const text = document.createElement("span");
	text.className = "label";
	text.textContent = label;
	const detail = document.createElement("span");
	detail.className = "detail";
	li.append(ico, text, detail);
	stepsEl.append(li);
	items.set(id, { li, detail });
}
for (const [id, label] of STEPS) addItem(id, label);
addItem("open", "Open the fresh desktop");

function setStep(id, state, detail) {
	const it = items.get(id);
	if (!it) return;
	it.li.dataset.state = state;
	if (detail !== undefined) {
		it.detail.textContent = detail;
		it.detail.title = detail; // hover shows the full text when it ellipsizes
	}
}

function setProgress(done) {
	const pct = Math.round((done / TOTAL) * 100);
	$("bar").style.width = `${pct}%`;
	$("progress").setAttribute("aria-valuenow", String(pct));
}

function showError(failures) {
	$("lead").textContent = "Some data could not be erased; the reset has stopped.";
	$("error-detail").textContent = failures.join("\n");
	$("error").hidden = false;
	$("retry").focus();
}

$("retry").addEventListener("click", () => location.reload());

// ---- run -------------------------------------------------------------------

async function run() {
	const failures = [];
	let done = 0;
	for (const [id, label, fn] of STEPS) {
		setStep(id, "active", "…");
		try {
			const detail = await fn();
			setStep(id, "done", detail || "");
		} catch (e) {
			const why = errMsg(e);
			setStep(id, "fail", why);
			failures.push(`${label}: ${why}`);
		}
		done++;
		setProgress(done);
	}
	if (failures.length) {
		showError(failures);
		return;
	}
	setStep("open", "active", "…");
	$("lead").textContent = "All data erased; opening the fresh, just-installed desktop…";
	await sleep(450);
	setStep("open", "done", "done");
	setProgress(TOTAL);
	location.replace(DESKTOP_URL);
}

async function init() {
	try {
		selfTabId = (await chrome.tabs.getCurrent())?.id;
	} catch { /* chrome.tabs.getCurrent failed: isOtherExtensionTab falls back to the desktop URL */ }
	await run();
}

void init();
