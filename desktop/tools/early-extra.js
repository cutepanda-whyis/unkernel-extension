// SPDX-License-Identifier: MIT
// Appended to the generated early.js (desktop/tools/prepare-web.mjs) after
// index.html's inline early script: the boot-error card's inline
// onclick="location.reload()" is forbidden by the MV3 CSP (script-src
// 'self'), so the button (id="boot-error-reload") gets this listener once
// the body exists. Runs in <head>, before the button is parsed.
(() => {
	const bind = () => {
		const b = document.getElementById("boot-error-reload");
		if (b) b.addEventListener("click", () => location.reload());
	};
	if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", bind);
	else bind();
})();
