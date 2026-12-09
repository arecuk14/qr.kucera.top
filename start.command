#!/bin/bash
# Dvojklik = spustí web lokálně na http://localhost:5173 (zavřením okna Terminálu se vypne).
cd "$(dirname "$0")/web" || exit 1
PORT=5173
echo "QR modely běží na http://localhost:$PORT  (ukončíš zavřením okna nebo Ctrl+C)"
( sleep 1; open "http://localhost:$PORT" ) &
exec python3 -I - "$PORT" <<'EOF'
import http.server, os, sys
root = os.getcwd()
class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {**http.server.SimpleHTTPRequestHandler.extensions_map, '.wasm': 'application/wasm', '.js': 'text/javascript'}
    def __init__(self, *a, **k):
        super().__init__(*a, directory=root, **k)
    def translate_path(self, path):
        full = super().translate_path(path)
        # adresy typu /v/nazev-dilu obslouží index.html (jako na Cloudflare)
        if path.split('?')[0] != '/' and not os.path.isfile(full):
            return os.path.join(root, 'index.html')
        return full
    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()
http.server.ThreadingHTTPServer(('127.0.0.1', int(sys.argv[1])), Handler).serve_forever()
EOF
