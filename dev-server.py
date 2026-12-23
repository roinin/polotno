"""Запуск на своём компьютере: python dev-server.py, затем открыть http://localhost:5188"""
import functools, os
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

class H(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, ".js": "text/javascript", ".webmanifest": "application/manifest+json"}
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

root = os.path.dirname(os.path.abspath(__file__))
ThreadingHTTPServer(("127.0.0.1", 5188), functools.partial(H, directory=root)).serve_forever()
