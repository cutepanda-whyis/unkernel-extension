# SPDX-License-Identifier: MIT
#!/usr/bin/env python3
# Static file server with Range support (python twin of smoke/filesrv.mjs).
# Rationale: node's fs.stat in this sandbox transiently ENOENTs on the big
# freshly-written debian.erofs while same-layer tools (shell/python) see it
# steadily, so the distro server is python, not node.
import http.server, os, re, sys, socketserver

ROOT = sys.argv[1] if len(sys.argv) > 1 else os.getcwd()
PORT = int(sys.argv[2]) if len(sys.argv) > 2 else 8125
MIME = {".mjs": "text/javascript", ".js": "text/javascript", ".wasm": "application/wasm",
        ".erofs": "application/octet-stream", ".html": "text/html", ".json": "application/json"}

class H(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"
    def log_message(self, *a): print("[filesrv.py]", self.command, self.path, self.headers.get("Range"), flush=True)
    def _serve(self, body=False):
        path = os.path.normpath(self.path.split("?")[0]).lstrip("/")
        f = os.path.join(ROOT, path)
        if not f.startswith(ROOT) or not os.path.isfile(f):
            self.send_error(404, "not a file")
            return
        size = os.path.getsize(f)
        ctype = MIME.get(os.path.splitext(f)[1].lower(), "application/octet-stream")
        rng = self.headers.get("Range")
        if rng and not body:
            m = re.match(r"bytes=(\d*)-(\d*)$", rng)
            if not m:
                self.send_error(416); return
            start = int(m.group(1)) if m.group(1) else max(0, size - int(m.group(2)))
            end = int(m.group(2)) if m.group(1) and m.group(2) else size - 1
            if m.group(1) == "" and m.group(2) != "":
                start = size - int(m.group(2)); end = size - 1
            if start > end or start >= size:
                self.send_response(416); self.send_header("Content-Range", f"bytes */{size}"); self.end_headers(); return
            self.send_response(206)
            self.send_header("Content-Type", ctype)
            self.send_header("Content-Length", str(end - start + 1))
            self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
            self.send_header("Accept-Ranges", "bytes")
            self.end_headers()
            with open(f, "rb") as fh:
                fh.seek(start)
                remaining = end - start + 1
                while remaining > 0:
                    chunk = fh.read(min(1 << 20, remaining))
                    if not chunk: break
                    self.wfile.write(chunk); remaining -= len(chunk)
            return
        self.send_response(200)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(size))
        self.send_header("Accept-Ranges", "bytes")
        self.end_headers()
        with open(f, "rb") as fh:
            while True:
                chunk = fh.read(1 << 20)
                if not chunk: break
                self.wfile.write(chunk)
    def do_GET(self): self._serve()
    def do_HEAD(self): self._serve(body=True)

class TS(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True

if __name__ == "__main__":
    print(f"[filesrv.py] serving {ROOT} on :{PORT}", flush=True)
    TS(("127.0.0.1", PORT), H).serve_forever()
