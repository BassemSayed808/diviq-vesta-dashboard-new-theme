import { parseIcal, validateURL, type Property, type Booking, type Status } from "../../../../lib/calendar";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  try {
    const body = (await req.json()) as { properties?: Property[] };
    const properties = Array.isArray(body.properties) ? body.properties : [];

    const calendar: Record<string, Status> = {};
    const imported: Booking[] = [];

    await Promise.all(
      properties
        .filter((p) => p.ical?.trim())
        .map(async (p) => {
          const now = Date.now();
          try {
            const url = validateURL(p.ical.trim());
            const resp = await fetch(url, {
              headers: {
                "User-Agent":
                  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
                Accept: "text/calendar, text/plain, */*",
              },
              redirect: "follow",
              cache: "no-store",
            });
            if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
            const text = await resp.text();
            const events = parseIcal(text, p);
            imported.push(...events);
            calendar[p.id] = {
              lastAttempt: now,
              lastSuccess: now,
              error: "",
              count: events.length,
            };
          } catch (err) {
            calendar[p.id] = {
              lastAttempt: now,
              lastSuccess: 0,
              error: err instanceof Error ? err.message : "Sync failed",
              count: 0,
            };
          }
        })
    );

    return Response.json(
      { ok: true, calendar, imported },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    return Response.json(
      { ok: false, error: err instanceof Error ? err.message : "Sync failed" },
      { status: 500 }
    );
  }
}
