#!/usr/bin/env python3
"""
Fetch live apartment prices from Vesta Hospitality (vesta-hospitality.com).

Uses only Python's standard library (no pip install required).

Examples:
    python fetch_vesta_prices.py
    python fetch_vesta_prices.py --location cairo --from-date 2027-01-10 --to-date 2027-01-13 --guests 2
    python fetch_vesta_prices.py --location all --include-unavailable --output my_vesta_prices
"""

import argparse
import csv
import html
import http.cookiejar
import json
import re
import secrets
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import date, datetime, timedelta
from pathlib import Path

BASE_URL = "https://vesta-hospitality.com"
COOKIE_DOMAIN = "vesta-hospitality.com"
SCRIPT_DIR = Path(__file__).resolve().parent

LOCATION_MAP = {
    "cairo": ("cairo", "Cairo"),
    "el-gouna": ("el-gouna", "El Gouna"),
    "soma-bay": ("soma-bay", "Soma Bay"),
    "dubai": ("the-city", "Dubai"),
}

USER_AGENT = (
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) "
    "AppleWebKit/537.36 (KHTML, like Gecko) "
    "Chrome/131.0.0.0 Safari/537.36"
)


def set_cookie(cj: http.cookiejar.CookieJar, name: str, value: str) -> None:
    cookie = http.cookiejar.Cookie(
        version=0,
        name=name,
        value=value,
        port=None,
        port_specified=False,
        domain=COOKIE_DOMAIN,
        domain_specified=True,
        domain_initial_dot=False,
        path="/",
        path_specified=True,
        secure=True,
        expires=None,
        discard=True,
        comment=None,
        comment_url=None,
        rest={},
        rfc2109=False,
    )
    cj.set_cookie(cookie)


def build_opener() -> tuple[urllib.request.OpenerDirector, http.cookiejar.CookieJar]:
    cj = http.cookiejar.CookieJar()
    opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(cj))
    opener.addheaders = [
        ("User-Agent", USER_AGENT),
        ("Accept", "application/json, text/html;q=0.9,*/*;q=0.8"),
    ]
    return opener, cj


def fetch_json_paginated(opener: urllib.request.OpenerDirector, url_template: str) -> list[dict]:
    items: list[dict] = []
    page = 1
    while True:
        url = url_template.format(page=page)
        try:
            with opener.open(url, timeout=30) as resp:
                data = json.loads(resp.read().decode("utf-8"))
                total_pages = int(resp.headers.get("X-WP-TotalPages", "1"))
        except urllib.error.HTTPError as exc:
            if exc.code == 400 and page > 1:
                break
            raise
        if not data:
            break
        items.extend(data)
        if page >= total_pages:
            break
        page += 1
    return items


def prettify_slug(slug: str) -> str:
    return " ".join(part.capitalize() for part in slug.split("-") if part)


def parse_class_list(class_list) -> dict[str, str]:
    classes = class_list.values() if isinstance(class_list, dict) else (class_list or [])
    destination = ""
    area = ""
    bedrooms = ""

    for cls in classes:
        if cls.startswith("residences-") and not destination:
            slug = cls[len("residences-"):]
            destination = "Dubai" if slug == "the-city" else prettify_slug(slug)
        elif cls.startswith("location-") and not area:
            area = prettify_slug(cls[len("location-"):])
        elif cls.startswith("types-") and not bedrooms:
            bedrooms = prettify_slug(cls[len("types-"):])

    return {
        "destination": destination,
        "area": area,
        "bedrooms": bedrooms,
    }


def extract_bedrooms_fallback(name: str) -> str:
    m = re.search(r"\b(\d+)\s*BR\b", name, re.IGNORECASE)
    if m:
        n = int(m.group(1))
        return f"{n} Bedroom" if n == 1 else f"{n} Bedrooms"
    if re.search(r"\bstudio\b", name, re.IGNORECASE):
        return "Studio"
    return ""


def fetch_vesta_apartments(
    from_date: str,
    to_date: str,
    guests: int,
    locations: list[str],
    include_unavailable: bool = False,
) -> list[dict]:
    opener, cj = build_opener()

    # Pre-set a single guest pricing key so /shop/ caches all fetched prices under this session
    pricing_key = f"guest_{secrets.token_hex(16)}"
    set_cookie(cj, "wc_guest_pricing_key", pricing_key)
    set_cookie(cj, "from_date", from_date)
    set_cookie(cj, "to_date", to_date)
    set_cookie(cj, "g_guests", str(guests))

    # Trigger server-side live pricing sync for each requested destination
    for loc_key in locations:
        cookie_val, label = LOCATION_MAP[loc_key]
        print(f"Syncing live prices for {label} ({from_date} -> {to_date}, {guests} guests)...")
        set_cookie(cj, "location", cookie_val)
        with opener.open(f"{BASE_URL}/shop/", timeout=45) as resp:
            resp.read()

    # Fetch all WooCommerce products with our session's populated prices
    print("Fetching apartment catalog and prices...")
    wc_products = fetch_json_paginated(
        opener, f"{BASE_URL}/wp-json/wc/store/v1/products?per_page=100&page={{page}}"
    )

    # Fetch taxonomy classes (destination, area, bedrooms) from WP REST API
    wp_products = fetch_json_paginated(
        opener, f"{BASE_URL}/wp-json/wp/v2/product?per_page=100&page={{page}}&_fields=id,class_list"
    )
    meta_by_id = {p["id"]: parse_class_list(p.get("class_list")) for p in wp_products}

    d1 = datetime.strptime(from_date, "%Y-%m-%d").date()
    d2 = datetime.strptime(to_date, "%Y-%m-%d").date()
    nights = max((d2 - d1).days, 1)

    allowed_destinations = {LOCATION_MAP[k][1].lower() for k in locations}

    results: list[dict] = []
    for prod in wc_products:
        pid = prod["id"]
        name = html.unescape(prod.get("name", "")).strip()
        prices = prod.get("prices") or {}
        try:
            price_per_night = float(prices.get("price", 0) or 0)
        except (ValueError, TypeError):
            price_per_night = 0.0

        meta = meta_by_id.get(pid, {})
        destination = meta.get("destination", "")
        area = meta.get("area", "")
        bedrooms = meta.get("bedrooms", "") or extract_bedrooms_fallback(name)

        # Filter by requested location(s) if destination metadata is present
        if destination and destination.lower() not in allowed_destinations:
            continue

        available = price_per_night > 0
        if not available and not include_unavailable:
            continue

        results.append(
            {
                "id": pid,
                "sku": prod.get("sku", ""),
                "name": name,
                "destination": destination,
                "area": area,
                "bedrooms": bedrooms,
                "available": available,
                "price_per_night": price_per_night if available else None,
                "total_price": round(price_per_night * nights, 2) if available else None,
                "currency": prices.get("currency_code", "USD"),
                "from_date": from_date,
                "to_date": to_date,
                "nights": nights,
                "guests": guests,
                "url": prod.get("permalink", ""),
            }
        )

    results.sort(
        key=lambda r: (
            r["destination"] or "ZZZ",
            not r["available"],
            r["price_per_night"] if r["price_per_night"] is not None else float("inf"),
            r["name"],
        )
    )
    return results


def save_outputs(rows: list[dict], output_base: str) -> list[Path]:
    out_path = Path(output_base)
    saved: list[Path] = []

    if out_path.suffix.lower() == ".csv":
        csv_path, json_path = out_path, None
    elif out_path.suffix.lower() == ".json":
        csv_path, json_path = None, out_path
    else:
        csv_path = out_path.with_suffix(".csv")
        json_path = out_path.with_suffix(".json")

    if csv_path:
        csv_path.parent.mkdir(parents=True, exist_ok=True)
        fieldnames = [
            "id",
            "sku",
            "name",
            "destination",
            "area",
            "bedrooms",
            "available",
            "price_per_night",
            "total_price",
            "currency",
            "from_date",
            "to_date",
            "nights",
            "guests",
            "url",
        ]
        with csv_path.open("w", newline="", encoding="utf-8-sig") as f:
            writer = csv.DictWriter(f, fieldnames=fieldnames)
            writer.writeheader()
            writer.writerows(rows)
        saved.append(csv_path)

    if json_path:
        json_path.parent.mkdir(parents=True, exist_ok=True)
        with json_path.open("w", encoding="utf-8") as f:
            json.dump(rows, f, indent=2, ensure_ascii=False)
        saved.append(json_path)

        # Also write a JS data file next to the JSON so dashboard.html works over file:// without CORS
        js_path = json_path.parent / "vesta_data.js"
        with js_path.open("w", encoding="utf-8") as f:
            f.write("window.VESTA_DATA = ")
            json.dump(rows, f, ensure_ascii=False)
            f.write(";\n")
        saved.append(js_path)

    return saved


def print_summary(rows: list[dict], limit: int = 20) -> None:
    if not rows:
        print("\nNo apartments found for the selected criteria.")
        return

    available_count = sum(1 for r in rows if r["available"])
    print(f"\nFound {len(rows)} apartments ({available_count} available with live prices):\n")

    header = f"{'Destination':<10} | {'Area':<18} | {'Bedrooms':<14} | {'Nightly':>9} | {'Total':>9} | Name"
    print(header)
    print("-" * len(header))
    for r in rows[:limit]:
        nightly = f"${r['price_per_night']:,.0f}" if r["price_per_night"] is not None else "N/A"
        total = f"${r['total_price']:,.0f}" if r["total_price"] is not None else "N/A"
        print(
            f"{(r['destination'] or '-'):<10} | "
            f"{(r['area'] or '-')[:18]:<18} | "
            f"{(r['bedrooms'] or '-')[:14]:<14} | "
            f"{nightly:>9} | {total:>9} | {r['name']}"
        )
    if len(rows) > limit:
        print(f"... and {len(rows) - limit} more rows in the output file(s).")


def parse_args() -> argparse.Namespace:
    default_from = (date.today() + timedelta(days=1)).isoformat()
    default_to = (date.today() + timedelta(days=4)).isoformat()

    parser = argparse.ArgumentParser(
        description="Fetch live apartment prices from Vesta Hospitality (vesta-hospitality.com)."
    )
    parser.add_argument(
        "--from-date",
        default=default_from,
        help=f"Check-in date in YYYY-MM-DD format (default: {default_from})",
    )
    parser.add_argument(
        "--to-date",
        default=default_to,
        help=f"Check-out date in YYYY-MM-DD format (default: {default_to})",
    )
    parser.add_argument(
        "--guests",
        type=int,
        default=2,
        help="Number of guests (default: 2)",
    )
    parser.add_argument(
        "--location",
        default="all",
        choices=["all", "cairo", "el-gouna", "soma-bay", "dubai"],
        help="Destination to fetch (default: all)",
    )
    parser.add_argument(
        "--include-unavailable",
        action="store_true",
        help="Include apartments that have no price / are unavailable for the selected dates",
    )
    parser.add_argument(
        "--output",
        default=str(SCRIPT_DIR / "vesta_apartments"),
        help="Output file path or base name (default: vesta_apartments in the script directory -> .csv, .json, and vesta_data.js)",
    )
    return parser.parse_args()


def main() -> int:
    args = parse_args()

    try:
        d1 = datetime.strptime(args.from_date, "%Y-%m-%d").date()
        d2 = datetime.strptime(args.to_date, "%Y-%m-%d").date()
    except ValueError:
        print("Error: --from-date and --to-date must be in YYYY-MM-DD format.", file=sys.stderr)
        return 1

    if d2 <= d1:
        print("Error: --to-date must be after --from-date.", file=sys.stderr)
        return 1

    locations = list(LOCATION_MAP.keys()) if args.location == "all" else [args.location]

    try:
        rows = fetch_vesta_apartments(
            from_date=args.from_date,
            to_date=args.to_date,
            guests=args.guests,
            locations=locations,
            include_unavailable=args.include_unavailable,
        )
    except Exception as exc:
        print(f"Error fetching data from Vesta Hospitality: {exc}", file=sys.stderr)
        return 1

    saved = save_outputs(rows, args.output)
    print_summary(rows)
    print("\nSaved:")
    for path in saved:
        print(f"  - {path.resolve()}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
