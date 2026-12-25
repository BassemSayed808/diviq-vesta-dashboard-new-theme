import { type Data, defaultPaymentSettings } from "../../../../../lib/calendar";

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
    return {
      properties: [],
      bookings: [],
      revision: 0,
      calendar: {},
      paymentSettings: defaultPaymentSettings(),
      ledger: [],
    };
  }
  return JSON.parse(json.result) as Data;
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

export async function GET(
  _req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const cfg = getRedisConfig();
  if (!cfg) {
    return Response.json(
      { error: "Cloud storage not configured" },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }
  try {
    const data = await redisGet(cfg);
    const booking = data.bookings.find((b) => b.id === id);
    if (!booking) {
      return Response.json({ error: "Reservation not found" }, { status: 404 });
    }
    const property = data.properties.find((p) => p.id === booking.property) || null;
    const paymentSettings = data.paymentSettings || defaultPaymentSettings();
    return Response.json(
      { booking, property, paymentSettings },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "Failed to load reservation" },
      { status: 502, headers: { "Cache-Control": "no-store" } }
    );
  }
}

export async function PATCH(
  req: Request,
  context: { params: Promise<{ id: string }> }
) {
  const { id } = await context.params;
  const cfg = getRedisConfig();
  if (!cfg) {
    return Response.json(
      { error: "Cloud storage not configured" },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }
  try {
    const body = (await req.json()) as Record<string, unknown>;
    const data = await redisGet(cfg);
    const idx = data.bookings.findIndex((b) => b.id === id);
    if (idx < 0) {
      return Response.json({ error: "Reservation not found" }, { status: 404 });
    }

    const current = data.bookings[idx];
    const updated = { ...current };

    if (typeof body.guestPhone === "string") updated.guestPhone = body.guestPhone.slice(0, 60);
    if (typeof body.guestEmail === "string") updated.guestEmail = body.guestEmail.slice(0, 120);
    if (typeof body.guestIdNumber === "string") updated.guestIdNumber = body.guestIdNumber.slice(0, 80);
    if (typeof body.regSignerName === "string") updated.regSignerName = body.regSignerName.slice(0, 120);
    if (typeof body.regSignature === "string" && body.regSignature.startsWith("data:image/")) {
      updated.regSignature = body.regSignature.slice(0, 250000);
      updated.regSignedAt = new Date().toISOString();
    }
    if (typeof body.paymentReceipt === "string" && body.paymentReceipt.startsWith("data:image/")) {
      updated.paymentReceipt = body.paymentReceipt.slice(0, 350000);
      updated.paymentSubmittedAt = new Date().toISOString();
      if (updated.paymentStatus !== "paid") {
        updated.paymentStatus = "pending_verification";
      }
    }
    if (typeof body.paymentRef === "string") {
      updated.paymentRef = body.paymentRef.slice(0, 120);
    }

    const nextBookings = [...data.bookings];
    nextBookings[idx] = updated;
    const nextData: Data = {
      ...data,
      bookings: nextBookings,
      revision: (data.revision || 0) + 1,
    };
    await redisSet(cfg, nextData);
    return Response.json(
      { booking: updated },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    return Response.json(
      { error: err instanceof Error ? err.message : "Unable to update reservation" },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
