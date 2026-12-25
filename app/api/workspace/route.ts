import { type Data, defaultPaymentSettings } from "../../../lib/calendar";

export const dynamic = "force-dynamic";

const REDIS_KEY = "diviq:pms:workspace";

function getRedisConfig(): { url: string; token: string } | null {
  const url =
    process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL || "";
  const token =
    process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN || "";
  if (!url || !token) return null;
  return { url: url.replace(/\/+$/, ""), token };
}

async function redisGet(cfg: { url: string; token: string }): Promise<Data> {
  const resp = await fetch(`${cfg.url}/get/${encodeURIComponent(REDIS_KEY)}`, {
    headers: { Authorization: `Bearer ${cfg.token}` },
    cache: "no-store",
  });
  if (!resp.ok) {
    throw new Error(`Redis GET failed: HTTP ${resp.status}`);
  }
  const json = (await resp.json()) as { result?: string | null };
  if (!json.result) {
    return { properties: [], bookings: [], revision: 0, calendar: {}, paymentSettings: defaultPaymentSettings(), ledger: [] };
  }
  const parsed = JSON.parse(json.result) as Data;
  return {
    properties: Array.isArray(parsed.properties) ? parsed.properties : [],
    bookings: Array.isArray(parsed.bookings) ? parsed.bookings : [],
    revision: Number.isInteger(parsed.revision) ? parsed.revision : 0,
    calendar: parsed.calendar || {},
    paymentSettings: parsed.paymentSettings || defaultPaymentSettings(),
    ledger: Array.isArray(parsed.ledger) ? parsed.ledger : [],
  };
}

async function redisSet(
  cfg: { url: string; token: string },
  data: Data
): Promise<void> {
  const resp = await fetch(`${cfg.url}/set/${encodeURIComponent(REDIS_KEY)}`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${cfg.token}`,
      "Content-Type": "text/plain; charset=utf-8",
    },
    body: JSON.stringify(data),
    cache: "no-store",
  });
  if (!resp.ok) {
    throw new Error(`Redis SET failed: HTTP ${resp.status}`);
  }
}

export async function GET() {
  const cfg = getRedisConfig();
  if (!cfg) {
    return Response.json(
      { error: "Cloud storage not configured" },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }
  try {
    const data = await redisGet(cfg);
    return Response.json(data, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "Failed to load workspace" },
      { status: 502, headers: { "Cache-Control": "no-store" } }
    );
  }
}

export async function PUT(req: Request) {
  const cfg = getRedisConfig();
  if (!cfg) {
    return Response.json(
      { error: "Cloud storage not configured" },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }
  try {
    const body = (await req.json()) as Data;
    if (
      !Array.isArray(body.properties) ||
      !Array.isArray(body.bookings) ||
      body.properties.length > 2000 ||
      body.bookings.length > 20000
    ) {
      return Response.json({ error: "Invalid workspace payload" }, { status: 400 });
    }

    const current = await redisGet(cfg);
    if (
      typeof body.revision === "number" &&
      current.revision > 0 &&
      body.revision !== current.revision
    ) {
      return Response.json(
        {
          error: "Data changed on another device. Synced latest changes.",
          latest: current,
        },
        { status: 409, headers: { "Cache-Control": "no-store" } }
      );
    }

    const next: Data = {
      properties: body.properties,
      bookings: body.bookings,
      calendar: body.calendar || current.calendar || {},
      paymentSettings: body.paymentSettings || current.paymentSettings || defaultPaymentSettings(),
      ledger: Array.isArray(body.ledger) ? body.ledger : current.ledger || [],
      revision: (current.revision || 0) + 1,
    };
    await redisSet(cfg, next);
    return Response.json(next, { headers: { "Cache-Control": "no-store" } });
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "Unable to save workspace" },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
