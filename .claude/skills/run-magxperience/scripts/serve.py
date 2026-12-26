# Static server for MagXperience that sends the same cross-origin isolation headers the app's
# service worker adds on GitHub Pages, so the read-aloud voice runs multi-threaded locally too.
# MAGX_COEP=require-corp tests what Safari gets; MAGX_COEP=off serves without isolation.
import http.server, os, sys
COEP = os.environ.get('MAGX_COEP', 'credentialless')
class H(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, '.mjs': 'text/javascript', '.wasm': 'application/wasm'}
    def end_headers(self):
        if COEP != 'off':
            self.send_header('Cross-Origin-Opener-Policy', 'same-origin')
            self.send_header('Cross-Origin-Embedder-Policy', COEP)
        super().end_headers()
    def log_message(self, *a): pass
port = int(sys.argv[1]) if len(sys.argv) > 1 else 8090
http.server.ThreadingHTTPServer(('127.0.0.1', port), H).serve_forever()
