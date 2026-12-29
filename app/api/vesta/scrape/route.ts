import crypto from "node:crypto";

export const dynamic = "force-dynamic";

const BASE_URL = "https://vesta-hospitality.com";
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const LOCATION_MAP: Record<string, { cookie: string; label: string }> = {
  cairo: { cookie: "cairo", label: "Cairo" },
  "el-gouna": { cookie: "el-gouna", label: "El Gouna" },
  "soma-bay": { cookie: "soma-bay", label: "Soma Bay" },
  dubai: { cookie: "the-city", label: "Dubai" },
};

export interface VestaRow {
  id: number;
  sku: string;
  name: string;
  destination: string;
  area: string;
  bedrooms: string;
  available: boolean;
  price_per_night: number | null;
  total_price: number | null;
  currency: string;
  from_date: string;
  to_date: string;
  nights: number;
  guests: number;
  url: string;
}

function prettifySlug(slug: string): string {
  return slug
    .split("-")
    .filter(Boolean)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join(" ");
}

function decodeHtml(str: string): string {
  return str
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&#8211;/g, "–")
    .replace(/&#8212;/g, "—")
    .trim();
}

function parseClassList(classList: unknown): {
  destination: string;
  area: string;
  bedrooms: string;
} {
  const classes: string[] = Array.isArray(classList)
    ? classList.map(String)
    : classList && typeof classList === "object"
      ? Object.values(classList as Record<string, string>).map(String)
      : [];

  let destination = "";
  let area = "";
  let bedrooms = "";

  for (const cls of classes) {
    if (cls.startsWith("residences-") && !destination) {
      const slug = cls.slice("residences-".length);
      destination = slug === "the-city" ? "Dubai" : prettifySlug(slug);
    } else if (cls.startsWith("location-") && !area) {
      area = prettifySlug(cls.slice("location-".length));
    } else if (cls.startsWith("types-") && !bedrooms) {
      bedrooms = prettifySlug(cls.slice("types-".length));
    }
  }
  return { destination, area, bedrooms };
}

function extractBedroomsFallback(name: string): string {
  const m = /\b(\d+)\s*BR\b/i.exec(name);
  if (m) {
    const n = Number(m[1]);
    return n === 1 ? "1 Bedroom" : `${n} Bedrooms`;
  }
  if (/\bstudio\b/i.test(name)) return "Studio";
  return "";
}

async function fetchJsonPaginated<T>(
  urlTemplate: string,
  cookieHeader: string
): Promise<T[]> {
  const items: T[] = [];
  let page = 1;
  while (true) {
    const url = urlTemplate.replace("{page}", String(page));
    const resp = await fetch(url, {
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "application/json",
        Cookie: cookieHeader,
      },
      cache: "no-store",
    });
    if (resp.status === 400 && page > 1) break;
    if (!resp.ok) throw new Error(`Vesta API HTTP ${resp.status}`);
    const totalPages = Number(resp.headers.get("X-WP-TotalPages") || "1");
    const data = (await resp.json()) as T[];
    if (!Array.isArray(data) || data.length === 0) break;
    items.push(...data);
    if (page >= totalPages) break;
    page += 1;
  }
  return items;
}

function normalizePropKey(name: string): string {
  return decodeHtml(name)
    .toLowerCase()
    .replace(/^vesta\s*[-–—|]?\s*/i, "")
    .replace(/[^a-z0-9\u0600-\u06FF]+/g, " ")
    .trim();
}

function addDaysIso(d: string, n: number): string {
  return new Date(Date.parse(d) + n * 86400000).toISOString().slice(0, 10);
}

async function scrapeDayPricesLite(
  fromDate: string,
  guests: number,
  nights = 1
): Promise<Record<string, number>> {
  const toDate = addDaysIso(fromDate, nights);
  const pricingKey = `guest_${crypto.randomBytes(16).toString("hex")}`;

  // Sync all 4 destinations in parallel for this pricingKey
  await Promise.all(
    Object.values(LOCATION_MAP).map(async ({ cookie }) => {
      const syncCookies = [
        `wc_guest_pricing_key=${pricingKey}`,
        `from_date=${fromDate}`,
        `to_date=${toDate}`,
        `g_guests=${guests}`,
        `location=${cookie}`,
      ].join("; ");
      const shopResp = await fetch(`${BASE_URL}/shop/`, {
        headers: {
          "User-Agent": USER_AGENT,
          Accept: "text/html",
          Cookie: syncCookies,
        },
        cache: "no-store",
      });
      await shopResp.text();
    })
  );

  const baseCookies = [
    `wc_guest_pricing_key=${pricingKey}`,
    `from_date=${fromDate}`,
    `to_date=${toDate}`,
    `g_guests=${guests}`,
  ].join("; ");

  const wcProducts = await fetchJsonPaginated<{
    id: number;
    name?: string;
    prices?: { price?: string | number };
  }>(`${BASE_URL}/wp-json/wc/store/v1/products?per_page=100&page={page}`, baseCookies);

  const byProp: Record<string, number> = {};
  for (const prod of wcProducts) {
    const price = Number(prod.prices?.price || 0) || 0;
    if (price > 0 && prod.name) {
      const key = normalizePropKey(prod.name);
      if (key) {
        byProp[key] = nights === 2 ? Math.round(price * 2 * 100) / 100 : price;
      }
    }
  }
  return byProp;
}

export async function POST(req: Request) {
  try {
    const body = (await req.json().catch(() => ({}))) as {
      from_date?: string;
      to_date?: string;
      guests?: number;
      location?: string;
      include_unavailable?: boolean;
      batch_dates?: string[];
      lite?: boolean;
    };

    // Batch lite mode for 365-day pricing calendar
    if (Array.isArray(body.batch_dates) && body.batch_dates.length > 0) {
      const validDates = body.batch_dates
        .map((d) => String(d).trim())
        .filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
        .slice(0, 7);
      if (validDates.length === 0) {
        return Response.json(
          { ok: false, error: "No valid YYYY-MM-DD dates in batch_dates." },
          { status: 400 }
        );
      }
      const guests = Math.max(1, Math.min(20, Number(body.guests || 2)));
      const byDate: Record<string, Record<string, number>> = {};
      const min2ByDate: Record<string, Record<string, number>> = {};

      // Run up to 2 dates concurrently (each date checks 1-night + 2-night fallback)
      const concurrency = 2;
      for (let i = 0; i < validDates.length; i += concurrency) {
        const chunk = validDates.slice(i, i + concurrency);
        const results = await Promise.all(
          chunk.map(async (d) => {
            const [prices1N, prices2N] = await Promise.all([
              scrapeDayPricesLite(d, guests, 1),
              scrapeDayPricesLite(d, guests, 2),
            ]);
            const min2Only: Record<string, number> = {};
            for (const [k, total2N] of Object.entries(prices2N)) {
              if (!prices1N[k]) {
                min2Only[k] = total2N;
              }
            }
            return { date: d, prices: prices1N, min2Prices: min2Only };
          })
        );
        for (const res of results) {
          byDate[res.date] = res.prices;
          min2ByDate[res.date] = res.min2Prices;
        }
      }

      return Response.json(
        {
          ok: true,
          scraped_at: new Date().toISOString(),
          dates: validDates,
          byDate,
          min2ByDate,
        },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    const tomorrow = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
    const plus3 = new Date(Date.now() + 4 * 86400000).toISOString().slice(0, 10);

    const fromDate = (body.from_date || tomorrow).trim();
    const toDate = (body.to_date || plus3).trim();
    const guests = Math.max(1, Math.min(20, Number(body.guests || 2)));
    const location = (body.location || "all").trim().toLowerCase();
    const includeUnavailable = Boolean(body.include_unavailable);

    if (!/^\d{4}-\d{2}-\d{2}$/.test(fromDate) || !/^\d{4}-\d{2}-\d{2}$/.test(toDate)) {
      return Response.json(
        { ok: false, error: "from_date and to_date must be YYYY-MM-DD." },
        { status: 400 }
      );
    }
    if (toDate <= fromDate) {
      return Response.json(
        { ok: false, error: "Check-out date must be after check-in date." },
        { status: 400 }
      );
    }

    const locations =
      location === "all"
        ? Object.keys(LOCATION_MAP)
        : LOCATION_MAP[location]
          ? [location]
          : null;

    if (!locations) {
      return Response.json(
        { ok: false, error: `Unknown location: ${location}` },
        { status: 400 }
      );
    }

    const pricingKey = `guest_${crypto.randomBytes(16).toString("hex")}`;

    // Trigger server-side live pricing sync per requested location
    for (const locKey of locations) {
      const { cookie } = LOCATION_MAP[locKey];
      const syncCookies = [
        `wc_guest_pricing_key=${pricingKey}`,
        `from_date=${fromDate}`,
        `to_date=${toDate}`,
        `g_guests=${guests}`,
        `location=${cookie}`,
      ].join("; ");

      const shopResp = await fetch(`${BASE_URL}/shop/`, {
        headers: {
          "User-Agent": USER_AGENT,
          Accept: "text/html",
          Cookie: syncCookies,
        },
        cache: "no-store",
      });
      await shopResp.text();
    }

    const baseCookies = [
      `wc_guest_pricing_key=${pricingKey}`,
      `from_date=${fromDate}`,
      `to_date=${toDate}`,
      `g_guests=${guests}`,
    ].join("; ");

    const [wcProducts, wpProducts] = await Promise.all([
      fetchJsonPaginated<{
        id: number;
        sku?: string;
        name?: string;
        permalink?: string;
        prices?: { price?: string | number; currency_code?: string };
      }>(`${BASE_URL}/wp-json/wc/store/v1/products?per_page=100&page={page}`, baseCookies),
      fetchJsonPaginated<{ id: number; class_list?: unknown }>(
        `${BASE_URL}/wp-json/wp/v2/product?per_page=100&page={page}&_fields=id,class_list`,
        baseCookies
      ),
    ]);

    const metaById = new Map<
      number,
      { destination: string; area: string; bedrooms: string }
    >();
    for (const p of wpProducts) {
      metaById.set(p.id, parseClassList(p.class_list));
    }

    const nights = Math.max(
      1,
      Math.round((Date.parse(toDate) - Date.parse(fromDate)) / 86400000)
    );
    const allowedDestinations = new Set(
      locations.map((k) => LOCATION_MAP[k].label.toLowerCase())
    );

    const rows: VestaRow[] = [];
    for (const prod of wcProducts) {
      const name = decodeHtml(prod.name || "");
      const pricePerNight = Number(prod.prices?.price || 0) || 0;
      const meta = metaById.get(prod.id) || {
        destination: "",
        area: "",
        bedrooms: "",
      };
      const destination = meta.destination;
      const area = meta.area;
      const bedrooms = meta.bedrooms || extractBedroomsFallback(name);

      if (destination && !allowedDestinations.has(destination.toLowerCase())) {
        continue;
      }

      const available = pricePerNight > 0;
      if (!available && !includeUnavailable) continue;

      rows.push({
        id: prod.id,
        sku: prod.sku || "",
        name,
        destination,
        area,
        bedrooms,
        available,
        price_per_night: available ? pricePerNight : null,
        total_price: available ? Math.round(pricePerNight * nights * 100) / 100 : null,
        currency: prod.prices?.currency_code || "USD",
        from_date: fromDate,
        to_date: toDate,
        nights,
        guests,
        url: prod.permalink || "",
      });
    }

    rows.sort((a, b) => {
      const da = a.destination || "ZZZ";
      const db = b.destination || "ZZZ";
      if (da !== db) return da.localeCompare(db);
      if (a.available !== b.available) return a.available ? -1 : 1;
      const pa = a.price_per_night ?? Infinity;
      const pb = b.price_per_night ?? Infinity;
      if (pa !== pb) return pa - pb;
      return a.name.localeCompare(b.name);
    });

    return Response.json(
      {
        ok: true,
        scraped_at: new Date().toISOString(),
        count: rows.length,
        rows,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    return Response.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : "Failed to fetch Vesta prices",
      },
      { status: 502 }
    );
  }
}
