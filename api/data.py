import json
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler
from pathlib import Path

ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_JSON = ROOT_DIR / "vesta_apartments.json"


class handler(BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        rows = []
        if DATA_JSON.is_file():
            try:
                rows = json.loads(DATA_JSON.read_text(encoding="utf-8"))
            except Exception:
                rows = []

        body = json.dumps({"ok": True, "count": len(rows), "rows": rows}, ensure_ascii=False).encode("utf-8")
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)
