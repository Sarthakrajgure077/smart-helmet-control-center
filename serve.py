#!/usr/bin/env python3
"""Tiny zero-dependency local web server for the Smart Helmet Control Center.

Usage:
    python3 serve.py            # http://localhost:8080
    python3 serve.py 5500       # choose another port
    python3 serve.py 8080 0.0.0.0   # also reachable from your phone on the LAN

Why not just double-click index.html?
  * localStorage (thresholds) is reliable per-origin when served over http.
  * The dashboard polls the ESP32 at http://192.168.4.1/telemetry and connects to
    ws://192.168.4.1:81/. Browsers block such plain-HTTP/WS calls from an HTTPS
    page (mixed content), so serving from http://localhost avoids that problem.
  * No caching, so a page refresh always picks up your latest edits.
"""

import http.server
import os
import socketserver
import sys


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".css": "text/css",
        ".html": "text/html",
        ".json": "application/json",
        ".svg": "image/svg+xml",
    }

    def end_headers(self):
        # Never let the browser serve a stale dashboard during development.
        self.send_header("Cache-Control", "no-store, must-revalidate")
        super().end_headers()

    def log_message(self, fmt, *args):  # quieter console
        sys.stderr.write("  %s - %s\n" % (self.address_string(), fmt % args))


class Server(socketserver.ThreadingTCPServer):
    allow_reuse_address = True
    daemon_threads = True


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8080
    host = sys.argv[2] if len(sys.argv) > 2 else "127.0.0.1"

    root = os.path.dirname(os.path.abspath(__file__))
    os.chdir(root)

    with Server((host, port), Handler) as httpd:
        shown = "localhost" if host in ("127.0.0.1", "0.0.0.0") else host
        print("Smart Helmet Control Center is running:")
        print("  http://%s:%d/" % (shown, port))
        if host == "0.0.0.0":
            print("  (LAN access enabled - use your machine's IP from a phone)")
        print("Serving %s" % root)
        print("Press Ctrl+C to stop.\n")
        try:
            httpd.serve_forever()
        except KeyboardInterrupt:
            print("\nStopped.")


if __name__ == "__main__":
    main()
