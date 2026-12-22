#!/usr/bin/env python3
"""
Lightweight web server for the Vesta Hospitality Price Intelligence Dashboard.

Serves dashboard.html and exposes:
  - GET  /api/data   -> returns cached vesta_apartments.json
  - POST /api/scrape -> fetches live prices from Vesta Hospitality in real time

Uses only Python's standard library (zero pip install required).
"""

import json
import os
import threading
from datetime import date, datetime, timedelta, timezone
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import urlparse

from fetch_vesta_prices import (
    LOCATION_MAP,
    fetch_vesta_apartments,
    save_outputs,
)

BASE_DIR = Path(__file__).resolve().parent
DATA_JSON = BASE_DIR / "vesta_apartments.json"
WRITE_LOCK = threading.Lock()

STATIC_MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "application/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".csv": "text/csv; charset=utf-8",
}


class DashboardHandler(BaseHTTPRequestHandler):
    def log_message(self, format: str, *args) -> None:
        print(f"[{self.log_date_time_string()}] {format % args}")

    def _send_json(self, status: int, payload: object) -> None:
        body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(body)

    def _send_file(self, path: Path) -> None:
        if not path.is_file():
            self.send_error(HTTPStatus.NOT_FOUND, "File not found")
            return
        data = path.read_bytes()
        mime = STATIC_MIME.get(path.suffix.lower(), "application/octet-stream")
        self.send_response(HTTPStatus.OK)
        self.send_header("Content-Type", mime)
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self) -> None:
        path = urlparse(self.path).path

        if path in ("/", "/index.html", "/dashboard.html"):
            self._send_file(BASE_DIR / "dashboard.html")
            return

        if path == "/api/data":
            if DATA_JSON.is_file():
                try:
                    rows = json.loads(DATA_JSON.read_text(encoding="utf-8"))
                except Exception:
                    rows = []
            else:
                rows = []
            self._send_json(HTTPStatus.OK, {"ok": True, "count": len(rows), "rows": rows})
            return

        if path == "/api/health":
            self._send_json(HTTPStatus.OK, {"ok": True})
            return

        if path in ("/vesta_data.js", "/vesta_apartments.json", "/vesta_apartments.csv"):
            self._send_file(BASE_DIR / path.lstrip("/"))
            return

        self.send_error(HTTPStatus.NOT_FOUND, "Not found")

    def do_POST(self) -> None:
        path = urlparse(self.path).path
        if path != "/api/scrape":
            self.send_error(HTTPStatus.NOT_FOUND, "Not found")
            return

        try:
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length) if length > 0 else b"{}"
            payload = json.loads(raw.decode("utf-8") or "{}")
        except Exception:
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Invalid JSON body."})
            return

        default_from = (date.today() + timedelta(days=1)).isoformat()
        default_to = (date.today() + timedelta(days=4)).isoformat()

        from_date = str(payload.get("from_date") or default_from).strip()
        to_date = str(payload.get("to_date") or default_to).strip()
        location = str(payload.get("location") or "all").strip().lower()
        include_unavailable = bool(payload.get("include_unavailable", False))

        try:
            guests = max(1, min(20, int(payload.get("guests") or 2)))
        except (ValueError, TypeError):
            self._send_json(HTTPStatus.BAD_REQUEST, {"ok": False, "error": "Invalid guests count."})
            return

        try:
            d1 = datetime.strptime(from_date, "%Y-%m-%d").date()
            d2 = datetime.strptime(to_date, "%Y-%m-%d").date()
        except ValueError:
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {"ok": False, "error": "from_date and to_date must be YYYY-MM-DD."},
            )
            return

        if d2 <= d1:
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {"ok": False, "error": "Check-out date must be after check-in date."},
            )
            return

        if location == "all":
            locations = list(LOCATION_MAP.keys())
        elif location in LOCATION_MAP:
            locations = [location]
        else:
            self._send_json(
                HTTPStatus.BAD_REQUEST,
                {"ok": False, "error": f"Unknown location: {location}"},
            )
            return

        try:
            rows = fetch_vesta_apartments(
                from_date=from_date,
                to_date=to_date,
                guests=guests,
                locations=locations,
                include_unavailable=include_unavailable,
            )
            with WRITE_LOCK:
                save_outputs(rows, str(BASE_DIR / "vesta_apartments"))
        except Exception as exc:
            self._send_json(
                HTTPStatus.BAD_GATEWAY,
                {"ok": False, "error": f"Failed to fetch from Vesta Hospitality: {exc}"},
            )
            return

        self._send_json(
            HTTPStatus.OK,
            {
                "ok": True,
                "scraped_at": datetime.now(timezone.utc).isoformat(),
                "count": len(rows),
                "rows": rows,
            },
        )


def main() -> None:
    host = "0.0.0.0"
    port = int(os.environ.get("PORT", "8000"))
    server = ThreadingHTTPServer((host, port), DashboardHandler)
    print(f"DIVIQ Vesta Dashboard running on http://127.0.0.1:{port}/ (listening on {host}:{port})")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nShutting down server...")
        server.server_close()


if __name__ == "__main__":
    main()
