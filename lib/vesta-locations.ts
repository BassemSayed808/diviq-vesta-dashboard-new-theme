import vestaLocationsSeed from "./vesta-locations-seed.json";

const normalizeLocName = (s: string) =>
  s
    .toLowerCase()
    .replace(/^vesta\s*[-–—|]?\s*/i, "")
    .replace(/[^a-z0-9\u0600-\u06FF]+/g, " ")
    .trim();

const tokenLocKey = (s: string) =>
  normalizeLocName(s).split(/\s+/).filter(Boolean).sort().join(" ");

const looseLocKey = (s: string) =>
  normalizeLocName(s)
    .replace(/\b(nile|view|duplex|residence|city|suite|luxury|superior|apt|villa|studio)\b/g, " ")
    .split(/\s+/)
    .filter(Boolean)
    .sort()
    .join(" ");

const byNorm = new Map<string, string>();
const byTok = new Map<string, string>();
const byLoose = new Map<string, string>();

for (const row of vestaLocationsSeed as {
  name: string;
  locationUrl: string;
}[]) {
  if (!row.name || !row.locationUrl) continue;
  byNorm.set(normalizeLocName(row.name), row.locationUrl);
  byTok.set(tokenLocKey(row.name), row.locationUrl);
  const lk = looseLocKey(row.name);
  if (lk && !byLoose.has(lk)) byLoose.set(lk, row.locationUrl);
}

/** Resolve the exact Vesta Google Maps URL for a property by name. */
export function findVestaLocation(name: string): string {
  if (!name) return "";
  return (
    byNorm.get(normalizeLocName(name)) ||
    byTok.get(tokenLocKey(name)) ||
    byLoose.get(looseLocKey(name)) ||
    ""
  );
}
