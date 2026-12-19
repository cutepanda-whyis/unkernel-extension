// SPDX-License-Identifier: MIT
// Node smoke test for the unkernel extension's fetch bridge.
// Requires JSPI: node --experimental-wasm-jspi
import { createKernel, NetStack } from "../unkernel-extension/vendor/web.mjs";
import { httpBridgeBackend } from "../unkernel-extension/app/net-bridge.mjs";
import fs from "node:fs";

const ROOT = new URL("..", import.meta.url).pathname; // workspace root
const out = [];
let phase = "boot";

const log = (m) => console.log("[smoke]", m);
const backend = httpBridgeBackend({ log, credentials: "include" });
const net = new NetStack({ backend, hostLoopback: true, log });

const kernel = new Uint8Array(fs.readFileSync(`${ROOT}/unkernel-extension/vendor/unkernel.wasm`));
console.log("[smoke] kernel bytes:", kernel.length);

const vm = await createKernel({
  kernel,
  distro: { kind: "http", url: "http://127.0.0.1:8125/vendor/alpine.erofs", persist: false },
  disks: [{ kind: "data", template: "bundled" }],
  net,
  memoryMiB: 512,
  log,
});

vm.onOutput((b) => {
  const t = new TextDecoder("latin1").decode(b);
  out.push(t);
  process.stdout.write(t.includes("\x1b") ? "" : t);
});

vm.exited.then(({ code, kind }) => {
  console.log(`\n[smoke] exited code=${code} kind=${kind}`);
  process.exit(0);
}).catch((e) => { console.error("[smoke] exit err", e); process.exit(1); });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// wait for the shell prompt
let waited = 0;
while (waited < 60000 && !out.join("").includes("#")) { await sleep(500); waited += 500; }
console.log(`\n[smoke] shell ready after ${waited} ms`);

// point apk at plain http (the bridge upgrades to https:// itself)
out.length = 0;
vm.write("touch /wtest && echo WRITE_OK || echo WRITE_FAIL; mount | grep -E 'overlay|erofs|ext4' | head -6; ls /dev/wd* 2>/dev/null; cat /proc/cmdline\n");
await sleep(2500);
console.log("\n[smoke] === fs state ===\n", out.join(""));
out.length = 0;
vm.write("sudo sed -i 's|https://|http://|g' /etc/apk/repositories && echo REWRITE_OK; cat /etc/apk/repositories\n");
await sleep(2500);
console.log("\n[smoke] === repositories rewrite ===\n", out.join(""));
out.length = 0;
vm.write("uname -sr && cat /etc/os-release | head -2\n");
await sleep(4000);
const uname = out.join("");
console.log("\n[smoke] === uname phase ===\n", uname);
out.length = 0;

phase = "apk";
vm.write("cat /etc/resolv.conf; echo ---; nslookup dl-cdn.alpinelinux.org 2>&1 | head -6\n");
await sleep(8000);
console.log("\n[smoke] === dns phase ===\n", out.join(""));
out.length = 0;
vm.write("wget -S -O /dev/null http://example.com/ 2>&1 | head -8\n");
await sleep(20000);
console.log("\n[smoke] === wget phase (plain http over bridge) ===\n", out.join(""));
out.length = 0;
vm.write("(wget -q -O /tmp/APKINDEX http://dl-cdn.alpinelinux.org/alpine/v3.24/main/aarch64/APKINDEX.tar.gz &) ; for i in 1 2 3 4 5 6; do sleep 10; ls -la /tmp/APKINDEX | awk '{print $5}'; done\n");
await sleep(70000);
console.log("\n[smoke] === wget dl-cdn phase (10s interval sizes) ===\n", out.join(""));
out.length = 0;
vm.write("apk update 2>&1 | tail -5\n");
await sleep(25000);
console.log("\n[smoke] === apk phase (bridge -> https://dl-cdn.alpinelinux.org) ===\n", out.join(""));

vm.write("curl -s -o /dev/null -w '%{http_code}' http://example.com/ ; echo\n");
await sleep(15000);
console.log("\n[smoke] === curl http://example.com phase ===\n", out.join(""));

console.log("\n[smoke] done, stopping vm");
vm.stop();
process.exit(0);
