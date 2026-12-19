// SPDX-License-Identifier: MIT
// Minimal static file server with Range support (for the smoke test).
import http from "node:http";
import { createReadStream, statSync } from "node:fs";
import { join, normalize } from "node:path";

const ROOT = process.argv[2] ?? process.cwd();
const PORT = Number(process.argv[3] ?? 8125);

const MIME = { ".mjs": "text/javascript", ".js": "text/javascript", ".wasm": "application/wasm", ".erofs": "application/octet-stream", ".html": "text/html", ".json": "application/json" };

http.createServer((req, res) => {
  try {
    const path = normalize(decodeURIComponent(req.url.split("?")[0])).replace(/^(\.\.[/\\])+/, "");
    const file = join(ROOT, path);
    if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
    const st = statSync(file);
    if (!st.isFile()) { res.writeHead(404); return res.end("not a file"); }
    const type = MIME[join(file, ".").split(".").pop().toLowerCase()] ?? "application/octet-stream";
    const range = req.headers.range;
    if (range) {
      const m = /^bytes=(\d*)-(\d*)$/.exec(range);
      if (!m) { res.writeHead(416); return res.end(); }
      let start = m[1] === "" ? 0 : Number(m[1]);
      let end = m[2] === "" ? st.size - 1 : Number(m[2]);
      if (m[1] === "" && m[2] !== "") { start = st.size - Number(m[2]); end = st.size - 1; } // suffix range
      if (start > end || start >= st.size) { res.writeHead(416, { "Content-Range": `bytes */${st.size}` }); return res.end(); }
      res.writeHead(206, { "Content-Type": type, "Content-Length": end - start + 1, "Content-Range": `bytes ${start}-${end}/${st.size}`, "Accept-Ranges": "bytes" });
      return createReadStream(file, { start, end }).pipe(res);
    }
    res.writeHead(200, { "Content-Type": type, "Content-Length": st.size, "Accept-Ranges": "bytes" });
    createReadStream(file).pipe(res);
  } catch (e) {
    res.writeHead(404);
    res.end(String(e?.message ?? e));
  }
}).listen(PORT, "127.0.0.1", () => console.log(`[filesrv] ${ROOT} on :${PORT} (Range OK)`));
