"""Answers every request with the traceparent headers it carried."""
import json, sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer


class H(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, *a): pass

    def do_GET(self):
        self.rfile.read(int(self.headers.get("Content-Length") or 0))
        t = self.headers.get_all("traceparent") or []
        out = json.dumps({"traceparent": t[0] if t else "", "traceparent_count": sum(len(x.split(",")) for x in t)}).encode()
        if self.path.startswith("/ouo"): out = b"{}"
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(out)))
        self.end_headers()
        self.wfile.write(out)

    do_POST = do_GET


ThreadingHTTPServer(("127.0.0.1", int(sys.argv[1])), H).serve_forever()
