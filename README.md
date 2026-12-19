# unkernel for Chromium

A real Linux kernel (7.3.8, compiled to WebAssembly) running in a Chrome tab, with **zero servers and zero host tools**. All network traffic is served by the extension's own privileged `fetch()`.

Based on [pithings/unkernel](https://github.com/pithings/unkernel) (kernel GPL-2.0, SDK/web MIT — see `LICENSE` for our own code and the generated `unkernel-extension/licenses.md` for bundled parts). The extension's main page is a local port of the upstream unkernel.dev desktop (upstream `web/` React UI + `js/` SDK sources, merged into `desktop/web` + `desktop/js` by `desktop/sync-upstream.sh`), with the hosted server pieces replaced by extension-local resources and the extension's own privileged `fetch()` as the network backend. Our own code is isolated in `desktop/overlay/` (whole files that replace/add upstream ones) and `desktop/patches/` (small patches against upstream files); upstream sources themselves are kept verbatim so they can be re-synced from a new release. This is an independent project, not affiliated with or endorsed by the unkernel authors.

## Build from source

Only sources live in this repo — the upstream sources and the release binaries are fetched, not committed. A fresh clone builds the loadable extension:

```sh
sh desktop/bootstrap.sh      # fetch upstream sources (vendor/src/) + release assets (unkernel-extension/vendor/) for the pinned tag
sh desktop/sync-upstream.sh  # generate desktop/{web,js,assets} + overlay + patches + license texts
(cd desktop/web && npm install)  # first time only (repeat when upstream's package.json changes)
sh desktop/build.sh          # sync + Vite build -> unkernel-extension/ (icons, licenses.md, licenses/)
```

Needs host tools: Node 22+ (24 here), npm, rsync, patch, python3. `desktop/bootstrap.sh` pins the upstream tag (`UPSTREAM_TAG`) — bump it there when updating.

## Install (3 steps)

1. Open `chrome://extensions`, enable **Developer mode** (top right).
2. Click **Load unpacked**, select the built `unkernel-extension/` folder (after the build above).
3. Click the extension's toolbar icon to open its **control panel**: status, **Open desktop**, **Restart**, **Suspend**, **Shut down** and **Reset**. Click **Open desktop** — a tab opens with the **unkernel desktop** (KDE-style pane: wallpaper, dock, terminal window) that boots straight into Debian 13. Open **Settings** on the desktop to switch distro to **Alpine 3.24** (boots in ~1 s, no systemd), change resources, etc. The panel drives that desktop tab afterwards (see [Toolbar panel and reset](#toolbar-panel-and-reset)).

Requires Chrome 137+ (the kernel needs JSPI, `WebAssembly.Suspending`). Range-less resource serving under `chrome-extension://` is handled in-app (see below); verified end-to-end on Chrome 159.

## Desktop page

`panel/panel.html` (the toolbar popup) opens `desktop/index.html` (the Vite build of `desktop/web`) from its **Open desktop** button. Nothing is fetched from unkernel.dev: the page is fully local, and the hooks the upstream site served from its server are rewired (all under `desktop/overlay/` unless marked as a patch):

| Upstream (online site) | In the extension |
|---|---|
| kernel / SMP kernel / GL / VK shader URLs from CDN | `overlay/web/src/kernel-assets.ts` → `chrome-extension://<id>/vendor/unkernel-up.wasm`, `unkernel-smp.wasm`, `virgl.mjs`, `kwvk-naga.wasm` |
| distro images from CDN | `vendor/alpine.erofs`, `vendor/debian.erofs` (same `kernel-assets.ts`) |
| Wisp WebSocket server (`?wisp=`) | `overlay/web/src/net-fetchbridge.ts` — `httpBridgeBackend`, exported as `wispBackend()` (the SDK's `WispBackend` shape) and wired in via a Vite resolve alias (`net-wisp.ts` → `net-fetchbridge.ts`) in `overlay/web/vite.config.ts`, applied to both the page graph and the worker graph. `js/` is unmodified: `coreDevices.backends.wisp` and `apk.ts`/`download.ts` just call `wispBackend()`, which ignores server URLs and returns the fetch bridge |
| network choice (`web/src/net.ts`) | `overlay/web/src/net.ts` keeps upstream's `kind: "wisp"` spec shape (`browserNetSpec` returns `{ kind: "net", backend: { kind: "wisp", servers: [] }, hostLoopback: true }`) and `browserNet()` returns `NetStack` over the fetch bridge, so `js/core/devices.ts` needs no change |
| web preview service worker | `patches/src-sw.ts.patch`: `swSupported()` returns false on `chrome-extension://` (service workers are not available there), so the preview pane is a no-op in the extension |
| `virtual:unkernel-kernel` Vite module | aliased to `overlay/web/src/kernel-assets.ts` in `vite.config.ts` |

The UI itself is upstream's, unmodified: Settings > Network still reads "Wisp" (and shows the Wisp server field), but that choice now only toggles the fetch bridge — the server list is ignored, "Off" still removes the guest's network device.

Two extension-specific adaptations:

- **Distro Range fallback (`kernel-assets.ts`)**: when the module is first evaluated (top-level await, before boot), every distro URL is probed with `Range: bytes=0-255`. If the server answers `206` (plain HTTP tests), the URL is used as-is. If not (notably `chrome-extension://`, whose resource handler ignores `Range` and always returns `200`), the whole image is fetched → `blob:` URL, which Chromium serves with proper `206` + `Content-Range`. `diskUrl(distro)` returns the blob URL when available, else `distro.url`; the original `distro.url` stays as the stable session identity. `patches/src-boot.ts.patch` is the only upstream hook: `boot.ts` imports `diskUrl` and passes `diskUrl(distro)` to `openDistroDisk` and to the worker's `distro` spec. Cost: the image stays in memory for the tab's life (~74 MiB for Debian, ~4 MiB Alpine).
- **MV3 CSP**: `desktop/tools/prepare-web.mjs` rewrites upstream's `web/index.html` on every sync: the inline early-boot script is extracted into `desktop/web/public/early.js` (generated; `desktop/tools/early-extra.js` is appended to it and binds the boot-error Reload button, now `id="boot-error-reload"`, after DOMContentLoaded); icon/manifest links become `./`. The same tool generates `desktop/web/package.json` (`unkernel-web-ext`, drops upstream's `nitro*` devDependencies and `start` script, keeps upstream's dependency versions). The built JS contains no `eval`/`new Function`, so `script-src 'self' 'wasm-unsafe-eval'` is sufficient. `storage` + `unlimitedStorage` are requested (`unlimitedStorage` is needed for persistent ext4 data disks in IndexedDB/OPFS).

## Toolbar panel and reset

There is no background service worker: the toolbar action opens the popup `panel/panel.html` (external `panel.js` + `panel.css`; MV3's CSP allows no inline script or `onclick`).

Visually the panel follows Chrome's own WebUI style (the GM3 Material refresh) instead of the unkernel site's palette: white surfaces, 8 px radii, Roboto/system type, Google blue/red/green. Every colour decision is a CSS token in the two blocks at the top of `panel.css` (light, plus an embedded `prefers-color-scheme: dark` override), so the panel follows the system's dark mode like Chrome's own popups and can be retuned from one place; `reset.css` adds layout only and reuses those tokens. The panel and reset page are extension-owned code with no upstream counterpart — upstream re-syncs never touch `panel/`.

The popup finds the desktop tab with `chrome.runtime.getContexts({ contextTypes: ["TAB"] })` (no `tabs` permission: contexts carry `documentUrl` and `tabId`) and sends requests with `chrome.runtime.sendMessage({ k: "kw-panel", cmd, tabId }, …)`. Every extension page hears that broadcast, so the desktop-side bridge `desktop/overlay/web/src/extension-panel.ts` (imported for its side effect by `patches/src-main.tsx.patch`) compares `tabId` with its own `chrome.tabs.getCurrent()` id and only that tab answers; the popup polls status every 800 ms while open. While a reset page is open, the popup shows Resetting data… and keeps Open desktop/Reset and the power actions disabled, so a second desktop tab cannot race the wipe.

| Panel control | What it does |
|---|---|
| **Open desktop / Switch to desktop** | Opens `desktop/index.html` in a new tab, or activates the existing desktop tab (and focuses its window). |
| **Restart** | `KW.ui.reboot()` — the desktop's own Reboot: saves pending Settings options, syncs the guest's file systems (`KW.beforeReboot`, at most ~3 s), sets `sessionStorage["kw-resume"] = "fresh"` and reloads. A suspended session left over is treated like upstream's Reboot does (the next load asks Resume / Boot fresh). |
| **Suspend** | `KW.suspend()` — snapshots the whole machine into IndexedDB `kwsnap:session-v2` and stops the kernel; the tab stays open on its Resume card. Resume (in the desktop) or reloading resumes it. Enabled while the guest runs. |
| **Shut down** | While running, flushes the disks (`KW.beforeReboot()`, ~3 s cap), then deletes every saved session (`clearSession()`, so the memory is not resumed later) and the popup closes the tab. Reopening boots cold from the persistent data disks. |
| **Reset** | Two-step confirm, then opens `panel/reset.html` in a new tab (the popup closes so closing desktop tabs cannot destroy it). See below. |

**Reset** returns the extension to a just-installed state without touching the loaded extension files:

1. Closes every other extension tab (desktop pages hold the data disks in IndexedDB/OPFS and the single-tab Web Lock) and waits until `getContexts` no longer lists them, so the databases are released.
2. Clears `chrome.storage.local` and `chrome.storage.session`, the origin's `localStorage` / `sessionStorage`, every Cache Storage cache (`kw-wallpaper-v1`, `kw-files-v1`, `kw-apk-index-v1`, …), every IndexedDB database from `indexedDB.databases()` (data disks `kwdisk:kwdata-v1`, sessions `kwsnap:session-v2`, and any older ones), every OPFS entry under `navigator.storage.getDirectory()`, and unregisters service workers.
3. Navigates the reset tab to `desktop/index.html`, which therefore boots a fresh-install Debian desktop: default settings/wallpaper, a newly seeded empty 4 GiB data disk, no suspended session.

If any step fails (e.g. a database stays blocked) the reset stops on an error list with a retry button instead of opening a half-cleared desktop. Reset clears only this extension's origin data; the extension itself stays installed (`chrome://extensions` → Reload still refreshes its code). The upstream site's `public/reset.html` is not shipped into `desktop/` (build.sh removes that copy); the extension's reset page lives in `panel/`.

## Syncing a new upstream release (maintenance)

`desktop/web`, `desktop/js` and `desktop/assets` are **generated** working trees — never edit them by hand. Edit only:

- `desktop/overlay/web/...` — files we own (added or replacing an upstream file): currently `src/kernel-assets.ts`, `src/net.ts`, `src/net-fetchbridge.ts`, `src/extension-panel.ts`, `vite.config.ts` (includes the `extension-licenses` plugin that generates `licenses.md`, ported from upstream's `unkernel:licenses`);
- `desktop/patches/*.patch` — diffs against upstream files: currently `src-boot.ts.patch`, `src-sw.ts.patch`, `src-main.tsx.patch`;
- `desktop/tools/prepare-web.mjs` + `early-extra.js` — the generated transformations of upstream's `index.html` and `package.json`.

To move to a new upstream version:

1. Bump `UPSTREAM_TAG` in `desktop/bootstrap.sh`, remove the old `vendor/src/unkernel-*` directory and the old `unkernel-extension/vendor/` binaries (bootstrap skips existing files), then run `sh desktop/bootstrap.sh`. (Or drop a pristine upstream checkout yourself under `vendor/src/unkernel-<version>/` — `sync-upstream.mjs` takes an optional path argument, default: newest `unkernel-*` in `vendor/src`.)
2. Run `sh desktop/sync-upstream.sh` (or just `sh desktop/build.sh`, which runs sync first). It rsyncs upstream `assets/`, `js/`, `web/` (preserving `web/node_modules` and `package-lock.json`) with `--delete`, refreshes `desktop/{LICENSE,LICENSE-MIT,THIRD-PARTY.md}` from upstream, overlays `desktop/overlay/`, applies each patch with `patch -p1` (it fails loudly on drift), runs `prepare-web.mjs` (fails loudly if upstream `index.html` changes shape), and prints a reminder when `package.json` differs (then run `npm install` in `desktop/web`).
3. If upstream changed the files the patches touch, update the `.patch` or move the change into `overlay/`. If upstream renamed/moved a hook, `prepare-web.mjs` or `vite.config.ts` throws instead of silently producing a broken build.
4. Build & test: `sh desktop/build.sh`; smoke test the desktop page with `node desktop/smoke-cdp.mjs` (needs a Chromium with CDP), and the toolbar popup / reset page with `node desktop/test-panel.mjs panel` / `node desktop/test-panel.mjs reset` (headless Chrome, mocked `chrome.*`).

`diff -ru vendor/src/unkernel-*/… desktop/{web,js,assets}` should show only our changes: `js/` and `assets/` are 100% upstream; in `web/` just the overlay files (`vite.config.ts` modified, `src/kernel-assets.ts`, `src/net-fetchbridge.ts`, `src/net.ts`, `src/extension-panel.ts` added/modified), the three patched files (`src/boot.ts`, `src/sw.ts`, `src/main.tsx`), and generated files (`index.html`, `package.json`, `public/early.js`).

Rebuild after changing `desktop/overlay/` or `desktop/patches/`:

```sh
sh desktop/build.sh   # sync-upstream (rsync+overlay+patches+prepare) -> clear unkernel-extension/desktop/assets (Vite never clears its outDir; assets/ is purely Vite output) -> Vite build (emits licenses.md) -> cp public/* over it -> move licenses.md to the extension root, fill licenses/ from upstream texts/themes
```

## Distro switching

In the desktop UI, distro/resource options live in the desktop **Settings** (the upstream `Options`/`DesktopSettings` components). Two distros are bundled:

| | Alpine 3.24 | Debian 13 |
|---|---|---|
| image | `alpine.erofs` (4 MB) | `debian.erofs` (74 MB) |
| RAM | 768 MiB | 1024 MiB |
| init | plain shell | systemd |
| package manager | `apk` | `apt` |

The choice is persisted (`chrome.storage.local`, falls back to `localStorage` outside the extension) and applied on next boot; each distro keeps its own persistent ext4 data disk, so installed packages don't clash. The desktop page uses upstream's apk/apt helpers, whose `https://` index URLs are upgraded to TLS by the fetch bridge, so no in-guest repo rewrite is needed.

### How the distro image is fetched

The SDK's HTTP disk reader (`HttpBase.open`) issues `Range: bytes=0-262143` and requires a `206`; `chrome-extension://` resource serving ignores `Range` and answers `200`. The desktop page handles this in `desktop/overlay/web/src/kernel-assets.ts` (top-level probe → `blob:` URL, exposed via `diskUrl()`, consumed by `patches/src-boot.ts.patch`): Chromium's blob loader honors `Range` with `206` + `Content-Range` (no `etag`/`last-modified` headers, so the SDK's change validator passes). Plain `http(s)://` deployments/tests that do honor Range use the URL directly.

## How the network works

No wisp server, no local proxy process, nothing outside the browser:

```
guest (real Linux TCP/IP)
  └─ NetStack (in the page/worker; TCP terminator, DHCP, DNS)
       └─ httpBridgeBackend (desktop/overlay/web/src/net-fetchbridge.ts)
            ├─ DNS: placeholder addresses (198.51.100.0/24), names remembered
            ├─ plain HTTP (port 80): parsed as HTTP/1.1 (GET/HEAD, keep-alive,
            │   Range forwarded) and re-fetched by the extension as https://
            │   (the browser does TLS; fails over to http://)
            └─ host loopback: guest's 10.0.2.2:port → host's 127.0.0.1:port
```

Because every request leaves through the browser's network stack, the guest **inherits the host's network position**: system proxy, VPN routes, corporate intranet, DoH. Loopback reaches anything the host serves on localhost (dev servers etc.).

On the desktop page, apk/apt fetch their `https://` indexes through the bridge (upgraded to TLS host-side) out of the box, so `apk update` / `apk add` (Alpine) and `apt-get update` / `apt-get install` (Debian) work; plain HTTP from the guest also leaves through the bridge (`curl -o /dev/null -w '%{http_code}' http://example.com/` returns **200**). Throughput in the test lab is KiB/s (apt index refresh is slow there); in Chrome it rides the browser's network stack.

The writable root is a persistent ext4 data disk (IndexedDB/OPFS): installed packages and config survive reloads.

## Boundaries (no third-party tools, by design)

- **Works**: everything plain-HTTP GET/HEAD — `apk`, `wget`, `pip download`, `git clone http://`, package indexes; host loopback to localhost.
- **Does not**: raw TCP/UDP beyond HTTP (ssh, ping, git://), HTTP requests with a body (POST/PUT) — the bridge terminates HTTP at the request head, by the same limits as unkernel's own `fetchRoutes()`.
- `ping` inside the guest answers true (placeholder), not a real ICMP echo.

Phase-2 ideas (not installed): MITM-in-guest for full https via a local CA; POST support via `vm.exec()` host commands; native-messaging bridge if host tools ever become acceptable.

## Limitations in the extension context

- **No web preview service worker**: MV3 extension pages cannot register service workers for the page origin, so `swSupported()` disables the upstream "preview" feature gracefully (no-op, no failed registration).
- **Single CPU by default**: upstream runs multi-vCPU workers only under cross-origin isolation (`crossOriginIsolated`). The manifest does not set COOP/COEP yet (COEP `require-corp` could interfere with the fetch bridge), so config falls back to page-thread mode with one CPU. Booting Debian 13 in this mode takes ~1.8 s headless.
- **Memory**: the distro image is kept as a blob for the tab's lifetime when Range is unavailable (`chrome-extension://`); ~74 MiB for Debian, freed on reload.
- **Tailscale**: upstream's Tailscale option is not adapted for the extension and is left off.
- `vendor/` holds only what the desktop page needs: `unkernel-up.wasm`, `unkernel-smp.wasm`, `virgl.mjs`, `virgl.wasm`, `kwvk-naga.wasm`, `alpine.erofs`, `debian.erofs` (plus the SDK's `LICENSE-MIT`).

## Layout

```
LICENSE                summary: this project's own code is MIT; bundled third-party parts keep their licences
README.md              this file (build.sh also copies it and LICENSE into the built extension)
desktop/               build chain: sync upstream -> overlay + patches -> Vite build -> unkernel-extension/
desktop/bootstrap.sh       fetch vendor/src/unkernel-<tag>/ (upstream sources) + unkernel-extension/vendor/ (release assets)
desktop/sync-upstream.sh   re-sync desktop/{web,js,assets} (+ LICENSE, LICENSE-MIT, THIRD-PARTY.md) from vendor/src/unkernel-*
desktop/build.sh           sync + Vite build -> unkernel-extension/desktop + public/ + icons + licence files
desktop/overlay/       OUR upstream-porting code (edit here): web/vite.config.ts,
                       web/src/{kernel-assets,net,net-fetchbridge,extension-panel}.ts
desktop/patches/       OUR patches against upstream files: src-boot.ts.patch, src-sw.ts.patch,
                       src-main.tsx.patch
desktop/tools/         sync-upstream.mjs (rebuild desktop/{web,js,assets} + licence texts from vendor/src/unkernel-*),
                       prepare-web.mjs (generates index.html adjustments, public/early.js, package.json),
                       early-extra.js (appended to early.js: Reload button binding),
                       make-icons.py (renders upstream assets/logo.svg -> unkernel-extension/icons/)
desktop/smoke-cdp.mjs  boot smoke test of the built desktop page (headless Chrome + CDP)
desktop/test-panel.mjs popup / reset page tests (headless Chrome, mocked chrome.*): `panel` / `reset`, optional `dark`
desktop/web/           GENERATED: upstream React UI source (MIT) + overlay + patches (do not edit; re-synced)
desktop/js/            GENERATED: upstream SDK source (MIT), unmodified
desktop/assets/        GENERATED: upstream logo etc. used by the UI, unmodified
desktop/{LICENSE,LICENSE-MIT,THIRD-PARTY.md}   GENERATED: upstream licence texts (synced)
smoke/                 Node-side end-to-end tests from the early prototype: filesrv.mjs / filesrv.py (Range-capable
                       static servers), smoke.mjs, verify.mjs (stdin-fed distro verifier)
vendor/                NOT committed: desktop/bootstrap.sh puts upstream sources in vendor/src/unkernel-<tag>/
unkernel-extension/    the built extension — "Load unpacked" this folder
manifest.json          MV3, name "unkernel for Chromium"; CSP adds 'wasm-unsafe-eval' (wasm needs it);
                       host_permissions: http+https all; permissions: storage + unlimitedStorage;
                       action.default_popup: panel/panel.html (no background service worker)
panel/                 toolbar popup (panel.html / panel.css / panel.js): status, open desktop,
                       reboot, suspend, power off, reset; reset page (reset.html / reset.css / reset.js)
icons/                 GENERATED by make-icons.py: icon16/32/48/128.png from upstream assets/logo.svg
desktop/               GENERATED by Vite: built desktop page (index.html, early.js, assets/, public/ files)
vendor/                FETCHED by bootstrap.sh: kernel wasm splits (up/smp), virgl.mjs, virgl.wasm,
                       kwvk-naga.wasm, alpine.erofs, debian.erofs, SDK LICENSE-MIT
licenses.md            GENERATED by the Vite licenses plugin (THIRD-PARTY.md + bundled npm packages + theme notices);
                       the About dialog's /licenses.md link resolves here
licenses/              GENERATED by build.sh from upstream: GPL-2.0.txt (upstream LICENSE), LICENSE-MIT.txt,
                       THIRD-PARTY.md, themes/<theme>/{NOTICE.md, assets/... LICENSE*/OFL*}
```

`smoke/` holds the Node-side end-to-end tests: `filesrv.mjs` / `filesrv.py` (Range-capable static servers, node & python twins), `smoke.mjs`, and `verify.mjs`. The final verifier reads the distro image **from stdin** (`cat unkernel-extension/vendor/debian.erofs | node --experimental-wasm-jspi smoke/verify.mjs debian`) and serves it to the SDK from an in-memory HTTP server — in this sandbox node's `fs` cannot reliably see freshly-written big files, but a pipe always works. In Chrome the extension loads images from `vendor/` directly and does not need any of this.

## Privacy

The extension collects nothing and runs no servers. **`PRIVACY.md`** documents exactly what stays on your device (guest disk, suspend snapshot, UI preferences), how the guest's network bridge works (requests go straight from your browser to the destination site, carrying that site's cookies where you are signed in), and why the `storage` / `unlimitedStorage` / `http(s)` permissions are needed. Its GitHub URL is the privacy-policy link for store listings.

## Licensing

- **`LICENSE`** — hand-written summary: this project's own code (`unkernel-extension/panel/`, `desktop/overlay/`, `desktop/patches/`, `desktop/tools/`, `desktop/*.sh`, `desktop/*.mjs`, `smoke/`) is MIT. The bundled kernel wasm, distro images, SDK/page and theme assets keep their own licences.
- **`unkernel-extension/licenses.md`** — generated on every build by the `extension-licenses` plugin in `desktop/overlay/web/vite.config.ts` (ported from upstream's `unkernel:licenses`): upstream `THIRD-PARTY.md` + every bundled npm package's licence text + every desktop theme's `NOTICE.md` and vendored licence texts. build.sh moves it from `desktop/` to the extension root so the About dialog's `/licenses.md` link resolves.
- **`unkernel-extension/licenses/`** — `GPL-2.0.txt` (upstream `LICENSE`, the GPL-2.0 text covering Linux/BusyBox/unkernel), `LICENSE-MIT.txt` (SDK/page), `THIRD-PARTY.md`, and `themes/<theme>/…` (per-theme `NOTICE.md`, font `OFL.txt`, icon `LICENSE`). All refreshed from upstream by `sync-upstream.sh`/`build.sh` — never edit by hand.
- **Sources**: upstream is <https://github.com/pithings/unkernel> (kernel 7.3.8 + `kernel/patches/linux`, BusyBox 1.37.0, SDK, page); the distribution images' packages keep their own licences inside the images (Alpine/Debian).

## Store notes

The kernel `.wasm` and the distro image are packed inside; nothing is fetched from remote hosts to execute. `manifest.json`'s `description` is kept ≤132 characters (store validation limit; the long pitch goes in the store listing description). Packaging for a store means zipping the contents of the built `unkernel-extension/` folder with `manifest.json` at the zip root; `LICENSE`, `licenses.md` and `licenses/` stay in the zip. Shipping on the Chrome Web Store or Microsoft Edge Add-ons still needs a policy review of wasm-as-code and of the broad `host_permissions` (the guest's HTTP fetch bridge); sideloading via Developer mode has no such gate.
