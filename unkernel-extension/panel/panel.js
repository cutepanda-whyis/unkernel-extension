// SPDX-License-Identifier: MIT
// Toolbar popup for unkernel for Chromium (panel/panel.html). MV3's CSP
// forbids inline scripts, so everything is bound here.
//
// It finds the extension's desktop tab with chrome.runtime.getContexts
// (no "tabs" permission needed: contexts carry documentUrl and tabId) and
// talks to it through chrome.runtime.sendMessage: desktop/overlay/web/src/
// extension-panel.ts answers status / reboot / suspend / poweroff for the
// tab whose chrome.tabs.getCurrent() id matches the message's tabId.
// Reset opens panel/reset.html in a new tab (closing a desktop tab here would
// destroy this popup); that page wipes the data and starts a fresh desktop.
"use strict";

const $ = (id) => document.getElementById(id);
const DESKTOP_URL = chrome.runtime.getURL("desktop/index.html");
const RESET_URL = chrome.runtime.getURL("panel/reset.html");
const PANEL_KEY = "kw-panel";

/** The desktop tab this popup drives: { tabId, windowId } or null. */
let tab = null;
/** A reset page (panel/reset.html) is open: the desktop controls stay off until it is done. */
let resetting = false;
/** Its last status reply (extension-panel.ts), or null while connecting. */
let status = null;
/** An action is under way: buttons stay disabled, polling pauses. */
let busy = false;
let refreshing = false;

const PHASES = {
	starting: { text: "Starting…", tone: "starting" },
	running: { text: "Running", tone: "ok" },
	suspending: { text: "Suspending…", tone: "starting" },
	held: { text: "Paused", tone: "warn" },
	suspended: { text: "Suspended", tone: "warn" },
	halted: { text: "Halted", tone: "idle" },
	error: { text: "Boot failed", tone: "err" },
};

function fmtMiB(bytes) {
	if (!bytes) return "";
	const mb = bytes / 1048576;
	return mb >= 10 ? `${Math.round(mb)} MiB` : `${mb.toFixed(1)} MiB`;
}

function capitalize(s) {
	return s ? s[0].toUpperCase() + s.slice(1) : s;
}

function isDesktop(ctx) {
	return ctx && ctx.contextType === "TAB" && typeof ctx.tabId === "number" && ctx.tabId >= 0
		&& typeof ctx.documentUrl === "string" && ctx.documentUrl.startsWith(DESKTOP_URL);
}

function isResetPage(ctx) {
	return ctx && ctx.contextType === "TAB" && typeof ctx.documentUrl === "string" && ctx.documentUrl.startsWith(RESET_URL);
}

/** Scan the extension's tabs: the desktop tab to drive, and whether a reset is running. */
async function scan() {
	try {
		const ctxs = await chrome.runtime.getContexts({ contextTypes: ["TAB"] });
		const desks = ctxs.filter(isDesktop);
		let desktop = null;
		if (desks.length) {
			let pick = desks[0];
			try {
				const active = (await chrome.tabs.query({ active: true, currentWindow: true }))[0];
				const hit = active && desks.find((c) => c.tabId === active.id);
				if (hit) pick = hit;
			} catch { /* keep the first */ }
			desktop = { tabId: pick.tabId, windowId: pick.windowId };
		}
		return { desktop, resetting: ctxs.some(isResetPage) };
	} catch {
		return { desktop: null, resetting: false };
	}
}

/** Send one request to the desktop tab; resolves (never rejects) with the reply. */
function request(cmd, timeoutMs = 15000) {
	return new Promise((resolve) => {
		if (!tab) return resolve({ ok: false, error: "desktop not open" });
		let settled = false;
		const finish = (r) => {
			if (settled) return;
			settled = true;
			clearTimeout(timer);
			resolve(r && typeof r === "object" ? r : { ok: false, error: "desktop did not respond" });
		};
		const timer = setTimeout(() => finish({ ok: false, error: "desktop did not respond" }), timeoutMs);
		try {
			chrome.runtime.sendMessage({ k: PANEL_KEY, cmd, tabId: tab.tabId }, (res) => {
				const err = chrome.runtime.lastError;
				if (err) finish({ ok: false, error: err.message || "desktop did not respond" });
				else finish(res);
			});
		} catch (e) {
			finish({ ok: false, error: (e && e.message) || String(e) });
		}
	});
}

function setNote(text, tone) {
	const el = $("note");
	if (!text) {
		el.hidden = true;
		el.textContent = "";
		return;
	}
	el.hidden = false;
	el.textContent = text;
	if (tone) el.dataset.tone = tone;
	else delete el.dataset.tone;
}

function render() {
	const st = $("status");
	let text, sub, tone;
	if (resetting) {
		text = "Resetting data…";
		sub = "The reset page is erasing all data";
		tone = "starting";
	} else if (!tab) {
		text = "Desktop not open";
		sub = "Click the button below to start the Linux desktop";
		tone = "idle";
	} else if (!status) {
		text = "Connecting to desktop…";
		sub = "";
		tone = "starting";
	} else {
		const p = PHASES[status.phase] || { text: status.label || status.state || "Unknown state", tone: "idle" };
		text = p.text;
		tone = p.tone;
		const parts = [];
		if (status.distro) parts.push(capitalize(status.distro));
		if (status.paused) parts.push("Paused");
		if (status.suspended && status.bytes) parts.push(`Session ${fmtMiB(status.bytes)}`);
		sub = parts.join(" · ");
	}
	$("status-text").textContent = text;
	$("status-sub").textContent = sub;
	st.dataset.tone = tone;

	$("open-label").textContent = tab ? "Switch to desktop" : "Open desktop";
	const ready = !!tab && !!status && !busy && !resetting;
	$("open").disabled = resetting || busy;
	$("reboot").disabled = !ready;
	$("suspend").disabled = !(ready && status && status.phase === "running");
	$("poweroff").disabled = !ready;
	$("reset").disabled = busy || resetting;
}

async function refresh() {
	if (refreshing || busy) return;
	refreshing = true;
	try {
		const found = await scan();
		const changed = (found.desktop && found.desktop.tabId) !== (tab && tab.tabId);
		tab = found.desktop;
		resetting = found.resetting;
		if (!tab) {
			status = null;
		} else {
			if (changed) status = null;
			const r = await request("status", 4000);
			// Ignore a reply for a tab that changed (or closed) while it was in flight.
			if (tab && tab.tabId === found.desktop.tabId) status = r.ok ? r.status : null;
		}
		render();
	} finally {
		refreshing = false;
	}
}

function setBusy(on) {
	busy = on;
	render();
	if (!on) void refresh();
}

// ---- buttons ---------------------------------------------------------------

$("open").addEventListener("click", async () => {
	if (resetting || busy) return;
	if (tab) {
		try {
			await chrome.tabs.update(tab.tabId, { active: true });
			if (typeof tab.windowId === "number") await chrome.windows.update(tab.windowId, { focused: true });
		} catch (e) {
			setNote(`Could not switch to the window: ${(e && e.message) || e}`, "err");
			tab = null;
			status = null;
			render();
			return;
		}
	} else {
		try {
			await chrome.tabs.create({ url: DESKTOP_URL });
		} catch (e) {
			setNote(`Could not open the desktop: ${(e && e.message) || e}`, "err");
			return;
		}
	}
	window.close();
});

$("reboot").addEventListener("click", async () => {
	if (busy || !tab || !status) return;
	setBusy(true);
	setNote("Restarting: saving settings and syncing disks…", "info");
	const r = await request("reboot", 8000);
	if (r.ok) {
		setBusy(false); // the popup closes below; stay usable if window.close is blocked
		setNote("Restart started; the desktop will reload.", "ok");
		setTimeout(() => window.close(), 1500);
	} else {
		setBusy(false);
		setNote(`Restart failed: ${r.error || "unknown error"}`, "err");
	}
});

$("suspend").addEventListener("click", async () => {
	if (busy || !tab || !status) return;
	setBusy(true);
	setNote("Saving the session and suspending…", "info");
	const r = await request("suspend", 60000);
	if (r.ok) {
		setBusy(false);
		setNote(`Suspended${r.bytes ? ` (session ${fmtMiB(r.bytes)})` : ""}. Click Resume in the desktop to continue.`, "ok");
	} else {
		setBusy(false);
		setNote(`Suspend failed: ${r.error || "unknown error"}`, "err");
	}
});

$("poweroff").addEventListener("click", async () => {
	if (busy || !tab || !status) return;
	setBusy(true);
	setNote("Syncing disks and powering off…", "info");
	const r = await request("poweroff", 15000);
	if (r.ok) {
		const id = tab.tabId;
		try { await chrome.tabs.remove(id); } catch { /* already closed */ }
		tab = null;
		status = null;
		busy = false;
		render();
		setNote(r.synced === false ? "Powered off (disk sync not confirmed). The data disks are kept; reopen the desktop to boot." : "Powered off. The data disks are kept; reopen the desktop to boot.", "ok");
	} else {
		setBusy(false);
		setNote(`Power off failed: ${r.error || "unknown error"}`, "err");
	}
});

$("reset").addEventListener("click", () => {
	$("reset-intro").hidden = true;
	$("reset-confirm").hidden = false;
	$("reset-cancel").focus();
});

$("reset-cancel").addEventListener("click", () => {
	$("reset-confirm").hidden = true;
	$("reset-intro").hidden = false;
	$("reset").focus();
});

$("reset-go").addEventListener("click", async () => {
	if (busy) return;
	busy = true;
	render();
	try {
		await chrome.tabs.create({ url: RESET_URL });
	} catch (e) {
		busy = false;
		render();
		$("reset-confirm").hidden = true;
		$("reset-intro").hidden = false;
		setNote(`Could not open the reset page: ${(e && e.message) || e}`, "err");
		return;
	}
	window.close();
});

// ---- start -----------------------------------------------------------------

render();
void refresh();
setInterval(() => { void refresh(); }, 800);
