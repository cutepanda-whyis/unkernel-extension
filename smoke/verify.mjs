// SPDX-License-Identifier: MIT
// Debian/Alpine distro verification. The distro image arrives on STDIN,
// piped by the caller (`cat vendor/X.erofs | node verify-stdin.mjs distro`):
// node's fs in this sandbox cannot reliably see freshly-written files, but a
// pipe is a kernel object. The image is then served to the SDK from memory
// (Range = subarray) - the whole path touches no filesystem.
import { createKernel, NetStack } from "../unkernel-extension/vendor/web.mjs";
import { httpBridgeBackend } from "../unkernel-extension/app/net-bridge.mjs";
import http from "node:http";
import fs from "node:fs";

const choice = process.argv[2] === "debian" ? "debian" : "alpine";
const ROOT = new URL("..", import.meta.url).pathname.replace(/\/+$/, "");

const DISTROS = {
  alpine: { file: "vendor/alpine.erofs", mem: 768, prompt: "#",
    init: "sudo sed -i 's|https://|http://|g' /etc/apk/repositories && echo BRIDGE_READY",
    update: "apk update 2>&1 | tail -3",
    install: "apk add curl 2>&1 | tail -2 && curl -s -o /dev/null -w 'curl over bridge: %{http_code}\\n' http://example.com/" },
  debian: { file: "vendor/debian.erofs", mem: 1024, prompt: "⇒",
    init: "sudo bash -c \"sed -i 's|https://|http://|g' /etc/apt/sources.list 2>/dev/null; find /etc/apt/sources.list.d -name '*.sources' -o -name '*.list' 2>/dev/null | xargs -r sed -i 's|https://|http://|g'; echo BRIDGE_READY\"",
    update: "sudo apt-get update 2>&1 | tail -4",
    install: "sudo apt-get install -y --no-install-recommends curl 2>&1 | tail -2 && curl -s -o /dev/null -w 'curl over bridge: %{http_code}\\n' http://example.com/" },
};
const spec = DISTROS[choice];
const out = [];
const log = () => {};

const chunks = [];
for await (const c of process.stdin) chunks.push(c);
const distroData = Buffer.concat(chunks);
if (distroData.length < 1_000_000) { console.error(`[verify] stdin too small: ${distroData.length} bytes`); process.exit(42); }
console.log(`[verify] distro from stdin: ${choice} = ${distroData.length} bytes`);

const MIME = { ".erofs": "application/octet-stream", ".wasm": "application/wasm" };
http.createServer((req, res) => {
  const url = req.url.split("?")[0];
  const name = url.slice(url.lastIndexOf("/") + 1);
  const buf = name === "alpine.erofs" && choice !== "alpine" ? null : distroData;
  if (!buf) { res.writeHead(404); return res.end("no such image in memory"); }
  const range = req.headers.range;
  if (range) {
    const m = /^bytes=(\d*)-(\d*)$/.exec(range);
    let start = m && m[1] ? Number(m[1]) : 0;
    let end = m && m[2] ? Number(m[2]) : buf.length - 1;
    if (m && m[1] === "" && m[2] !== "") { start = buf.length - Number(m[2]); end = buf.length - 1; }
    if (start > end || start >= buf.length) { res.writeHead(416, { "Content-Range": `bytes */${buf.length}` }); return res.end(); }
    end = Math.min(end, buf.length - 1);
    res.writeHead(206, { "Content-Type": MIME[name] ?? "application/octet-stream", "Content-Length": end - start + 1, "Content-Range": `bytes ${start}-${end}/${buf.length}`, "Accept-Ranges": "bytes" });
    return res.end(buf.subarray(start, end + 1));
  }
  res.writeHead(200, { "Content-Type": MIME[name] ?? "application/octet-stream", "Content-Length": buf.length, "Accept-Ranges": "bytes" });
  res.end(buf);
}).listen(8125, "127.0.0.1", () => console.log("[verify] in-memory server on :8125"));

const backend = httpBridgeBackend({ log });
const net = new NetStack({ backend, hostLoopback: true, log });
const kernel = new Uint8Array(fs.readFileSync(`${ROOT}/unkernel-extension/vendor/unkernel.wasm`));

console.log(`[verify] distro: ${choice} (${spec.file})`);
const vm = await createKernel({
  kernel,
  distro: { kind: "http", url: `http://127.0.0.1:8125/${choice === "alpine" ? "alpine" : "debian"}.erofs`, persist: false },
  disks: [{ kind: "data", template: "bundled" }],
  net,
  memoryMiB: spec.mem,
  log,
});
const td = new TextDecoder("utf-8");
vm.onOutput((b) => out.push(td.decode(b, { stream: true })));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let bridged = false;
const iv = setInterval(() => { if (!bridged) vm.write(spec.init + "\n"); }, 4000);
let w = 0, lastSnap = 0;
while (w < 300000 && !out.join("").includes(spec.prompt)) {
  await sleep(1000); w += 1000;
  if (w - lastSnap >= 30000) { lastSnap = w; console.log(`[verify] boot t=${w}s tail: ${JSON.stringify(out.join("").slice(-220))}`); }
}
console.log(`[verify] shell prompt seen after ${w / 1000} s`);
while (w < 480000 && !bridged) {
  await sleep(1000); w += 1000;
  if (out.join("").includes("BRIDGE_READY")) { bridged = true; clearInterval(iv); }
}
console.log(`[verify] bridge init confirmed after ${w / 1000} s (bridged=${bridged})`);

out.length = 0;
vm.write(spec.update + "\n");
await sleep(120000);
console.log(`[verify] === ${choice} pkg update ===\n${out.join("")}`);
out.length = 0;

vm.write(spec.install + "\n");
await sleep(90000);
console.log(`[verify] === ${choice} pkg install + curl ===\n${out.join("")}`);

console.log("[verify] done");
vm.stop();
process.exit(0);
