# Privacy Policy — unkernel for Chromium

**Last updated:** 19 December 2026
**Applies to:** the `unkernel for Chromium` browser extension (Chrome / Microsoft Edge, Manifest V3), version 1.0.0 and later, and the source code published in this repository.

## In one paragraph

This extension runs a small Linux machine (a WebAssembly kernel with a Debian or Alpine userland and a desktop) inside a browser tab. It has **no accounts, no telemetry, no analytics, no ads and no servers operated by the project**. Everything the virtual machine writes — files, the suspended-machine snapshot, interface preferences — stays in your browser's local storage on your own device. The only network traffic is what you, or a program inside the virtual machine, explicitly asks for; those requests go straight from your browser to the destination website, never through a server belonging to this project.

## 1. Who we are

`unkernel for Chromium` is an open-source project (MIT-licensed extension code, based on [pithings/unkernel](https://github.com/pithings/unkernel)). The publisher of the store listing is the GitHub account **cutepanda-whyis**. There is no company, no analytics vendor and no data processor behind it.

Contact: <https://github.com/cutepanda-whyis/unkernel-extension/issues>

## 2. What the extension stores (on your device only)

| What | Where | Why | How to delete |
| --- | --- | --- | --- |
| Guest disk: the files and installed packages of the Linux machine | IndexedDB database `kwdisk:kwdata-v1` (origin-private file system `kwdisk/kwdata-v1` where the browser prefers it) | So the machine keeps its state across page reloads | Toolbar panel → **Reset**, or uninstall the extension |
| Suspended machine: one snapshot of the running VM, roughly tens of megabytes | IndexedDB database `kwsnap:session-v2` | So **Suspend** can resume where it stopped | Resuming deletes it; **Reset** or uninstall also deletes it |
| Interface preferences: theme, wallpaper hint, terminal theme/glass | `localStorage` keys beginning with `kw.` | Remember your UI choices | **Reset**, or uninstall |
| Extension settings, if any are added by the panel | `chrome.storage.local` | Store panel preferences | **Reset**, or uninstall |

None of this is uploaded, backed up to a remote service or synchronised between devices. It is not readable by websites, and it is removed when you use **Reset** (which clears extension storage, `localStorage` / `sessionStorage`, Cache Storage, IndexedDB and service workers for the extension origin) or uninstall the extension.

## 3. Network access, and what it means for you

The extension requests the `http://*/*` and `https://*/*` host permissions for exactly one purpose: to give the virtual machine access to the internet.

* **No proxy server exists.** When a program inside the virtual machine makes a plain-HTTP request, the extension replays that request with its own privileged `fetch()`, upgrading it to `https://` first. The request therefore leaves your browser like a normal page request, and the destination website sees your IP address and the request headers it would normally see.
* **Cookies.** The bridge uses the browser's credentials for the destination host (`credentials: "include"`). If you are signed in to that website in the same browser profile, the virtual machine's request can carry that website's cookies, just as a request from a page on that site would. The project never receives, reads or stores those cookies; they stay between your browser and the website.
* **Local loopback.** Inside the virtual machine, the address `10.0.2.2` is mapped to `127.0.0.1` on your computer, so a server you run locally can be reached from the virtual machine. This traffic never leaves your machine.
* **No DNS logging, no traffic relay, no remote logging.** Nothing about your requests is sent to the developer, because there is nowhere for it to be sent.
* **Websites you visit are third parties.** Their own privacy policies and terms apply to the requests you make to them.

## 4. Permissions and why they are needed

| Permission | Reason |
| --- | --- |
| `storage`, `unlimitedStorage` | The virtual disk and the suspend snapshot are large (tens to hundreds of megabytes) and are kept in the browser's local storage. |
| `host_permissions: http://*/*`, `https://*/*` | The guest network bridge described in section 3. It does **not** let the extension read the pages you have open, your history, your bookmarks or your cookies through any API. |

The extension does **not** request `tabs`, `history`, `cookies`, `downloads`, `webRequest`, `scripting` or any other permission, and it declares no background service worker.

## 5. Third-party components

All third-party code is **bundled in the package at build time** and is never downloaded at runtime (the content security policy allows only `'self'` scripts and `wasm-unsafe-eval`):

* upstream unkernel SDK and desktop UI (MIT), Linux kernel 7.3 and BusyBox 1.37 (GPL-2.0), the Debian and Alpine userland packages (each under its own licence), virgl and naga (GPL-2.0-or-later), fonts and theme assets (OFL, CC-BY-SA and others).

The complete list and licence texts ship with the extension: `licenses.md`, `licenses/THIRD-PARTY.md` and `licenses/themes/`. None of these components collect data on behalf of the project; they are ordinary programs running inside the virtual machine.

If you install additional software inside the virtual machine, that software is third-party software under its own terms and may contact its own servers — any such traffic follows section 3.

## 6. What the project never does

* No collection of personal data, and no telemetry, analytics, crash reporting or advertising identifiers.
* No selling, sharing, renting or transferring of data — there is no data to sell.
* No accounts, e-mail addresses or sign-ins.
* No remote code loading: every line of JavaScript and WebAssembly ships inside the package.
* No access to the content of your other tabs, your history or your bookmarks.

## 7. Retention and deletion

Local data remains on your device until you delete it: use the toolbar panel's **Reset** action (full reset page) or uninstall the extension. Because nothing is transmitted, there is no server-side copy that would need a deletion request.

## 8. Children

The extension is not directed at children under 13. It collects no data from anyone, children included.

## 9. Changes to this policy

Material changes are committed to this file with a new **Last updated** date. The repository history is public, so every previous version remains inspectable.

## 10. Contact

Questions or concerns: open an issue at <https://github.com/cutepanda-whyis/unkernel-extension/issues>. This is the only support channel; security reports can use the same tracker or a private security advisory.

---

## 中文摘要

`unkernel for Chromium` 在浏览器标签页中运行一台 Linux 虚拟机（WebAssembly 内核 + Debian/Alpine 用户空间 + 桌面），**不收集任何个人数据**：无遥测、无统计分析、无广告、无账号，也没有项目方服务器。

- **仅存于本机**：虚拟机磁盘（IndexedDB `kwdisk:kwdata-v1`）、挂起快照（`kwsnap:session-v2`）、界面偏好（`localStorage` 的 `kw.*` 键）、面板设置（`chrome.storage.local`）。可用面板「重置」或卸载扩展删除，不会上传或跨设备同步。
- **网络权限用途**：`http/https` 主机权限仅用于让虚拟机联网。项目不设代理服务器，虚拟机发出的 HTTP 请求由扩展以浏览器身份直连目标网站（优先 HTTPS），目标网站会看到你的 IP 与请求头；若你在同一浏览器已登录该网站，请求可能携带该站 Cookie（扩展本身不读取、不存储这些 Cookie）。虚拟机内 `10.0.2.2` 映射到本机 `127.0.0.1`，仅本机回环。
- **第三方组件**：内核、用户空间、virgl/naga、字体与主题素材均随包分发、构建时打入，不在运行时下载（CSP 仅允许 `'self'` 与 `wasm-unsafe-eval`）；完整许可清单见 `licenses.md` 与 `licenses/`。你在虚拟机内自行安装的软件属第三方软件，其网络行为同样遵循上述说明。
- **不申请** `tabs`、`history`、`cookies`、`downloads`、`webRequest`、`scripting` 等权限，无后台 Service Worker。

以上中文仅为便于阅读的摘要，**以英文正文为准**。
