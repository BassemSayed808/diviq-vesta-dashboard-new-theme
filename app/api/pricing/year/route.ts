export const dynamic = "force-dynamic";

const YEAR_PRICING_KEY = "diviq:vesta:year-pricing";

export interface YearPricingCache {
  updatedAt: string;
  prices: Record<string, Record<string, number>>;
  min2Prices: Record<string, Record<string, number>>;
  dayUpdatedAt: Record<string, string>;
}

function emptyCache(): YearPricingCache {
  return {
    updatedAt: "",
    prices: {},
    min2Prices: {},
    dayUpdatedAt: {},
  };
}

function mergePricePatch(
  target: Record<string, Record<string, number>>,
  patch: Record<string, Record<string, number>> | undefined
) {
  if (!patch || typeof patch !== "object") return;
  for (const [propKey, dateMap] of Object.entries(patch)) {
    if (!dateMap || typeof dateMap !== "object") continue;
    if (!target[propKey]) target[propKey] = {};
    for (const [dateStr, price] of Object.entries(dateMap)) {
      if (
        /^\d{4}-\d{2}-\d{2}$/.test(dateStr) &&
        typeof price === "number" &&
        Number.isFinite(price) &&
        price > 0
      ) {
        target[propKey][dateStr] = price;
      }
    }
  }
}

function pruneOldPrices(
  target: Record<string, Record<string, number>>,
  cutoff: string
) {
  for (const propKey of Object.keys(target)) {
    const map = target[propKey];
    for (const d of Object.keys(map)) {
      if (d < cutoff) delete map[d];
    }
    if (Object.keys(map).length === 0) delete target[propKey];
  }
}

function getRedisConfig(): { url: string; token: string } | null {
  const url =
    process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || "";
  const token =
    process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || "";
  if (!url || !token) return null;
  return { url: url.replace(/\/+$/, ""), token };
}

async function redisGetCache(cfg: {
  url: string;
  token: string;
}): Promise<YearPricingCache> {
  const resp = await fetch(
    `${cfg.url}/get/${encodeURIComponent(YEAR_PRICING_KEY)}`,
    {
      headers: { Authorization: `Bearer ${cfg.token}` },
      cache: "no-store",
    }
  );
  if (!resp.ok) {
    throw new Error(`Redis GET failed: HTTP ${resp.status}`);
  }
  const json = (await resp.json()) as { result?: string | null };
  if (!json.result) return emptyCache();
  try {
    const parsed = JSON.parse(json.result) as Partial<YearPricingCache>;
    return {
      updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : "",
      prices:
        parsed.prices && typeof parsed.prices === "object" ? parsed.prices : {},
      min2Prices:
        parsed.min2Prices && typeof parsed.min2Prices === "object"
          ? parsed.min2Prices
          : {},
      dayUpdatedAt:
        parsed.dayUpdatedAt && typeof parsed.dayUpdatedAt === "object"
          ? parsed.dayUpdatedAt
          : {},
    };
  } catch {
    return emptyCache();
  }
}

async function redisSetCache(
  cfg: { url: string; token: string },
  cache: YearPricingCache
): Promise<void> {
  const resp = await fetch(
    `${cfg.url}/set/${encodeURIComponent(YEAR_PRICING_KEY)}`,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cfg.token}`,
        "Content-Type": "text/plain; charset=utf-8",
      },
      body: JSON.stringify(cache),
      cache: "no-store",
    }
  );
  if (!resp.ok) {
    throw new Error(`Redis SET failed: HTTP ${resp.status}`);
  }
}

export async function GET() {
  const cfg = getRedisConfig();
  if (!cfg) {
    return Response.json(
      { ok: true, cache: emptyCache(), cloud: false },
      { headers: { "Cache-Control": "no-store" } }
    );
  }
  try {
    const cache = await redisGetCache(cfg);
    return Response.json(
      { ok: true, cache, cloud: true },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    return Response.json(
      {
        ok: false,
        error:
          err instanceof Error ? err.message : "Failed to load year pricing",
      },
      { status: 502, headers: { "Cache-Control": "no-store" } }
    );
  }
}

export async function PUT(req: Request) {
  const cfg = getRedisConfig();
  if (!cfg) {
    return Response.json(
      { ok: false, error: "Cloud storage not configured" },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }
  try {
    const body = (await req.json()) as {
      pricesPatch?: Record<string, Record<string, number>>;
      min2PricesPatch?: Record<string, Record<string, number>>;
      dates?: string[];
    };
    const patch = body?.pricesPatch;
    if (!patch || typeof patch !== "object") {
      return Response.json(
        { ok: false, error: "pricesPatch is required" },
        { status: 400 }
      );
    }

    const current = await redisGetCache(cfg);
    const nowIso = new Date().toISOString();

    mergePricePatch(current.prices, patch);
    mergePricePatch(current.min2Prices, body?.min2PricesPatch);

    if (Array.isArray(body.dates)) {
      for (const d of body.dates) {
        if (/^\d{4}-\d{2}-\d{2}$/.test(d)) {
          current.dayUpdatedAt[d] = nowIso;
        }
      }
    }

    // Prune dates older than yesterday to keep cache compact over time
    const cutoff = new Date(Date.now() - 2 * 86400000).toISOString().slice(0, 10);
    pruneOldPrices(current.prices, cutoff);
    pruneOldPrices(current.min2Prices, cutoff);
    for (const d of Object.keys(current.dayUpdatedAt)) {
      if (d < cutoff) delete current.dayUpdatedAt[d];
    }

    current.updatedAt = nowIso;
    await redisSetCache(cfg, current);

    return Response.json(
      { ok: true, updatedAt: nowIso },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    return Response.json(
      {
        ok: false,
        error:
          err instanceof Error ? err.message : "Failed to save year pricing",
      },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
