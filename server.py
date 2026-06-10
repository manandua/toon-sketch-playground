#!/usr/bin/env python3
"""Static server with no-cache headers, so edited ES modules are always picked
up on a plain refresh (python -m http.server lets browsers cache them stale)."""
import functools
import http.server
import os
import socketserver
import sys

PORT = int(sys.argv[1]) if len(sys.argv) > 1 else 8742
ROOT = os.path.dirname(os.path.abspath(__file__))


class NoCacheHandler(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'no-cache, must-revalidate')
        super().end_headers()


socketserver.TCPServer.allow_reuse_address = True
handler = functools.partial(NoCacheHandler, directory=ROOT)
with socketserver.TCPServer(('', PORT), handler) as httpd:
    print(f'serving {ROOT} on http://localhost:{PORT} (no-cache)')
    httpd.serve_forever()
