"use client";
import { useEffect, useState, useRef, useMemo, memo, useCallback } from "react";
import {
  type Property,
  type Booking,
  type Data,
  type Rule,
  type Restriction,
  type RestrictionKind,
  type Status,
  type PaymentSettings,
  type PaymentStatus,
  type LedgerEntry,
  type LedgerEntryType,
  type LedgerStatus,
  defaultPaymentSettings,
  nightlyPrice,
  feedToken,
  overlaps,
  restrictionLabels,
  validRestriction,
  restrictionError,
  isStopSell,
  blockCategories,
  validateURL,
} from "../lib/calendar";
import vestaSeed from "../lib/vesta-seed.json";
import vestaIcalSeed from "../lib/vesta-ical-seed.json";
import { findVestaLocation } from "../lib/vesta-locations";
import { extractPaymentRefFromImage } from "../lib/receipt-ocr";

const LEDGER_TYPE_LABELS: Record<LedgerEntryType, string> = {
  booking_payment: "Booking Payment",
  manual_income: "Manual Income",
  refund: "Refunded",
  forfeited_cancellation: "Cancelled (Retained)",
  expense: "Expense / Payout",
  adjustment: "Adjustment",
};

const LEDGER_STATUS_META: Record<
  LedgerStatus,
  { label: string; bg: string; color: string }
> = {
  paid: { label: "Paid", bg: "#e8f8f0", color: "#0b7a4b" },
  pending_verification: {
    label: "Pending Verification",
    bg: "#eef0ff",
    color: "#3b42d6",
  },
  refunded: { label: "Refunded", bg: "#fdecec", color: "#b42318" },
  cancelled_retained: {
    label: "Cancelled — Retained",
    bg: "#fef3c7",
    color: "#92400e",
  },
};

const REFUND_REASON_PRESETS = [
  "Guest cancelled within free-cancellation window",
  "Mutual cancellation — full refund",
  "Property / maintenance issue — refunded",
  "Overbooking — refunded",
];

const RETAINED_REASON_PRESETS = [
  "Cancelled after non-refundable deadline (funds retained)",
  "No-show — full amount retained per policy",
  "House rule violation (smoking / party / unauthorized guests)",
  "Property damage / missing items deducted",
];

function signedLedgerAmount(row: LedgerEntry): number {
  if (row.type === "refund" || row.type === "expense" || row.status === "refunded") {
    return -Math.abs(row.amount);
  }
  return row.amount;
}

const normalizePropName = (s: string) =>
  s
    .toLowerCase()
    .replace(/^vesta\s*[-–—|]?\s*/i, "")
    .replace(/[^a-z0-9\u0600-\u06FF]+/g, " ")
    .trim();

const tokenPropKey = (s: string) =>
  normalizePropName(s).split(/\s+/).filter(Boolean).sort().join(" ");

const vestaIcalByNorm = new Map<string, string>();
const vestaIcalByTok = new Map<string, string>();
for (const row of vestaIcalSeed as { area: string; name: string; ical: string }[]) {
  if (!row.name || !row.ical) continue;
  vestaIcalByNorm.set(normalizePropName(row.name), row.ical);
  vestaIcalByTok.set(tokenPropKey(row.name), row.ical);
}
function findVestaIcal(name: string): string {
  return (
    vestaIcalByNorm.get(normalizePropName(name)) ||
    vestaIcalByTok.get(tokenPropKey(name)) ||
    ""
  );
}

export interface YearPricingCache {
  updatedAt: string;
  prices: Record<string, Record<string, number>>;
  min2Prices?: Record<string, Record<string, number>>;
  dayUpdatedAt: Record<string, string>;
}

const ROW_HEIGHT = 68;

type DisplayPriceResult = {
  amount: number;
  rule?: Rule;
  booking?: Booking;
  source: "rule" | "vesta" | "vesta-2n" | "booked" | "base";
};

function convertVestaUsd(usd: number, currency: string | undefined, vestaEgpRate: number): number {
  const cur = (currency || "EGP").toUpperCase();
  return cur === "EGP" ? Math.round(usd * vestaEgpRate) : Math.round(usd * 100) / 100;
}

function resolveDisplayPrice(
  x: Property,
  d: string,
  vestaPropPrices: Record<string, number> | undefined,
  vestaMin2Prices: Record<string, number> | undefined,
  vestaEgpRate: number,
  propBookings: Booking[],
  yearDaySynced: boolean
): DisplayPriceResult {
  const activeBooking = propBookings.find((b) => b.start <= d && d < b.end);
  if (activeBooking || isStopSell(x, d)) {
    return { amount: 0, booking: activeBooking, source: "booked" };
  }
  const baseRes = nightlyPrice(x, d);
  if (baseRes.rule) {
    return { amount: baseRes.amount, rule: baseRes.rule, source: "rule" };
  }
  const vestaUsd = vestaPropPrices?.[d];
  if (typeof vestaUsd === "number" && vestaUsd > 0) {
    return {
      amount: convertVestaUsd(vestaUsd, x.currency, vestaEgpRate),
      source: "vesta",
    };
  }
  const vesta2NUsd = vestaMin2Prices?.[d];
  if (typeof vesta2NUsd === "number" && vesta2NUsd > 0) {
    return {
      amount: convertVestaUsd(vesta2NUsd, x.currency, vestaEgpRate),
      source: "vesta-2n",
    };
  }
  if (baseRes.amount > 0) {
    return { amount: baseRes.amount, source: "base" };
  }
  if (yearDaySynced) {
    return { amount: 0, source: "booked" };
  }
  return { amount: 0, source: "base" };
}

interface TimelineRowProps {
  x: Property;
  view: string;
  days: string[];
  start: string;
  span: number;
  todayStr: string;
  isStale: boolean;
  propBookings: Booking[];
  conflictIds: Set<string>;
  allConflicts: Booking[];
  vestaPropPrices: Record<string, number> | undefined;
  vestaMin2Prices: Record<string, number> | undefined;
  yearDayUpdatedAt: Record<string, string>;
  vestaEgpRate: number;
  onOpenProp: (x: Property) => void;
  onOpenPrice: (x: Property, d?: string) => void;
  onOpenBooking: (b?: Booking, pid?: string, d?: string) => void;
  onOpenRestriction: (pid?: string, r?: Restriction) => void;
  diffFn: (a: string, b: string) => number;
}

const TimelinePropertyRow = memo(function TimelinePropertyRow({
  x,
  view,
  days,
  start,
  span,
  todayStr,
  isStale,
  propBookings,
  conflictIds,
  allConflicts,
  vestaPropPrices,
  vestaMin2Prices,
  yearDayUpdatedAt,
  vestaEgpRate,
  onOpenProp,
  onOpenPrice,
  onOpenBooking,
  onOpenRestriction,
  diffFn,
}: TimelineRowProps) {
  const dayResults =
    view === "Pricing"
      ? days.map((d) =>
          resolveDisplayPrice(
            x,
            d,
            vestaPropPrices,
            vestaMin2Prices,
            vestaEgpRate,
            propBookings,
            Boolean(yearDayUpdatedAt[d])
          )
        )
      : [];

  const min2Spans: { idx: number; cols: number; amount: number; d: string }[] = [];
  if (view === "Pricing") {
    for (let i = 0; i < days.length; i++) {
      if (dayResults[i].source === "vesta-2n") {
        const cols = Math.min(2, days.length - i);
        min2Spans.push({
          idx: i,
          cols,
          amount: dayResults[i].amount,
          d: days[i],
        });
        i += 1;
      }
    }
  }
  return (
    <div className="timeline-row" style={{ height: ROW_HEIGHT }}>
      <button
        className="unit"
        onClick={() => (view === "Pricing" ? onOpenPrice(x) : onOpenProp(x))}
      >
        <span className="uniticon">
          <Icons name="building" />
        </span>
        <span>
          <b>{x.name}</b>
          <small>
            {view === "Pricing"
              ? (x.currency || "EGP") + " " + (x.basePrice ?? 0) + " / night"
              : (x.area || "No area") + " · " + x.bedrooms + " BR"}
            {isStale && view !== "Pricing" ? " · sync needed" : ""}
          </small>
        </span>
        <span className={"mode-dot " + x.mode} title={x.mode} />
      </button>
      <div
        className="cells"
        style={{
          gridTemplateColumns: "repeat(" + span + ",1fr)",
        }}
      >
        {view === "Pricing"
          ? days.map((d, idx) => {
              const r = dayResults[idx];
              const isBooked = r.source === "booked";
              return (
                <button
                  key={d}
                  title={
                    isBooked
                      ? r.booking
                        ? `Booked: ${r.booking.guest || "Reserved"} (${r.booking.start} – ${r.booking.end})`
                        : "Booked / Unavailable on Vesta"
                      : r.rule?.name ||
                        (r.source === "vesta"
                          ? "Vesta live price"
                          : r.source === "vesta-2n"
                            ? "Vesta 2-night minimum stay"
                            : "Base price")
                  }
                  className={
                    "cell pricecell " +
                    (isBooked
                      ? "booked"
                      : r.source === "rule"
                        ? "adjusted"
                        : r.source === "vesta"
                          ? "vesta-priced"
                          : "")
                  }
                  onClick={() => onOpenPrice(x, d)}
                >
                  {isBooked ? (
                    <>
                      <b>Booked</b>
                      <small>{r.booking?.source || (r.booking ? "Reserved" : "Vesta")}</small>
                    </>
                  ) : r.source === "vesta-2n" ? (
                    <>
                      <b>—</b>
                      <small>2N min</small>
                    </>
                  ) : (
                    <>
                      <b>
                        {r.amount > 0
                          ? r.amount.toLocaleString("en-US", {
                              maximumFractionDigits: 2,
                            })
                          : "—"}
                      </b>
                      <small>
                        {r.amount > 0 ? x.currency || "EGP" : "No rate"}
                        {r.rule?.kind === "discount"
                          ? " · -" + r.rule.value + "%"
                          : r.source === "vesta"
                            ? " · Vesta"
                            : ""}
                      </small>
                    </>
                  )}
                </button>
              );
            })
          : days.map((d) => {
              const stopped = isStopSell(x, d);
              const hasRestr = (x.restrictions || []).some(
                (r) => r.start <= d && d < r.end
              );
              return (
                <button
                  aria-label={"Add reservation " + x.name + " " + d}
                  key={d}
                  className={
                    "cell " +
                    (d === todayStr ? "today" : "") +
                    (isStale ? " unverified" : "") +
                    (stopped ? " stopped" : "")
                  }
                  title={
                    stopped
                      ? "Stop sell"
                      : (x.restrictions || [])
                          .filter((r) => r.start <= d && d < r.end)
                          .map((r) => restrictionLabels[r.kind])
                          .join(", ") || "Add reservation"
                  }
                  onClick={() =>
                    stopped
                      ? onOpenRestriction(
                          x.id,
                          x.restrictions?.find(
                            (r) =>
                              r.kind === "stopSell" && r.start <= d && d < r.end
                          )
                        )
                      : onOpenBooking(undefined, x.id, d)
                  }
                >
                  {stopped ? (
                    <small>Stop sell</small>
                  ) : (
                    <>
                      <span>+</span>
                      {hasRestr && (
                        <i
                          className="restriction-dot"
                          aria-label="Restriction applies"
                        />
                      )}
                    </>
                  )}
                </button>
              );
            })}
        {view === "Pricing" &&
          min2Spans.map((sp) => (
            <button
              key={`2n-${sp.d}`}
              type="button"
              className="price-span-2n"
              style={{
                left: `calc(${(sp.idx / span) * 100}% + 3px)`,
                width: `calc(${(sp.cols / span) * 100}% - 6px)`,
              }}
              onClick={() => onOpenPrice(x, sp.d)}
              title={`2-night minimum stay total (${sp.amount.toLocaleString("en-US", { maximumFractionDigits: 2 })} ${x.currency || "EGP"} for 2 nights · ${(sp.amount / 2).toLocaleString("en-US", { maximumFractionDigits: 2 })} / night)`}
            >
              <b>
                {sp.amount.toLocaleString("en-US", {
                  maximumFractionDigits: 2,
                })}{" "}
                {x.currency || "EGP"}
              </b>
              <small>2N min · Vesta</small>
            </button>
          ))}
        {view === "Timeline" &&
          propBookings.map((b) => {
            const l = Math.max(0, diffFn(start, b.start)),
              r = Math.min(span, diffFn(start, b.end));
            const isConf =
              conflictIds.has(b.id) ||
              (b.imported && allConflicts.some((cx) => overlaps(cx, b)));
            return (
              <button
                className={"booking " + b.type + (isConf ? " conflict" : "")}
                key={b.id}
                style={{
                  left: "calc(" + (l / span) * 100 + "% + 3px)",
                  width: "calc(" + ((r - l) / span) * 100 + "% - 6px)",
                }}
                onClick={() => onOpenBooking(b)}
                title={b.guest + " · " + b.start + " – " + b.end}
              >
                <b>{b.guest}</b>
                <small>
                  {b.type === "block"
                    ? b.blockCategory || "Blocked"
                    : b.source || b.type}
                </small>
              </button>
            );
          })}
      </div>
    </div>
  );
});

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

const STORAGE_KEY = "diviq_pms_workspace_v1";
const DAY = 86400000;
const iso = (d: Date) => d.toISOString().slice(0, 10);
const today = () =>
  new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Cairo",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date());
const add = (d: string, n: number) => iso(new Date(Date.parse(d) + DAY * n));
const diff = (a: string, b: string) =>
  Math.round((Date.parse(b) - Date.parse(a)) / DAY);
const fmt = (d: string, opt: Intl.DateTimeFormatOptions) =>
  new Date(d + "T12:00:00Z").toLocaleDateString("en-GB", {
    ...opt,
    timeZone: "UTC",
  });
const id = () => crypto.randomUUID();
const blankP = (): Property => ({
  id: id(),
  name: "",
  area: "",
  company: "",
  bedrooms: 1,
  mode: "manual",
  ical: "",
  exportToken: feedToken(),
  basePrice: 0,
  currency: "EGP",
  rules: [],
});
const blankB = (p: string, d: string): Booking => ({
  id: id(),
  property: p,
  guest: "",
  start: d,
  end: add(d, 1),
  type: "direct",
  source: "Direct",
  amount: "",
  notes: "",
});

function parseBedroomsNumber(label: string): number {
  if (!label) return 1;
  if (/studio/i.test(label)) return 0;
  const m = /\b(\d+)\b/.exec(label);
  if (m) return Number(m[1]);
  if (/one/i.test(label)) return 1;
  if (/two/i.test(label)) return 2;
  if (/three/i.test(label)) return 3;
  if (/four/i.test(label)) return 4;
  if (/five/i.test(label)) return 5;
  return 1;
}

const Icons = ({ name }: { name: string }) => {
  const paths: Record<string, React.ReactNode> = {
    calendar: (
      <>
        <rect x="3" y="5" width="18" height="16" rx="2" />
        <path d="M16 3v4M8 3v4M3 10h18" />
      </>
    ),
    building: (
      <>
        <rect x="5" y="3" width="14" height="18" rx="2" />
        <path d="M9 7h1m4 0h1M9 11h1m4 0h1M9 15h1m4 0h1M10 21v-3h4v3" />
      </>
    ),
    list: (
      <>
        <path d="M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01" />
      </>
    ),
    globe: (
      <>
        <circle cx="12" cy="12" r="9" />
        <path d="M3.6 9h16.8M3.6 15h16.8M12 3a14 14 0 0 0 0 18M12 3a14 14 0 0 1 0 18" />
      </>
    ),
    plus: <path d="M12 5v14M5 12h14" />,
    search: (
      <>
        <circle cx="10.5" cy="10.5" r="6.5" />
        <path d="m16 16 5 5" />
      </>
    ),
    left: <path d="m14 6-6 6 6 6" />,
    right: <path d="m10 6 6 6-6 6" />,
    close: <path d="m6 6 12 12M18 6 6 18" />,
    check: <path d="m5 12 4 4L19 6" />,
    download: (
      <>
        <path d="M12 3v12m-5-5 5 5 5-5M4 17v4h16v-4" />
      </>
    ),
    upload: (
      <>
        <path d="M12 15V3m-5 5 5-5 5 5M4 17v4h16v-4" />
      </>
    ),
  };
  return (
    <svg
      width="19"
      height="19"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.7"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      {paths[name]}
    </svg>
  );
};

export default function Home() {
  const [data, setData] = useState<Data>({
    properties: [],
    bookings: [],
    revision: 0,
  });
  const [ready, setReady] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [view, setView] = useState("Timeline");
  const [start, setStart] = useState(today);
  const [span, setSpan] = useState(14);
  const [query, setQuery] = useState("");
  const [debouncedQuery, setDebouncedQuery] = useState("");
  useEffect(() => {
    const t = setTimeout(() => setDebouncedQuery(query), 120);
    return () => clearTimeout(t);
  }, [query]);
  const [mode, setMode] = useState("all");
  const [area, setArea] = useState("all");
  const [available, setAvailable] = useState(false);
  const [arrival, setArrival] = useState(today);
  const [departure, setDeparture] = useState(() => add(today(), 3));
  const [modal, setModal] = useState<
    | "property"
    | "booking"
    | "pricing"
    | "calendar"
    | "bulkIcal"
    | "restriction"
    | "paymentSettings"
    | null
  >(null);
  const [bulkIcalText, setBulkIcalText] = useState("");
  const [bulkCreateMissing, setBulkCreateMissing] = useState(false);
  const [paySettingsForm, setPaySettingsForm] = useState<PaymentSettings>(
    defaultPaymentSettings
  );
  const [p, setP] = useState<Property | null>(null);
  const [b, setB] = useState<Booking | null>(null);
  const [formError, setFormError] = useState("");
  const [syncing, setSyncing] = useState(false);
  const [rule, setRule] = useState<Rule | null>(null);
  const [copied, setCopied] = useState("");
  const [restriction, setRestriction] = useState<Restriction | null>(null);
  const [restrictionProperty, setRestrictionProperty] = useState("");
  const [propQuery, setPropQuery] = useState("");
  const [amountManual, setAmountManual] = useState(false);
  const [amountHint, setAmountHint] = useState("");
  const [sendEmailOnSave, setSendEmailOnSave] = useState(true);
  const [sendingEmail, setSendingEmail] = useState(false);
  const [lightboxImg, setLightboxImg] = useState<{ src: string; title: string } | null>(null);
  const [ledgerQuery, setLedgerQuery] = useState("");
  const [ledgerProp, setLedgerProp] = useState("all");
  const [ledgerType, setLedgerType] = useState("all");
  const [ledgerStatus, setLedgerStatus] = useState("all");
  const [ledgerFrom, setLedgerFrom] = useState("");
  const [ledgerTo, setLedgerTo] = useState("");
  const [scanningRowId, setScanningRowId] = useState<string | null>(null);
  const [manualScanning, setManualScanning] = useState(false);
  const [ledgerActionModal, setLedgerActionModal] = useState<{
    row: LedgerEntry;
    mode: "note" | "refund" | "cancelled_retained";
    notes: string;
    reasonCategory: string;
    reference: string;
    amount: string;
    releaseBooking: boolean;
  } | null>(null);
  const [manualLedger, setManualLedger] = useState<{
    propertyId: string;
    guestName: string;
    amount: string;
    method: string;
    reference: string;
    date: string;
    type: LedgerEntryType;
    notes: string;
    receiptImage: string;
  } | null>(null);
  const priceReqIdRef = useRef(0);
  const importInputRef = useRef<HTMLInputElement | null>(null);
  const dataRef = useRef<Data>(data);
  dataRef.current = data;

  // Vesta Live state
  const [vestaRows, setVestaRows] = useState<VestaRow[]>(
    vestaSeed as VestaRow[]
  );
  const [vestaLoc, setVestaLoc] = useState("all");
  const [vestaFrom, setVestaFrom] = useState(() => add(today(), 1));
  const [vestaTo, setVestaTo] = useState(() => add(today(), 4));
  const [vestaGuests, setVestaGuests] = useState(2);
  const [vestaSearch, setVestaSearch] = useState("");
  const [vestaDest, setVestaDest] = useState("all");
  const [vestaAvailOnly, setVestaAvailOnly] = useState(false);
  const [vestaCurrency, setVestaCurrency] = useState<"USD" | "EGP">("USD");
  const [vestaEgpRate, setVestaEgpRate] = useState(50);
  const [vestaScraping, setVestaScraping] = useState<"" | "avail" | "all">("");
  const [vestaStatus, setVestaStatus] = useState<{
    type: "" | "ok" | "err";
    text: string;
  }>({ type: "", text: `Loaded ${(vestaSeed as VestaRow[]).length} Vesta properties` });
  const [cloudSync, setCloudSync] = useState(false);

  // 365-day Year Pricing state & Virtual Scroll state
  const [yearPricing, setYearPricing] = useState<YearPricingCache>({
    updatedAt: "",
    prices: {},
    min2Prices: {},
    dayUpdatedAt: {},
  });
  const [yearPricingLoaded, setYearPricingLoaded] = useState(false);
  const [yearUpdating, setYearUpdating] = useState(false);
  const [yearProgress, setYearProgress] = useState<{
    done: number;
    total: number;
    phase: string;
  }>({ done: 0, total: 365, phase: "" });
  const yearAbortRef = useRef<AbortController | null>(null);
  const timelineWrapRef = useRef<HTMLDivElement | null>(null);
  const [scrollState, setScrollState] = useState({ top: 0, height: 600 });
  const scrollRafRef = useRef<number | null>(null);

  const handleTimelineScroll = useCallback(() => {
    if (scrollRafRef.current !== null) return;
    scrollRafRef.current = requestAnimationFrame(() => {
      scrollRafRef.current = null;
      const el = timelineWrapRef.current;
      if (el) {
        setScrollState((prev) =>
          prev.top === el.scrollTop && prev.height === el.clientHeight
            ? prev
            : { top: el.scrollTop, height: el.clientHeight || 600 }
        );
      }
    });
  }, []);

  useEffect(() => {
    if (view !== "Pricing" || yearPricingLoaded) return;
    let active = true;
    fetch("/api/pricing/year", { cache: "no-store" })
      .then((r) => r.json())
      .then((json: { ok?: boolean; cache?: YearPricingCache }) => {
        if (!active) return;
        if (json?.ok && json.cache) {
          setYearPricing(json.cache);
        }
        setYearPricingLoaded(true);
      })
      .catch(() => {
        if (active) setYearPricingLoaded(true);
      });
    return () => {
      active = false;
    };
  }, [view, yearPricingLoaded]);

  useEffect(() => {
    if (view !== "Timeline" && view !== "Pricing") return;
    const el = timelineWrapRef.current;
    if (el) {
      setScrollState({ top: el.scrollTop, height: el.clientHeight || 600 });
    }
  }, [view, span]);

  async function startYearPricingUpdate() {
    if (yearUpdating) return;
    const ac = new AbortController();
    yearAbortRef.current = ac;
    setYearUpdating(true);

    const baseDate = today();
    const all365 = Array.from({ length: 365 }, (_, i) => add(baseDate, i));
    const visibleSet = new Set(
      Array.from({ length: span }, (_, i) => add(start, i))
    );
    const visibleFirst = all365.filter((d) => visibleSet.has(d));
    const remaining = all365.filter((d) => !visibleSet.has(d));
    const orderedDates = [...visibleFirst, ...remaining];

    setYearProgress({
      done: 0,
      total: orderedDates.length,
      phase: "Updating visible dates first...",
    });

    const BATCH_SIZE = 3;
    let completed = 0;

    try {
      for (let i = 0; i < orderedDates.length; i += BATCH_SIZE) {
        if (ac.signal.aborted) break;
        const chunk = orderedDates.slice(i, i + BATCH_SIZE);
        const phase =
          i < visibleFirst.length
            ? "Updating visible dates..."
            : "Updating full year in background...";

        setYearProgress({ done: completed, total: orderedDates.length, phase });

        const resp = await fetch("/api/vesta/scrape", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            batch_dates: chunk,
            guests: 2,
            lite: true,
          }),
          signal: ac.signal,
        });
        const payload = (await resp.json()) as {
          ok?: boolean;
          byDate?: Record<string, Record<string, number>>;
          min2ByDate?: Record<string, Record<string, number>>;
          error?: string;
        };
        if (!resp.ok || !payload.ok || !payload.byDate) {
          throw new Error(payload.error || `HTTP ${resp.status}`);
        }

        const pricesPatch: Record<string, Record<string, number>> = {};
        for (const [dateStr, propMap] of Object.entries(payload.byDate)) {
          for (const [propKey, usdPrice] of Object.entries(propMap)) {
            if (!pricesPatch[propKey]) pricesPatch[propKey] = {};
            pricesPatch[propKey][dateStr] = usdPrice;
          }
        }

        const min2PricesPatch: Record<string, Record<string, number>> = {};
        for (const [dateStr, propMap] of Object.entries(payload.min2ByDate || {})) {
          for (const [propKey, usdTotal2N] of Object.entries(propMap)) {
            if (!min2PricesPatch[propKey]) min2PricesPatch[propKey] = {};
            min2PricesPatch[propKey][dateStr] = usdTotal2N;
          }
        }

        setYearPricing((prev) => {
          const nextPrices = { ...prev.prices };
          const nextMin2Prices = { ...(prev.min2Prices || {}) };
          const nextDayUpd = { ...prev.dayUpdatedAt };
          const nowIso = new Date().toISOString();
          for (const [pk, dMap] of Object.entries(pricesPatch)) {
            nextPrices[pk] = { ...(nextPrices[pk] || {}), ...dMap };
          }
          for (const [pk, dMap] of Object.entries(min2PricesPatch)) {
            nextMin2Prices[pk] = { ...(nextMin2Prices[pk] || {}), ...dMap };
          }
          for (const d of chunk) nextDayUpd[d] = nowIso;
          return {
            updatedAt: nowIso,
            prices: nextPrices,
            min2Prices: nextMin2Prices,
            dayUpdatedAt: nextDayUpd,
          };
        });

        await fetch("/api/pricing/year", {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ pricesPatch, min2PricesPatch, dates: chunk }),
          signal: ac.signal,
        }).catch(() => {});

        completed += chunk.length;
        setYearProgress({ done: completed, total: orderedDates.length, phase });
      }
      if (!ac.signal.aborted) {
        setNotice("365-day Vesta pricing updated!");
        setTimeout(() => setNotice(""), 4000);
      }
    } catch (err) {
      if ((err as { name?: string })?.name !== "AbortError") {
        setError(
          `Pricing update paused: ${err instanceof Error ? err.message : "Network error"}`
        );
      }
    } finally {
      setYearUpdating(false);
      yearAbortRef.current = null;
    }
  }

  function stopYearPricingUpdate() {
    yearAbortRef.current?.abort();
    setYearUpdating(false);
  }
  const modalRef = useRef(modal);
  modalRef.current = modal;
  const savingRef = useRef(saving);
  savingRef.current = saving;

  function enrichPropertyLocations(d: Data): Data {
    let changed = false;
    const properties = d.properties.map((x) => {
      if (x.locationUrl) return x;
      const loc = findVestaLocation(x.name);
      if (!loc) return x;
      changed = true;
      return { ...x, locationUrl: loc };
    });
    return changed ? { ...d, properties } : d;
  }

  async function loadCloudWorkspace(silent = false) {
    try {
      const r = await fetch("/api/workspace", { cache: "no-store" });
      if (!r.ok) return false;
      const rawRemote = (await r.json()) as Data;
      if (Array.isArray(rawRemote.properties) && Array.isArray(rawRemote.bookings)) {
        const remote = enrichPropertyLocations(rawRemote);
        setCloudSync(true);
        if (!silent || remote.revision !== dataRef.current.revision) {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(remote));
          dataRef.current = remote;
          setData(remote);
        }
        return true;
      }
    } catch {
      // Fall back to localStorage when cloud storage is unavailable
    }
    return false;
  }

  // Load PMS workspace from cloud (/api/workspace) with localStorage fallback + 10s cross-device sync
  useEffect(() => {
    let active = true;
    (async () => {
      const ok = await loadCloudWorkspace(false);
      if (!ok && active) {
        try {
          const raw = localStorage.getItem(STORAGE_KEY);
          if (raw) {
            const parsed = JSON.parse(raw) as Data;
            if (Array.isArray(parsed.properties) && Array.isArray(parsed.bookings)) {
              const enriched = enrichPropertyLocations(parsed);
              dataRef.current = enriched;
              setData(enriched);
            }
          }
        } catch {
          // Ignore corrupt storage
        }
      }
      if (active) setReady(true);
    })();

    const poll = () => {
      if (
        document.visibilityState === "visible" &&
        !modalRef.current &&
        !savingRef.current
      ) {
        void loadCloudWorkspace(true);
      }
    };
    const timer = setInterval(poll, 10000);
    document.addEventListener("visibilitychange", poll);
    window.addEventListener("focus", poll);
    return () => {
      active = false;
      clearInterval(timer);
      document.removeEventListener("visibilitychange", poll);
      window.removeEventListener("focus", poll);
    };
  }, []);

  async function persistWorkspace(next: Data): Promise<Data> {
    const optimistic: Data = {
      ...next,
      revision: dataRef.current.revision || 0,
    };
    try {
      const r = await fetch("/api/workspace", {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(optimistic),
      });
      if (r.ok) {
        const saved = (await r.json()) as Data;
        setCloudSync(true);
        localStorage.setItem(STORAGE_KEY, JSON.stringify(saved));
        dataRef.current = saved;
        setData(saved);
        return saved;
      }
      if (r.status === 409) {
        const body = (await r.json()) as { error?: string; latest?: Data };
        if (body.latest) {
          localStorage.setItem(STORAGE_KEY, JSON.stringify(body.latest));
          dataRef.current = body.latest;
          setData(body.latest);
        }
        throw new Error(body.error || "Data changed on another device.");
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes("another device")) {
        throw err;
      }
    }

    // Fallback to localStorage if /api/workspace is not configured
    const localSaved: Data = {
      ...next,
      revision: (next.revision || 0) + 1,
    };
    localStorage.setItem(STORAGE_KEY, JSON.stringify(localSaved));
    dataRef.current = localSaved;
    setData(localSaved);
    return localSaved;
  }

  async function save(next: Data) {
    setSaving(true);
    setFormError("");
    setError("");
    try {
      await persistWorkspace(next);
      setModal(null);
      setNotice("Changes saved");
      setTimeout(() => setNotice(""), 3000);
      return true;
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Unable to save";
      setFormError(msg);
      setError(msg);
      return false;
    } finally {
      setSaving(false);
    }
  }

  async function syncNow(pid?: string, overrideData?: Data) {
    setSyncing(true);
    setError("");
    try {
      const current = overrideData || dataRef.current;
      const targets = pid
        ? current.properties.filter((x) => x.id === pid)
        : current.properties;
      const r = await fetch("/api/calendar/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ properties: targets }),
      });
      const res = (await r.json()) as {
        ok: boolean;
        calendar?: Record<string, Status>;
        imported?: Booking[];
        error?: string;
      };
      if (!r.ok || !res.ok) throw new Error(res.error || "Sync failed.");

      const syncedIds = new Set(targets.map((x) => x.id));
      const latest = dataRef.current;
      const keptBookings = latest.bookings.filter(
        (bk) => !(bk.imported && syncedIds.has(bk.property))
      );
      const next: Data = {
        ...latest,
        bookings: [...keptBookings, ...(res.imported || [])],
        calendar: {
          ...(latest.calendar || {}),
          ...(res.calendar || {}),
        },
      };
      await persistWorkspace(next);

      const errs = Object.values(res.calendar || {})
        .map((s) => s.error)
        .filter(Boolean);
      if (errs.length) {
        setError(`iCal sync warning: ${errs[0]}`);
      } else {
        const count = (res.imported || []).length;
        setNotice(`iCal synced: ${count} booked stay(s) imported.`);
        setTimeout(() => setNotice(""), 4000);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Sync failed.");
    } finally {
      setSyncing(false);
    }
  }

  // Vesta Live Scraper
  async function scrapeVesta(includeAll: boolean) {
    if (!includeAll && (!vestaFrom || !vestaTo || vestaTo <= vestaFrom)) {
      setVestaStatus({
        type: "err",
        text: "Check-out date must be after check-in date.",
      });
      return;
    }

    setVestaScraping(includeAll ? "all" : "avail");
    setVestaStatus({
      type: "",
      text: includeAll
        ? "Fetching ALL properties from vesta-hospitality.com (no filters)..."
        : "Fetching live available prices from vesta-hospitality.com...",
    });

    try {
      const targets =
        vestaLoc === "all"
          ? ["cairo", "el-gouna", "soma-bay", "dubai"]
          : [vestaLoc];

      const responses = await Promise.all(
        targets.map(async (loc) => {
          const resp = await fetch("/api/vesta/scrape", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              from_date: vestaFrom,
              to_date: vestaTo,
              guests: includeAll ? 1 : vestaGuests,
              location: loc,
              include_unavailable: includeAll,
            }),
          });
          const payload = (await resp.json()) as {
            ok: boolean;
            rows?: VestaRow[];
            error?: string;
          };
          if (!resp.ok || !payload.ok) {
            throw new Error(payload.error || `HTTP ${resp.status}`);
          }
          return payload.rows || [];
        })
      );

      const byId = new Map<number, VestaRow>();
      for (const row of responses.flat()) {
        if (!byId.has(row.id) || (row.available && !byId.get(row.id)!.available)) {
          byId.set(row.id, row);
        }
      }

      const merged = Array.from(byId.values()).sort((a, b) => {
        const da = a.destination || "ZZZ";
        const db = b.destination || "ZZZ";
        if (da !== db) return da.localeCompare(db);
        if (a.available !== b.available) return a.available ? -1 : 1;
        const pa = a.price_per_night ?? Infinity;
        const pb = b.price_per_night ?? Infinity;
        if (pa !== pb) return pa - pb;
        return a.name.localeCompare(b.name);
      });

      setVestaRows(merged);
      const availCount = merged.filter((r) => r.available).length;
      setVestaStatus({
        type: "ok",
        text: includeAll
          ? `Live update: ${merged.length} total properties (${availCount} with live prices)`
          : `Live update: ${merged.length} available apartments fetched just now`,
      });
    } catch (err) {
      setVestaStatus({
        type: "err",
        text: `Scrape failed: ${err instanceof Error ? err.message : "Unknown error"}`,
      });
    } finally {
      setVestaScraping("");
    }
  }

  const vestaFiltered = useMemo(() => {
    const q = vestaSearch.trim().toLowerCase();
    return vestaRows.filter((r) => {
      if (vestaDest !== "all" && (r.destination || "Other") !== vestaDest) {
        return false;
      }
      if (vestaAvailOnly && !r.available) return false;
      if (
        q &&
        ![r.name, r.area, r.destination, r.sku, r.bedrooms]
          .join(" ")
          .toLowerCase()
          .includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [vestaRows, vestaDest, vestaAvailOnly, vestaSearch]);

  function importVestaToPms(rowsToImport: VestaRow[]) {
    if (!rowsToImport.length) return;
    const existingByName = new Map(
      data.properties.map((x) => [x.name.toLowerCase(), x])
    );
    const nextProps = [...data.properties];
    let added = 0;
    let updated = 0;

    for (const r of rowsToImport) {
      const rate =
        r.price_per_night != null
          ? vestaCurrency === "EGP"
            ? Math.round(r.price_per_night * vestaEgpRate)
            : r.price_per_night
          : 0;
      const matchedIcal = findVestaIcal(r.name);
      const existing = existingByName.get(r.name.toLowerCase());
      if (existing) {
        if (rate > 0) {
          existing.basePrice = rate;
          existing.currency = vestaCurrency;
          updated++;
        }
        if (!existing.ical && matchedIcal) {
          existing.ical = matchedIcal;
          existing.mode = "external";
        }
        if (!existing.locationUrl) {
          const loc = findVestaLocation(r.name);
          if (loc) existing.locationUrl = loc;
        }
      } else {
        const created: Property = {
          id: `vesta-${r.id}`,
          name: r.name,
          area: r.area || r.destination || "",
          company: "Vesta",
          bedrooms: parseBedroomsNumber(r.bedrooms),
          mode: "external",
          ical: matchedIcal,
          exportToken: feedToken(),
          basePrice: rate,
          currency: vestaCurrency,
          locationUrl: findVestaLocation(r.name),
          rules: [],
        };
        nextProps.push(created);
        existingByName.set(r.name.toLowerCase(), created);
        added++;
      }
    }

    nextProps.sort((a, b) => a.name.localeCompare(b.name));
    void persistWorkspace({ ...data, properties: nextProps });
    setNotice(`Imported ${added} new & updated ${updated} Vesta properties in PMS`);
    setTimeout(() => setNotice(""), 4000);
  }

  function parseCsvLine(line: string, delim: string): string[] {
    const out: string[] = [];
    let cur = "";
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === delim && !inQuotes) {
        out.push(cur.trim());
        cur = "";
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  }

  const bulkIcalPreview = useMemo(() => {
    const raw = bulkIcalText.trim();
    if (!raw) return [];
    const lines = raw
      .replace(/^\uFEFF/, "")
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    if (!lines.length) return [];

    const firstDataLine = lines.find((l) => l.includes("\t")) || lines[0];
    const delim = firstDataLine.includes("\t") ? "\t" : ",";
    const rows = lines.map((l) => parseCsvLine(l, delim));

    let nameIdx = 0;
    let icalIdx = 1;
    let startRow = 0;

    const headerSearchLimit = Math.min(rows.length, 10);
    for (let r = 0; r < headerSearchLimit; r++) {
      const lower = rows[r].map((c) => c.toLowerCase());
      const hasUrl = rows[r].some((c) => /^(https?|webcal):\/\//i.test(c));
      if (hasUrl) break;
      const foundName = lower.findIndex(
        (c) =>
          c.includes("property name") ||
          c === "name" ||
          c.includes("apt") ||
          c.includes("apartment") ||
          c.includes("unit") ||
          c.includes("property")
      );
      const foundIcal = lower.findIndex(
        (c) =>
          c.includes("ical") ||
          c.includes("ics") ||
          c.includes("feed") ||
          c.includes("url") ||
          c.includes("link")
      );
      if (foundName >= 0 && foundIcal >= 0) {
        nameIdx = foundName;
        icalIdx = foundIcal;
        startRow = r + 1;
        break;
      }
    }

    const byExact = new Map<string, Property>();
    const byNorm = new Map<string, Property>();
    const byTok = new Map<string, Property>();
    for (const prop of data.properties) {
      byExact.set(prop.name.trim().toLowerCase(), prop);
      byNorm.set(normalizePropName(prop.name), prop);
      byTok.set(tokenPropKey(prop.name), prop);
    }

    return rows
      .slice(startRow)
      .map((cols, idx) => {
        const urlColIdx = cols.findIndex((c) => /^(https?|webcal):\/\//i.test(c));
        const rawIcal = (
          cols[icalIdx] ||
          (urlColIdx >= 0 ? cols[urlColIdx] : "") ||
          ""
        ).trim();
        const rawName = (
          cols[nameIdx] ||
          cols.find((_, i) => i !== (urlColIdx >= 0 ? urlColIdx : icalIdx)) ||
          ""
        ).trim();

        if (!rawName && !rawIcal) return null;

        let validUrl = "";
        let error = "";
        if (!rawName) {
          error = "Missing apartment name";
        } else if (!rawIcal) {
          error = "Missing iCal URL";
        } else {
          try {
            validUrl = validateURL(rawIcal);
          } catch (err) {
            error = err instanceof Error ? err.message : "Invalid iCal URL";
          }
        }

        const matched = rawName
          ? byExact.get(rawName.toLowerCase()) ||
            byNorm.get(normalizePropName(rawName)) ||
            byTok.get(tokenPropKey(rawName)) ||
            null
          : null;

        return {
          rowNum: startRow + idx + 1,
          rawName,
          rawIcal,
          validUrl,
          matched,
          error,
        };
      })
      .filter((x): x is NonNullable<typeof x> => x !== null);
  }, [bulkIcalText, data.properties]);

  async function applyBulkIcal(e: React.FormEvent) {
    e.preventDefault();
    const validRows = bulkIcalPreview.filter((r) => !r.error && r.validUrl);
    if (!validRows.length) {
      setFormError("No valid apartment + iCal rows found.");
      return;
    }
    const actionable = validRows.filter((r) => r.matched || bulkCreateMissing);
    if (!actionable.length) {
      setFormError(
        "None of the apartment names matched existing properties. Enable 'Create missing apartments' or check the names."
      );
      return;
    }

    const updatedById = new Map<string, Property>(
      data.properties.map((x) => [x.id, x])
    );
    let linkedCount = 0;
    let createdCount = 0;

    for (const r of actionable) {
      if (r.matched) {
        const existing = updatedById.get(r.matched.id) || r.matched;
        updatedById.set(existing.id, {
          ...existing,
          mode: "external",
          ical: r.validUrl,
          exportToken: existing.exportToken || feedToken(),
          locationUrl: existing.locationUrl || findVestaLocation(existing.name),
        });
        linkedCount++;
      } else if (bulkCreateMissing) {
        const newProp: Property = {
          id: "prop_" + crypto.randomUUID().slice(0, 8),
          name: r.rawName,
          area: "Cairo",
          company: "DIVIQ",
          bedrooms: 1,
          mode: "external",
          ical: r.validUrl,
          exportToken: feedToken(),
          basePrice: 0,
          currency: data.paymentSettings?.currency || "EGP",
          locationUrl: findVestaLocation(r.rawName),
          rules: [],
          restrictions: [],
        };
        updatedById.set(newProp.id, newProp);
        createdCount++;
      }
    }

    const nextData: Data = {
      ...data,
      properties: Array.from(updatedById.values()).sort((a, b) =>
        a.name.localeCompare(b.name)
      ),
    };

    const ok = await save(nextData);
    if (ok) {
      setNotice(
        `Linked ${linkedCount} apartment(s)${createdCount ? ` & created ${createdCount} new` : ""}. Syncing iCal feeds…`
      );
      void syncNow(undefined, nextData);
    }
  }

  function exportVestaCsv() {
    if (!vestaFiltered.length) return;
    const cols: (keyof VestaRow)[] = [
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
    ];
    const esc = (v: unknown) => `"${String(v ?? "").replace(/"/g, '""')}"`;
    const csv = [
      cols.join(","),
      ...vestaFiltered.map((r) => cols.map((c) => esc(r[c])).join(",")),
    ].join("\n");
    const blob = new Blob(["\uFEFF" + csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "vesta_live_prices.csv";
    a.click();
    URL.revokeObjectURL(url);
  }

  function formatVestaMoney(usdVal: number | null) {
    if (usdVal == null || Number.isNaN(usdVal)) return "N/A";
    if (vestaCurrency === "EGP") {
      return "E£ " + Math.round(usdVal * vestaEgpRate).toLocaleString();
    }
    return "$" + Math.round(usdVal).toLocaleString();
  }

  const stale = (x: Property) =>
    Boolean(
      x.ical &&
        (!data.calendar?.[x.id]?.lastSuccess ||
          data.calendar[x.id].error ||
          Date.now() - data.calendar[x.id].lastSuccess > 900000)
    );
  const syncLabel = (x: Property) =>
    !x.ical ? "Not connected" : stale(x) ? "Needs attention" : "Synced";
  const syncTime = (n?: number) =>
    n
      ? new Date(n).toLocaleString("en-GB", {
          timeZone: "Africa/Cairo",
          dateStyle: "short",
          timeStyle: "short",
        })
      : "Never";
  const exportLink = (x: Property) =>
    x.exportToken ? location.origin + "/api/calendar/export/" + x.exportToken + ".ics" : "";
  const copyFeed = async (x: Property) => {
    if (!x.exportToken) {
      setError("Open calendar settings and generate an export link first.");
      return;
    }
    try {
      await navigator.clipboard.writeText(exportLink(x));
      setCopied(x.id);
      setTimeout(() => setCopied(""), 2500);
    } catch {
      setNotice("Open calendar settings to copy the link.");
    }
  };
  const openCalendar = (x: Property) => {
    setP({ ...x, exportToken: x.exportToken || feedToken() });
    setFormError("");
    setModal("calendar");
  };
  const openPrice = (x: Property, d?: string) => {
    setP({
      ...x,
      basePrice: x.basePrice ?? 0,
      currency: x.currency || "EGP",
      rules: [...(x.rules || [])],
    });
    setRule(
      d
        ? {
            id: id(),
            name: "Date override",
            start: d,
            end: add(d, 1),
            kind: "fixed",
            value: nightlyPrice(x, d).amount,
          }
        : null
    );
    setFormError("");
    setModal("pricing");
  };
  const addRule = () =>
    setRule({
      id: id(),
      name: "",
      start: start,
      end: add(start, 7),
      kind: "discount",
      value: 10,
    });
  const commitRule = () => {
    if (!p || !rule) return;
    if (
      !rule.name.trim() ||
      rule.start >= rule.end ||
      rule.value < 0 ||
      !Number.isFinite(rule.value) ||
      (rule.kind === "discount" && rule.value > 100)
    ) {
      setFormError("Enter a valid rule name, dates and value.");
      return;
    }
    setP({
      ...p,
      rules: [...(p.rules || []).filter((r) => r.id !== rule.id), rule],
    });
    setRule(null);
    setFormError("");
  };
  const savePrice = (e: React.FormEvent) => {
    e.preventDefault();
    if (!p) return;
    if (rule) {
      setFormError("Add the rule to the list before saving.");
      return;
    }
    void save({
      ...data,
      properties: data.properties.map((x) => (x.id === p.id ? p : x)),
    });
  };
  const end = add(start, span);
  const days = useMemo(
    () => Array.from({ length: span }, (_, i) => add(start, i)),
    [start, span]
  );
  const overlap = (x: Booking, a: string, z: string) => x.start < z && x.end > a;
  const filtered = useMemo(
    () =>
      data.properties.filter(
        (x) =>
          (mode === "all" || x.mode === mode) &&
          (area === "all" || x.area === area) &&
          (!debouncedQuery ||
            [x.name, x.area, x.company]
              .join(" ")
              .toLowerCase()
              .includes(debouncedQuery.toLowerCase())) &&
          (!available ||
            (arrival < departure &&
              !stale(x) &&
              !restrictionError(x, arrival, departure) &&
              !data.bookings.some(
                (b) => b.property === x.id && overlap(b, arrival, departure)
              )))
      ),
    [data.properties, data.bookings, data.calendar, mode, area, debouncedQuery, available, arrival, departure]
  );
  const visibleBookingsByProp = useMemo(() => {
    const map = new Map<string, Booking[]>();
    for (const bk of data.bookings) {
      if (bk.start < end && bk.end > start) {
        let arr = map.get(bk.property);
        if (!arr) {
          arr = [];
          map.set(bk.property, arr);
        }
        arr.push(bk);
      }
    }
    return map;
  }, [data.bookings, start, end]);
  const todayBookings = data.bookings.filter((x) =>
      overlap(x, today(), add(today(), 1))
    ),
    availableCount = data.properties.filter(
      (p) =>
        !stale(p) &&
        !isStopSell(p, today()) &&
        !todayBookings.some((b) => b.property === p.id)
    ).length;
  const occupied = data.properties.reduce(
    (n, p) =>
      n +
      days.filter((d) =>
        data.bookings.some(
          (b) => b.property === p.id && b.type !== "block" && b.start <= d && d < b.end
        )
      ).length,
    0
  );
  const conflicts = data.bookings.filter(
    (b) =>
      !b.imported &&
      data.bookings.some((x) => x.imported && overlaps(x, b))
  );
  const openP = (x?: Property) => {
    setP(
      x
        ? { ...x, locationUrl: x.locationUrl || findVestaLocation(x.name) }
        : blankP()
    );
    setFormError("");
    setModal("property");
  };
  function computeAutoAmount(
    propId: string,
    startDate: string,
    endDate: string
  ): { amount: string; hint: string } {
    if (!propId || !startDate || !endDate || endDate <= startDate) {
      return { amount: "", hint: "" };
    }
    const nights = Math.max(1, diff(startDate, endDate));
    const prop = dataRef.current.properties.find((x) => x.id === propId);

    // 1) Try PMS basePrice + rules if > 0
    if (prop && (prop.basePrice ?? 0) > 0) {
      let sum = 0;
      for (let i = 0; i < nights; i++) {
        sum += nightlyPrice(prop, add(startDate, i)).amount;
      }
      const cur = prop.currency || "EGP";
      const rounded = Math.round(sum * 100) / 100;
      return {
        amount: `${cur} ${rounded.toLocaleString("en-US")}`,
        hint: `Auto-calculated: ${nights} night(s) from PMS pricing (${cur})`,
      };
    }

    // 2) Fallback: match directly from Vesta Live fetched rows
    const vestaMatch = vestaRows.find(
      (r) =>
        `vesta-${r.id}` === propId ||
        (prop && r.name.toLowerCase() === prop.name.toLowerCase())
    );
    if (vestaMatch && vestaMatch.price_per_night != null && vestaMatch.price_per_night > 0) {
      const nightly =
        vestaCurrency === "EGP"
          ? Math.round(vestaMatch.price_per_night * vestaEgpRate)
          : vestaMatch.price_per_night;
      const total = Math.round(nightly * nights * 100) / 100;
      return {
        amount: `${vestaCurrency} ${total.toLocaleString("en-US")}`,
        hint: `Auto-calculated from Vesta Live: ${nights} night(s) × ${vestaCurrency} ${nightly.toLocaleString("en-US")}/night`,
      };
    }

    return {
      amount: "",
      hint: "No nightly price set for this unit yet (set in Pricing or fetch from Vesta Live).",
    };
  }

  function inferVestaLocation(prop?: Property): string {
    if (!prop) return "all";
    const text = `${prop.area} ${prop.name}`.toLowerCase();
    if (text.includes("gouna")) return "el-gouna";
    if (text.includes("soma")) return "soma-bay";
    if (text.includes("dubai") || text.includes("marina") || text.includes("downtown"))
      return "dubai";
    const seedMatch = vestaRows.find(
      (r) =>
        `vesta-${r.id}` === prop.id ||
        r.name.toLowerCase().trim() === prop.name.toLowerCase().trim()
    );
    if (seedMatch?.destination) {
      const d = seedMatch.destination.toLowerCase();
      if (d.includes("cairo")) return "cairo";
      if (d.includes("gouna")) return "el-gouna";
      if (d.includes("soma")) return "soma-bay";
      if (d.includes("dubai")) return "dubai";
    }
    if (
      text.includes("cairo") ||
      text.includes("zayed") ||
      text.includes("heliopolis") ||
      text.includes("teseen") ||
      text.includes("rehab") ||
      text.includes("cfc") ||
      text.includes("mirada")
    ) {
      return "cairo";
    }
    return "all";
  }

  async function fetchLiveBookingPrice(
    propId: string,
    startDate: string,
    endDate: string
  ) {
    if (!propId || !startDate || !endDate || endDate <= startDate) return;
    const reqId = ++priceReqIdRef.current;
    const prop = dataRef.current.properties.find((x) => x.id === propId);
    const nights = Math.max(1, diff(startDate, endDate));
    setAmountHint(`Fetching live Vesta price (${nights} night${nights > 1 ? "s" : ""})…`);

    try {
      const loc = inferVestaLocation(prop);
      const targets =
        loc === "all" ? ["cairo", "el-gouna", "soma-bay", "dubai"] : [loc];
      const responses = await Promise.all(
        targets.map(async (l) => {
          const r = await fetch("/api/vesta/scrape", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              from_date: startDate,
              to_date: endDate,
              guests: 1,
              location: l,
              include_unavailable: true,
            }),
          });
          if (!r.ok) return [] as VestaRow[];
          const payload = (await r.json()) as { rows?: VestaRow[] };
          return payload.rows || [];
        })
      );

      if (reqId !== priceReqIdRef.current) return;

      const rows = responses.flat();
      const match = rows.find(
        (r) =>
          `vesta-${r.id}` === propId ||
          (prop &&
            r.name.toLowerCase().trim() === prop.name.toLowerCase().trim())
      );

      if (match && match.price_per_night != null && match.price_per_night > 0) {
        const useEgp = (prop?.currency || vestaCurrency) === "EGP";
        const nightly = useEgp
          ? Math.round(match.price_per_night * vestaEgpRate)
          : match.price_per_night;
        const total = Math.round(nightly * nights * 100) / 100;
        const cur = useEgp ? "EGP" : match.currency || "USD";
        const amountStr = `${cur} ${total.toLocaleString("en-US")}`;
        setB((prev) =>
          prev && prev.property === propId ? { ...prev, amount: amountStr } : prev
        );
        setAmountHint(
          `Live from Vesta: ${nights} night(s) × ${cur} ${nightly.toLocaleString("en-US")}/night`
        );
        return;
      }

      // Fallback to PMS pricing if Vesta returned no live price for those dates
      const fallback = computeAutoAmount(propId, startDate, endDate);
      if (fallback.amount) {
        setB((prev) =>
          prev && prev.property === propId
            ? { ...prev, amount: fallback.amount }
            : prev
        );
        setAmountHint(fallback.hint);
      } else {
        setB((prev) =>
          prev && prev.property === propId ? { ...prev, amount: "" } : prev
        );
        setAmountHint("Vesta: No live price / unavailable for these dates.");
      }
    } catch {
      if (reqId !== priceReqIdRef.current) return;
      const fallback = computeAutoAmount(propId, startDate, endDate);
      setAmountHint(fallback.hint || "Could not reach Vesta live pricing.");
    }
  }

  const parseAmountNum = (raw: string): number => {
    const cleaned = String(raw || "").replace(/[^0-9.-]/g, "");
    const n = Number.parseFloat(cleaned);
    return Number.isFinite(n) ? n : 0;
  };

  const compressReceiptFile = (file: File): Promise<string> =>
    new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const img = new Image();
        img.onload = () => {
          const maxSide = 960;
          const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
          const canvas = document.createElement("canvas");
          canvas.width = Math.round(img.width * scale);
          canvas.height = Math.round(img.height * scale);
          const ctx = canvas.getContext("2d");
          if (!ctx) {
            reject(new Error("Canvas unavailable"));
            return;
          }
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          resolve(canvas.toDataURL("image/jpeg", 0.78));
        };
        img.onerror = () => reject(new Error("Invalid image"));
        img.src = String(reader.result || "");
      };
      reader.onerror = () => reject(new Error("Could not read file"));
      reader.readAsDataURL(file);
    });

  const sendGuestEmail = async (
    kind:
      | "booking_confirmation"
      | "payment_confirmed"
      | "payment_link"
      | "registration_card",
    targetBooking: Booking
  ): Promise<{ ok: boolean; error?: string }> => {
    const to = (targetBooking.guestEmail || "").trim();
    if (!to) return { ok: false, error: "Guest email is missing." };
    const prop = dataRef.current.properties.find((x) => x.id === targetBooking.property);
    const currency =
      prop?.currency ||
      dataRef.current.paymentSettings?.currency ||
      "EGP";
    setSendingEmail(true);
    try {
      const res = await fetch("/api/email/send", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          kind,
          bookingId: targetBooking.id,
          to,
          guestName: targetBooking.guest,
          propertyName: prop?.name || "DIVIQ Residence",
          propertyArea: prop?.area || "",
          propertyLocationUrl:
            prop?.locationUrl || (prop ? findVestaLocation(prop.name) : ""),
          start: targetBooking.start,
          end: targetBooking.end,
          amount: targetBooking.amount || "—",
          currency,
          paymentRef: targetBooking.paymentRef || "",
          invoiceNumber: targetBooking.invoiceNumber || "",
          baseUrl: window.location.origin,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        error?: string;
      };
      if (!res.ok || !json.ok) {
        return { ok: false, error: json.error || `HTTP ${res.status}` };
      }
      return { ok: true };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Network error",
      };
    } finally {
      setSendingEmail(false);
    }
  };

  const confirmBookingPayment = async (target: Booking) => {
    const nowIso = new Date().toISOString();
    const confirmed: Booking = {
      ...target,
      paymentStatus: "paid",
      paymentConfirmedAt: nowIso,
    };
    const prop = dataRef.current.properties.find((x) => x.id === target.property);
    const currency =
      prop?.currency ||
      dataRef.current.paymentSettings?.currency ||
      "EGP";
    const existingLedger = dataRef.current.ledger || [];
    const entryId = `ldg-${target.id}`;
    const newEntry: LedgerEntry = {
      id: entryId,
      bookingId: target.id,
      propertyId: target.property,
      propertyName: prop?.name || "Unknown Property",
      guestName: target.guest,
      amount: parseAmountNum(target.amount),
      currency,
      method: target.source || "Direct",
      reference: target.paymentRef || "",
      status: "paid",
      type: "booking_payment",
      date: (target.paymentSubmittedAt || nowIso).slice(0, 10),
      createdAt: target.paymentSubmittedAt || nowIso,
      confirmedAt: nowIso,
      notes: target.notes || "",
    };
    const nextLedger = [
      newEntry,
      ...existingLedger.filter((x) => x.id !== entryId && x.bookingId !== target.id),
    ];
    if (b && b.id === target.id) {
      setB(confirmed);
    }
    const nextData: Data = {
      ...dataRef.current,
      bookings: dataRef.current.bookings.map((x) =>
        x.id === target.id ? confirmed : x
      ),
      ledger: nextLedger,
    };
    const savedOk = await save(nextData);
    if (savedOk && confirmed.guestEmail?.trim()) {
      const emailRes = await sendGuestEmail("payment_confirmed", confirmed);
      if (emailRes.ok) {
        const withEmail: Booking = {
          ...confirmed,
          paymentEmailSentAt: new Date().toISOString(),
        };
        if (b && b.id === target.id) setB(withEmail);
        await save({
          ...dataRef.current,
          bookings: dataRef.current.bookings.map((x) =>
            x.id === target.id ? withEmail : x
          ),
        });
        setNotice(`Payment confirmed & receipt emailed to ${confirmed.guestEmail}.`);
      } else {
        setNotice(`Payment confirmed in ledger. (Email skipped: ${emailRes.error})`);
      }
    } else if (savedOk) {
      setNotice("Payment confirmed and recorded in Accounting Ledger.");
    }
  };

  const scanLedgerRowRef = async (row: LedgerEntry, shot: string) => {
    if (!shot) return;
    setScanningRowId(row.id);
    try {
      const res = await extractPaymentRefFromImage(shot);
      if (!res.ref) {
        setError("Could not detect a reference number from this screenshot. You can enter it via Edit Note.");
        return;
      }
      const curData = dataRef.current;
      const existingIdx = (curData.ledger || []).findIndex(
        (x) => x.id === row.id || (row.bookingId && x.bookingId === row.bookingId)
      );
      let nextLedger: LedgerEntry[];
      if (existingIdx >= 0) {
        nextLedger = (curData.ledger || []).map((x, idx) =>
          idx === existingIdx
            ? { ...x, reference: res.ref, updatedAt: new Date().toISOString() }
            : x
        );
      } else {
        nextLedger = [
          { ...row, id: row.bookingId ? `ldg-${row.bookingId}` : row.id, reference: res.ref, updatedAt: new Date().toISOString() },
          ...(curData.ledger || []),
        ];
      }
      const nextBookings = row.bookingId
        ? curData.bookings.map((bk) =>
            bk.id === row.bookingId ? { ...bk, paymentRef: res.ref } : bk
          )
        : curData.bookings;
      const ok = await save({ ...curData, ledger: nextLedger, bookings: nextBookings });
      if (ok) {
        setNotice(`Extracted Ref # ${res.ref} from screenshot.`);
        setTimeout(() => setNotice(""), 4000);
      }
    } catch {
      setError("Failed to scan screenshot.");
    } finally {
      setScanningRowId(null);
    }
  };

  const openB = (x?: Booking, pid?: string, d?: string) => {
    if (!data.properties.length) {
      openP();
      return;
    }
    setPropQuery("");
    if (x) {
      setB({ ...x });
      setAmountManual(true);
      setAmountHint("");
    } else {
      const targetId = pid || data.properties[0].id;
      const s = d || today();
      const draft = blankB(targetId, s);
      const calc = computeAutoAmount(targetId, draft.start, draft.end);
      setB({ ...draft, amount: calc.amount });
      setAmountManual(false);
      setAmountHint(calc.hint);
      setSendEmailOnSave(true);
      void fetchLiveBookingPrice(targetId, draft.start, draft.end);
    }
    setFormError("");
    setModal("booking");
  };
  const openBlock = (pid?: string, d?: string) => {
    if (!data.properties.length) {
      openP();
      return;
    }
    setPropQuery("");
    setAmountManual(false);
    setAmountHint("");
    setB({
      ...blankB(pid || data.properties[0].id, d || today()),
      type: "block",
      source: "Block",
      blockCategory: "Maintenance",
      guest: "Maintenance",
    });
    setFormError("");
    setModal("booking");
  };
  const openRestriction = (pid?: string, r?: Restriction, d?: string) => {
    if (!data.properties.length) {
      openP();
      return;
    }
    setRestrictionProperty(pid || data.properties[0].id);
    setRestriction(
      r
        ? { ...r }
        : {
            id: id(),
            kind: "minStay",
            start: d || today(),
            end: add(d || today(), 1),
            nights: 2,
            notes: "",
          }
    );
    setFormError("");
    setModal("restriction");
  };
  const saveRestriction = (e: React.FormEvent) => {
    e.preventDefault();
    if (!restriction || !validRestriction(restriction)) {
      setFormError("Enter valid dates and stay length.");
      return;
    }
    void save({
      ...data,
      properties: data.properties.map((x) => ({
        ...x,
        restrictions: [
          ...(x.restrictions || []).filter((r) => r.id !== restriction.id),
          ...(x.id === restrictionProperty ? [restriction] : []),
        ],
      })),
    });
  };
  const deleteRestriction = () => {
    if (!restriction || !confirm("Remove this restriction?")) return;
    void save({
      ...data,
      properties: data.properties.map((x) => ({
        ...x,
        restrictions: (x.restrictions || []).filter((r) => r.id !== restriction.id),
      })),
    });
  };
  const saveP = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!p || !p.name.trim()) return;
    const savedProp = { ...p, name: p.name.trim(), ical: p.ical.trim() };
    const changed =
      savedProp.ical !==
      data.properties.find((x) => x.id === p.id)?.ical;
    const nextData: Data = {
      ...data,
      properties: [
        ...data.properties.filter((x) => x.id !== p.id),
        savedProp,
      ].sort((a, b) => a.name.localeCompare(b.name)),
    };
    const ok = await save(nextData);
    if (ok && changed && savedProp.ical) {
      void syncNow(savedProp.id, nextData);
    }
  };
  const saveB = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!b) return;
    const next = {
      ...b,
      guest: b.guest.trim(),
      guestEmail: b.type === "block" ? undefined : (b.guestEmail || "").trim(),
      blockCategory: b.type === "block" ? b.blockCategory : undefined,
      amount: b.type === "block" ? "" : b.amount,
      source: b.type === "block" ? "Block" : b.source,
    };
    if (!next.guest) {
      setFormError("Enter a headline or guest name.");
      return;
    }
    if (next.end <= next.start) {
      setFormError("Check-out must be after check-in.");
      return;
    }
    if (
      data.bookings.some(
        (x) =>
          x.id !== b.id &&
          x.property === b.property &&
          overlap(x, b.start, b.end)
      )
    ) {
      setFormError("These dates overlap an existing reservation or block.");
      return;
    }
    const old = data.bookings.find((x) => x.id === b.id);
    const property = data.properties.find((x) => x.id === b.property);
    if (
      property &&
      b.type !== "block" &&
      (!old ||
        old.start !== b.start ||
        old.end !== b.end ||
        old.type !== b.type ||
        old.property !== b.property)
    ) {
      const violation = restrictionError(property, b.start, b.end);
      if (violation) {
        setFormError(violation);
        return;
      }
    }
    const ok = await save({
      ...data,
      bookings: [...data.bookings.filter((x) => x.id !== b.id), next],
    });
    if (
      ok &&
      !old &&
      next.type === "direct" &&
      sendEmailOnSave &&
      next.guestEmail?.trim()
    ) {
      const emailRes = await sendGuestEmail("booking_confirmation", next);
      if (emailRes.ok) {
        const stamped: Booking = {
          ...next,
          confirmationEmailSentAt: new Date().toISOString(),
        };
        await save({
          ...dataRef.current,
          bookings: dataRef.current.bookings.map((x) =>
            x.id === next.id ? stamped : x
          ),
        });
        setNotice(`Confirmation email sent to ${next.guestEmail}.`);
      } else {
        setNotice(`Reservation saved. (Email not sent: ${emailRes.error})`);
      }
    }
  };
  const demo = () => {
    const ps = [
      "Aura Residence 101",
      "West Courtyard 2BR",
      "Marina Villa 12",
      "Garden Duplex",
      "City Suite 302",
      "Palm Residence",
    ].map((name, i) => ({
      ...blankP(),
      name,
      area: i < 2 ? "New Cairo" : i < 4 ? "Sheikh Zayed" : "El Gouna",
      company: i < 4 ? "DIVIQ" : "Sample Partner",
      bedrooms: (i % 3) + 1,
      mode: (i > 3 ? "external" : "manual") as Property["mode"],
    }));
    const bs: Booking[] = [];
    [
      [0, 0, 3],
      [0, 6, 4],
      [1, 2, 5],
      [2, 4, 3],
      [3, 1, 2],
      [4, 3, 6],
      [5, 0, 4],
    ].forEach(([i, d, n], k) =>
      bs.push({
        ...blankB(ps[i].id, add(start, d)),
        end: add(start, d + n),
        guest: [
          "Sample guest A",
          "Sample guest B",
          "Sample guest C",
          "Maintenance",
          "Sample guest D",
          "Partner reservation",
          "Partner reservation",
        ][k],
        type: k === 3 ? "block" : i > 3 ? "external" : "direct",
        source: i > 3 ? "Partner" : "Direct",
      })
    );
    void save({ ...data, properties: ps, bookings: bs });
  };
  const exportData = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(
      new Blob(
        [
          JSON.stringify(
            { properties: data.properties, bookings: data.bookings },
            null,
            2
          ),
        ],
        { type: "application/json" }
      )
    );
    a.download = "diviq-backup.json";
    a.click();
    URL.revokeObjectURL(a.href);
  };
  const importData = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      try {
        const parsed = JSON.parse(String(reader.result || "")) as Data;
        if (
          !Array.isArray(parsed.properties) ||
          !Array.isArray(parsed.bookings)
        ) {
          throw new Error("Invalid backup file.");
        }
        void persistWorkspace({
          ...data,
          properties: parsed.properties,
          bookings: parsed.bookings,
        });
        setNotice("Workspace backup imported");
        setTimeout(() => setNotice(""), 3000);
      } catch (err) {
        setError(
          err instanceof Error ? err.message : "Failed to import backup."
        );
      }
    };
    reader.readAsText(file);
    e.target.value = "";
  };

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand-logo-wrap">
          <img src="/diviq-logo.png" alt="DIVIQ Hospitality" />
        </div>
        <div className="navlabel">WORKSPACE</div>
        {[
          ["Timeline", "calendar"],
          ["Properties", "building"],
          ["Reservations", "list"],
          ["Ledger", "list"],
          ["Blocks", "calendar"],
          ["Restrictions", "calendar"],
          ["Pricing", "calendar"],
          ["Calendar sync", "calendar"],
          ["Vesta Live", "globe"],
        ].map(([v, i]) => (
          <button
            key={v}
            className={"nav " + (view === v ? "active" : "")}
            onClick={() => setView(v)}
          >
            <Icons name={i} />
            {v}
          </button>
        ))}
        <div className="bottom">
          <button
            className="nav"
            onClick={() => {
              setPaySettingsForm(
                data.paymentSettings || defaultPaymentSettings()
              );
              setFormError("");
              setModal("paymentSettings");
            }}
            disabled={!ready}
          >
            <Icons name="globe" /> Payment settings
          </button>
          <button className="nav" onClick={exportData} disabled={!ready}>
            <Icons name="download" /> Export backup
          </button>
          <button
            className="nav"
            onClick={() => importInputRef.current?.click()}
            disabled={!ready}
          >
            <Icons name="upload" /> Import backup
          </button>
          <input
            ref={importInputRef}
            type="file"
            accept=".json"
            style={{ display: "none" }}
            onChange={importData}
          />
          <div className="profile">
            <span className="avatar">D</span>
            <div>
              DIVIQ Team<small>PMS + Vesta Live</small>
            </div>
          </div>
        </div>
      </aside>
      <main>
        <header>
          <div>
            <div className="breadcrumb">Workspace / {view}</div>
            <h1>
              {view === "Timeline"
                ? "Availability timeline"
                : view === "Vesta Live"
                  ? "Vesta Live Intelligence"
                  : view}
            </h1>
            <p>
              {view === "Timeline"
                ? "Manage stays, availability and blocks across your portfolio."
                : view === "Properties"
                  ? "Manage your inventory and calendar connections."
                  : view === "Pricing"
                    ? "Set nightly rates and date-based pricing rules."
                    : view === "Calendar sync"
                      ? "Manage import and export calendars per property."
                      : view === "Restrictions"
                        ? "Manage stay limits and arrival, departure and sales restrictions."
                        : view === "Blocks"
                          ? "Manage owner stays, maintenance and unavailable dates."
                          : view === "Vesta Live"
                            ? "Scrape live Vesta Hospitality prices & import properties directly into your PMS."
                            : view === "Ledger"
                              ? "Track all confirmed payments, pending receipts, and transaction screenshots."
                              : "Manage bookings and unavailable dates."}
            </p>
          </div>
          <div className="actions">
            <button
              className="secondary"
              onClick={() => setView("Vesta Live")}
            >
              <Icons name="globe" /> Fetch Vesta Live
            </button>
            <button
              className="secondary"
              disabled={!ready || syncing}
              onClick={() => syncNow()}
            >
              {syncing ? "Syncing…" : "Sync now"}
            </button>
            <button
              className="secondary"
              disabled={!ready || saving}
              onClick={() => openP()}
            >
              <Icons name="plus" /> Property
            </button>
            <button
              className="secondary"
              disabled={!ready || saving}
              onClick={() => openBlock()}
            >
              <Icons name="plus" /> Block unit
            </button>
            <button
              className="primary"
              disabled={!ready || saving}
              onClick={() =>
                view === "Restrictions" ? openRestriction() : openB()
              }
            >
              <Icons name="plus" />{" "}
              {view === "Restrictions" ? "Restriction" : "Reservation"}
            </button>
          </div>
        </header>

        {conflicts.length > 0 && (
          <div className="alert">
            {conflicts.length} manual reservation(s) overlap imported bookings.
            Review the affected dates before confirming stays.
          </div>
        )}
        {data.properties.some(stale) && (
          <div className="alert">
            Some external calendars are unverified or stale. Their availability
            is not confirmed.{" "}
            <button onClick={() => setView("Calendar sync")}>
              Review sync status
            </button>
          </div>
        )}
        {error && (
          <div className="alert">
            {error} <button onClick={() => location.reload()}>Reload</button>
          </div>
        )}
        {notice && (
          <div className="toast">
            <Icons name="check" />
            {notice}
          </div>
        )}

        {view === "Vesta Live" ? (
          <>
            <div className="stats">
              <div className="stat">
                <div className="statlabel">Vesta Properties</div>
                <strong>{vestaFiltered.length}</strong>
                <small>of {vestaRows.length} loaded</small>
              </div>
              <div className="stat">
                <div className="statlabel">Available (Live Price)</div>
                <strong className="green">
                  {vestaFiltered.filter((r) => r.available).length}
                </strong>
                <small>
                  {vestaFiltered.length
                    ? Math.round(
                        (vestaFiltered.filter((r) => r.available).length /
                          vestaFiltered.length) *
                          100
                      ) + "% available"
                    : "—"}
                </small>
              </div>
              <div className="stat">
                <div className="statlabel">Avg Nightly Rate</div>
                <strong>
                  {(() => {
                    const priced = vestaFiltered
                      .map((r) => r.price_per_night)
                      .filter((n): n is number => typeof n === "number");
                    return priced.length
                      ? formatVestaMoney(
                          priced.reduce((a, b) => a + b, 0) / priced.length
                        )
                      : "—";
                  })()}
                </strong>
                <small>Filtered average</small>
              </div>
              <div className="stat">
                <div className="statlabel">Price Range</div>
                <strong>
                  {(() => {
                    const priced = vestaFiltered
                      .map((r) => r.price_per_night)
                      .filter((n): n is number => typeof n === "number");
                    return priced.length
                      ? `${formatVestaMoney(Math.min(...priced))} – ${formatVestaMoney(Math.max(...priced))}`
                      : "—";
                  })()}
                </strong>
                <small>Min – Max nightly</small>
              </div>
            </div>

            <section className="panel">
              <div className="vesta-bar">
                <div className="vesta-controls">
                  <label className="vesta-field">
                    Destination
                    <select
                      value={vestaLoc}
                      onChange={(e) => setVestaLoc(e.target.value)}
                    >
                      <option value="all">All Destinations</option>
                      <option value="cairo">Cairo</option>
                      <option value="el-gouna">El Gouna</option>
                      <option value="soma-bay">Soma Bay</option>
                      <option value="dubai">Dubai</option>
                    </select>
                  </label>
                  <label className="vesta-field">
                    Check-in
                    <input
                      type="date"
                      value={vestaFrom}
                      onChange={(e) => setVestaFrom(e.target.value)}
                    />
                  </label>
                  <label className="vesta-field">
                    Check-out
                    <input
                      type="date"
                      value={vestaTo}
                      onChange={(e) => setVestaTo(e.target.value)}
                    />
                  </label>
                  <label className="vesta-field" style={{ width: 80 }}>
                    Guests
                    <input
                      type="number"
                      min={1}
                      max={20}
                      value={vestaGuests}
                      onChange={(e) =>
                        setVestaGuests(Number(e.target.value) || 2)
                      }
                    />
                  </label>
                </div>
                <div className="vesta-actions">
                  <span
                    className={
                      "vesta-status " + (vestaStatus.type || "")
                    }
                  >
                    {vestaStatus.text}
                  </span>
                  <button
                    className="secondary"
                    disabled={vestaScraping !== ""}
                    onClick={() => scrapeVesta(true)}
                  >
                    {vestaScraping === "all"
                      ? "Scraping All…"
                      : "Scrape All (No Filters)"}
                  </button>
                  <button
                    className="primary"
                    disabled={vestaScraping !== ""}
                    onClick={() => scrapeVesta(false)}
                  >
                    {vestaScraping === "avail"
                      ? "Scraping…"
                      : "Scrape Now (Available)"}
                  </button>
                </div>
              </div>

              <div className="filters">
                <div className="search">
                  <Icons name="search" />
                  <input
                    placeholder="Search Vesta properties, area, SKU…"
                    value={vestaSearch}
                    onChange={(e) => setVestaSearch(e.target.value)}
                  />
                </div>
                <select
                  aria-label="Filter destination"
                  value={vestaDest}
                  onChange={(e) => setVestaDest(e.target.value)}
                >
                  <option value="all">All loaded destinations</option>
                  {[
                    ...new Set(
                      vestaRows.map((r) => r.destination || "Other")
                    ),
                  ]
                    .sort()
                    .map((d) => (
                      <option key={d} value={d}>
                        {d}
                      </option>
                    ))}
                </select>
                <select
                  aria-label="Currency"
                  value={vestaCurrency}
                  onChange={(e) =>
                    setVestaCurrency(e.target.value as "USD" | "EGP")
                  }
                >
                  <option value="USD">USD ($)</option>
                  <option value="EGP">EGP (E£)</option>
                </select>
                {vestaCurrency === "EGP" && (
                  <input
                    type="number"
                    style={{ width: 72 }}
                    value={vestaEgpRate}
                    onChange={(e) =>
                      setVestaEgpRate(Number(e.target.value) || 50)
                    }
                    title="USD to EGP rate"
                  />
                )}
                <label className="availability">
                  <input
                    type="checkbox"
                    checked={vestaAvailOnly}
                    onChange={(e) => setVestaAvailOnly(e.target.checked)}
                  />{" "}
                  With live price only
                </label>
                <button className="secondary" onClick={exportVestaCsv}>
                  <Icons name="download" /> Export CSV
                </button>
                <button
                  className="primary"
                  onClick={() => importVestaToPms(vestaFiltered)}
                  disabled={!vestaFiltered.length}
                >
                  <Icons name="plus" /> Import {vestaFiltered.length} to PMS
                </button>
              </div>

              <div className="tablewrap">
                <table>
                  <thead>
                    <tr>
                      <th>Apartment</th>
                      <th>Destination</th>
                      <th>Area</th>
                      <th>Bedrooms</th>
                      <th>Status</th>
                      <th>Nightly</th>
                      <th>Stay Total</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {vestaFiltered.map((r) => (
                      <tr key={r.id}>
                        <td>
                          <b>{r.name}</b>
                          {r.sku && (
                            <small className="mutedblock">SKU: {r.sku}</small>
                          )}
                        </td>
                        <td>{r.destination || "—"}</td>
                        <td>{r.area || "—"}</td>
                        <td>{r.bedrooms || "—"}</td>
                        <td>
                          <span
                            className={"tag " + (r.available ? "ok" : "warn")}
                          >
                            {r.available ? "Available" : "No price"}
                          </span>
                        </td>
                        <td>
                          <b>{formatVestaMoney(r.price_per_night)}</b>
                        </td>
                        <td>{formatVestaMoney(r.total_price)}</td>
                        <td>
                          <button
                            className="secondary"
                            onClick={() => importVestaToPms([r])}
                          >
                            + PMS
                          </button>{" "}
                          {r.url && (
                            <a
                              className="secondary linklike"
                              href={r.url}
                              target="_blank"
                              rel="noreferrer"
                            >
                              View
                            </a>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
                {!vestaFiltered.length && (
                  <div className="empty">
                    No Vesta properties match your current filters.
                  </div>
                )}
              </div>
            </section>
          </>
        ) : (
          <>
            <div className="stats">
              {[
                {
                  name: "Properties",
                  value: data.properties.length,
                  detail: "Total inventory",
                },
                {
                  name: "Available today",
                  value: availableCount,
                  detail: "Ready to book",
                },
                {
                  name: "Reserved today",
                  value: new Set(
                    todayBookings
                      .filter((x) => x.type !== "block")
                      .map((x) => x.property)
                  ).size,
                  detail: "Active stays",
                },
                {
                  name: "Occupancy",
                  value: data.properties.length
                    ? Math.round(
                        (occupied / (data.properties.length * span)) * 100
                      ) + "%"
                    : "—",
                  detail: "Selected period",
                },
              ].map((s, i) => (
                <div className="stat" key={s.name}>
                  <div className="statlabel">{s.name}</div>
                  <strong className={i === 1 ? "green" : ""}>
                    {ready ? s.value : "—"}
                  </strong>
                  <small>{s.detail}</small>
                </div>
              ))}
            </div>
            <section className="panel">
              <div className="filters">
                <div className="search">
                  <Icons name="search" />
                  <input
                    placeholder="Search properties…"
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                </div>
                <select
                  aria-label="Management type"
                  value={mode}
                  onChange={(e) => setMode(e.target.value)}
                >
                  <option value="all">All management types</option>
                  <option value="manual">Manual</option>
                  <option value="external">External</option>
                </select>
                <select
                  aria-label="Area"
                  value={area}
                  onChange={(e) => setArea(e.target.value)}
                >
                  <option value="all">All areas</option>
                  {[
                    ...new Set(data.properties.map((x) => x.area).filter(Boolean)),
                  ]
                    .sort()
                    .map((a) => (
                      <option key={a}>{a}</option>
                    ))}
                </select>
                <label className="availability">
                  <input
                    type="checkbox"
                    checked={available}
                    onChange={(e) => setAvailable(e.target.checked)}
                  />{" "}
                  Available only
                </label>
              </div>
              {available && (
                <div className="range">
                  <label>
                    Check-in{" "}
                    <input
                      type="date"
                      value={arrival}
                      onChange={(e) => setArrival(e.target.value)}
                    />
                  </label>
                  <label>
                    Check-out{" "}
                    <input
                      type="date"
                      value={departure}
                      onChange={(e) => setDeparture(e.target.value)}
                    />
                  </label>
                  <button
                    className="secondary"
                    onClick={() => {
                      setStart(arrival);
                      setSpan(
                        Math.min(60, Math.max(7, diff(arrival, departure)))
                      );
                    }}
                  >
                    Show dates
                  </button>
                  {arrival >= departure && (
                    <span className="error">Invalid date range</span>
                  )}
                </div>
              )}
              {(view === "Timeline" || view === "Pricing") && (
                <>
                  <div className="period">
                    <div className="datecontrols">
                      <button
                        className="iconbtn"
                        aria-label="Previous period"
                        onClick={() => setStart(add(start, -span))}
                      >
                        <Icons name="left" />
                      </button>
                      <button
                        className="iconbtn"
                        aria-label="Next period"
                        onClick={() => setStart(add(start, span))}
                      >
                        <Icons name="right" />
                      </button>
                      <button
                        className="secondary"
                        onClick={() => setStart(today())}
                      >
                        Today
                      </button>
                      <h2>
                        {fmt(start, { day: "numeric", month: "short" })} –{" "}
                        {fmt(add(end, -1), {
                          day: "numeric",
                          month: "short",
                          year: "numeric",
                        })}
                      </h2>
                    </div>
                    <div className="datecontrols">
                      <input
                        aria-label="Start date"
                        type="date"
                        value={start}
                        onChange={(e) =>
                          e.target.value && setStart(e.target.value)
                        }
                      />
                      {view === "Pricing" && (
                        <>
                          {yearUpdating ? (
                            <button
                              className="secondary"
                              onClick={stopYearPricingUpdate}
                            >
                              Stop ({yearProgress.done}/{yearProgress.total})
                            </button>
                          ) : (
                            <button
                              className="primary"
                              onClick={startYearPricingUpdate}
                              title="Fetch 365-day live Vesta prices (visible month first)"
                            >
                              Update 365d Prices
                            </button>
                          )}
                        </>
                      )}
                      <select
                        aria-label="Timeline length"
                        value={span}
                        onChange={(e) => setSpan(Number(e.target.value))}
                      >
                        {[
                          7,
                          14,
                          30,
                          ...([7, 14, 30].includes(span) ? [] : [span]),
                        ].map((n) => (
                          <option key={n} value={n}>
                            {n} days
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                  {view === "Pricing" && (yearUpdating || yearPricing.updatedAt) && (
                    <div className="pricing-sync-bar">
                      {yearUpdating ? (
                        <>
                          <span>
                            {yearProgress.phase} ({yearProgress.done} /{" "}
                            {yearProgress.total} days)
                          </span>
                          <div className="pricing-progress">
                            <div
                              style={{
                                width: `${Math.round((yearProgress.done / Math.max(1, yearProgress.total)) * 100)}%`,
                              }}
                            />
                          </div>
                        </>
                      ) : (
                        <span className="muted">
                          Vesta 365d cache synced:{" "}
                          {new Date(yearPricing.updatedAt).toLocaleString()} ·{" "}
                          {Object.keys(yearPricing.prices).length} properties
                        </span>
                      )}
                    </div>
                  )}
                  <div
                    className="timeline-wrap"
                    ref={timelineWrapRef}
                    onScroll={handleTimelineScroll}
                  >
                    <div
                      className="timeline"
                      style={{ minWidth: 260 + span * 65 }}
                    >
                      <div className="timeline-head">
                        <div className="unithead">
                          PROPERTY <span>{filtered.length}</span>
                        </div>
                        <div
                          className="daygrid"
                          style={{
                            gridTemplateColumns: "repeat(" + span + ",1fr)",
                          }}
                        >
                          {days.map((d) => (
                            <div
                              key={d}
                              className={
                                "day " +
                                (d === today() ? "today" : "") +
                                (["Fri", "Sat"].includes(
                                  fmt(d, { weekday: "short" })
                                )
                                  ? " weekend"
                                  : "")
                              }
                            >
                              <small>{fmt(d, { weekday: "short" })}</small>
                              <b>{fmt(d, { day: "numeric" })}</b>
                            </div>
                          ))}
                        </div>
                      </div>
                      {(() => {
                        const startIdx = Math.max(
                          0,
                          Math.floor(scrollState.top / ROW_HEIGHT) - 5
                        );
                        const endIdx = Math.min(
                          filtered.length,
                          Math.ceil(
                            (scrollState.top + scrollState.height) / ROW_HEIGHT
                          ) + 5
                        );
                        const topPad = startIdx * ROW_HEIGHT;
                        const bottomPad = Math.max(
                          0,
                          (filtered.length - endIdx) * ROW_HEIGHT
                        );
                        const todayStr = today();
                        const conflictIds = new Set(conflicts.map((c) => c.id));
                        return (
                          <>
                            {topPad > 0 && <div style={{ height: topPad }} />}
                            {filtered.slice(startIdx, endIdx).map((x) => (
                              <TimelinePropertyRow
                                key={x.id}
                                x={x}
                                view={view}
                                days={days}
                                start={start}
                                span={span}
                                todayStr={todayStr}
                                isStale={stale(x)}
                                propBookings={visibleBookingsByProp.get(x.id) || []}
                                conflictIds={conflictIds}
                                allConflicts={conflicts}
                                vestaPropPrices={
                                  yearPricing.prices[normalizePropName(x.name)]
                                }
                                vestaMin2Prices={
                                  yearPricing.min2Prices?.[normalizePropName(x.name)]
                                }
                                yearDayUpdatedAt={yearPricing.dayUpdatedAt}
                                vestaEgpRate={vestaEgpRate}
                                onOpenProp={openP}
                                onOpenPrice={openPrice}
                                onOpenBooking={openB}
                                onOpenRestriction={openRestriction}
                                diffFn={diff}
                              />
                            ))}
                            {bottomPad > 0 && (
                              <div style={{ height: bottomPad }} />
                            )}
                          </>
                        );
                      })()}
                    </div>
                  </div>
                  {view === "Timeline" ? (
                    <div className="legend">
                      <span>
                        <i className="direct" /> Direct reservation
                      </span>
                      <span>
                        <i className="external" /> External reservation
                      </span>
                      <span>
                        <i className="block" /> Blocked
                      </span>
                      <span>
                        <i className="free" /> Available
                      </span>
                      <span>
                        <i className="stopped" /> Stop sell
                      </span>
                      <span>
                        <i className="restriction-key" /> Stay restriction
                      </span>
                      <span className="hint">
                        Click any free date to add a reservation
                      </span>
                    </div>
                  ) : (
                    <div className="legend">
                      <span>
                        <i className="free" /> Base nightly rate
                      </span>
                      <span>
                        <i className="adjusted" /> Pricing rule applied
                      </span>
                      <span className="hint">
                        Click a date to adjust its price or a property to edit
                        base price and rules.
                      </span>
                    </div>
                  )}
                </>
              )}
              {view === "Properties" && filtered.length > 0 && (
                <div className="tablewrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Property</th>
                        <th>Area</th>
                        <th>Company</th>
                        <th>Bedrooms</th>
                        <th>Management</th>
                        <th>Calendar link</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {filtered.map((x) => (
                        <tr key={x.id}>
                          <td>
                            <b>{x.name}</b>
                          </td>
                          <td>{x.area || "—"}</td>
                          <td>{x.company || "—"}</td>
                          <td>{x.bedrooms}</td>
                          <td>
                            <span className="tag">
                              {x.mode === "manual" ? "Manual" : "External"}
                            </span>
                          </td>
                          <td>{syncLabel(x)}</td>
                          <td>
                            <button
                              className="secondary"
                              onClick={() => openP(x)}
                            >
                              Edit
                            </button>{" "}
                            <button
                              className="secondary"
                              onClick={() => openCalendar(x)}
                            >
                              iCal
                            </button>{" "}
                            <button
                              className="secondary"
                              onClick={() => openPrice(x)}
                            >
                              Pricing
                            </button>{" "}
                            <button
                              className="secondary"
                              onClick={() => openBlock(x.id)}
                            >
                              Block
                            </button>{" "}
                            <button
                              className="secondary"
                              onClick={() => openRestriction(x.id)}
                            >
                              Restriction
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {view === "Calendar sync" && (
                <>
                  <div className="sync-intro">
                    <div>
                      <h2>Calendar connections</h2>
                      <p>
                        Syncs external iCal feeds directly on demand. Provider
                        update delays may vary.
                      </p>
                    </div>
                    <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                      <button
                        className="secondary"
                        disabled={!ready || syncing}
                        onClick={() => {
                          setBulkIcalText("");
                          setBulkCreateMissing(false);
                          setFormError("");
                          setModal("bulkIcal");
                        }}
                      >
                        <Icons name="upload" /> Bulk Import iCal
                      </button>
                      <button
                        className="primary"
                        disabled={syncing || !ready}
                        onClick={() => syncNow()}
                      >
                        {syncing ? "Refreshing…" : "Refresh all feeds"}
                      </button>
                    </div>
                  </div>
                  <div className="tablewrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Property</th>
                          <th>Import</th>
                          <th>Last successful sync</th>
                          <th>Imported stays</th>
                          <th>Export</th>
                          <th />
                        </tr>
                      </thead>
                      <tbody>
                        {filtered.map((x) => (
                          <tr key={x.id}>
                            <td>
                              <b>{x.name}</b>
                              <small className="mutedblock">{x.area}</small>
                            </td>
                            <td>
                              <span
                                className={
                                  "tag " +
                                  (stale(x) ? "warn" : x.ical ? "ok" : "")
                                }
                              >
                                {syncLabel(x)}
                              </span>
                              {data.calendar?.[x.id]?.error && (
                                <small className="mutedblock wraperror">
                                  {data.calendar[x.id].error}
                                </small>
                              )}
                            </td>
                            <td>{syncTime(data.calendar?.[x.id]?.lastSuccess)}</td>
                            <td>{data.calendar?.[x.id]?.count || 0}</td>
                            <td>
                              <button
                                className="secondary"
                                onClick={() =>
                                  x.exportToken ? copyFeed(x) : openCalendar(x)
                                }
                              >
                                {copied === x.id
                                  ? "Copied!"
                                  : x.exportToken
                                    ? "Copy iCal link"
                                    : "Generate link"}
                              </button>
                            </td>
                            <td>
                              <button
                                className="secondary"
                                onClick={() => openCalendar(x)}
                              >
                                Configure
                              </button>
                              {x.ical && (
                                <button
                                  className="secondary"
                                  disabled={syncing}
                                  onClick={() => syncNow(x.id)}
                                >
                                  Sync
                                </button>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
              {view === "Restrictions" && ready && (
                <>
                  <div className="sync-intro">
                    <div>
                      <h2>Booking restrictions</h2>
                      <p>
                        Apply to new or changed manual reservations. Stop sell
                        also blocks availability in exported iCal; other
                        restrictions are internal only.
                      </p>
                    </div>
                    <button
                      className="primary"
                      onClick={() => openRestriction()}
                    >
                      + Add restriction
                    </button>
                  </div>
                  <div className="tablewrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Property</th>
                          <th>Restriction</th>
                          <th>From</th>
                          <th>Until (exclusive)</th>
                          <th>Notes</th>
                          <th />
                        </tr>
                      </thead>
                      <tbody>
                        {filtered.flatMap((x) =>
                          (x.restrictions || []).map((r) => (
                            <tr key={r.id}>
                              <td>
                                <b>{x.name}</b>
                              </td>
                              <td>
                                <span
                                  className={
                                    "tag " +
                                    (r.kind === "stopSell" ? "warn" : "")
                                  }
                                >
                                  {restrictionLabels[r.kind]}{" "}
                                  {["minStay", "maxStay"].includes(r.kind)
                                    ? r.nights + " nights"
                                    : ""}
                                </span>
                              </td>
                              <td>{r.start}</td>
                              <td>{r.end}</td>
                              <td>{r.notes || "—"}</td>
                              <td>
                                <button
                                  className="secondary"
                                  onClick={() => openRestriction(x.id, r)}
                                >
                                  Edit
                                </button>
                              </td>
                            </tr>
                          ))
                        )}
                      </tbody>
                    </table>
                    {filtered.every((x) => !x.restrictions?.length) && (
                      <div className="empty">No restrictions yet.</div>
                    )}
                  </div>
                </>
              )}
              {view === "Blocks" && ready && (
                <>
                  <div className="sync-intro">
                    <div>
                      <h2>Blocked units</h2>
                      <p>
                        Blocked nights are unavailable and excluded from
                        occupied stays.
                      </p>
                    </div>
                    <button className="primary" onClick={() => openBlock()}>
                      + Block unit
                    </button>
                  </div>
                  <div className="tablewrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Headline</th>
                          <th>Property</th>
                          <th>Category</th>
                          <th>From</th>
                          <th>Until (exclusive)</th>
                          <th>Reason / notes</th>
                          <th />
                        </tr>
                      </thead>
                      <tbody>
                        {data.bookings
                          .filter(
                            (b) =>
                              b.type === "block" &&
                              filtered.some((p) => p.id === b.property)
                          )
                          .sort((a, b) => a.start.localeCompare(b.start))
                          .map((b) => (
                            <tr key={b.id}>
                              <td>
                                <b>{b.guest}</b>
                              </td>
                              <td>
                                {
                                  data.properties.find(
                                    (p) => p.id === b.property
                                  )?.name
                                }
                              </td>
                              <td>{b.blockCategory || "Blocked"}</td>
                              <td>{b.start}</td>
                              <td>{b.end}</td>
                              <td>{b.notes || "—"}</td>
                              <td>
                                <button
                                  className="secondary"
                                  onClick={() => openB(b)}
                                >
                                  Edit
                                </button>
                              </td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                    {!data.bookings.some(
                      (b) =>
                        b.type === "block" &&
                        filtered.some((p) => p.id === b.property)
                    ) && <div className="empty">No blocked units yet.</div>}
                  </div>
                </>
              )}
              {view === "Reservations" && (
                <div className="tablewrap">
                  <table>
                    <thead>
                      <tr>
                        <th>Guest / Block</th>
                        <th>Property</th>
                        <th>Check-in</th>
                        <th>Check-out</th>
                        <th>Source</th>
                        <th>Amount</th>
                        <th>Direct Tools</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {data.bookings
                        .filter((b) =>
                          filtered.some((p) => p.id === b.property)
                        )
                        .sort((a, b) => a.start.localeCompare(b.start))
                        .map((b) => {
                          const pStat = b.paymentStatus || "unpaid";
                          return (
                          <tr key={b.id}>
                            <td>
                              <b>{b.guest}</b>
                            </td>
                            <td>
                              {
                                data.properties.find((p) => p.id === b.property)
                                  ?.name
                              }
                            </td>
                            <td>{b.start}</td>
                            <td>{b.end}</td>
                            <td>
                              <span className="tag">
                                {b.type === "block"
                                  ? b.blockCategory || "Blocked"
                                  : b.source || b.type}
                              </span>
                            </td>
                            <td>{b.amount || "—"}</td>
                            <td>
                              {b.type === "direct" ? (
                                <div className="smallactions">
                                  <span
                                    className="tag"
                                    style={{
                                      background:
                                        pStat === "paid"
                                          ? "#e8f8f0"
                                          : pStat === "pending_verification"
                                            ? "#eef0ff"
                                            : "#fef5e6",
                                      color:
                                        pStat === "paid"
                                          ? "#0b7a4b"
                                          : pStat === "pending_verification"
                                            ? "#3b42d6"
                                            : "#a65e00",
                                    }}
                                  >
                                    {pStat === "paid"
                                      ? "Paid"
                                      : pStat === "pending_verification"
                                        ? "Verify receipt"
                                        : "Unpaid"}
                                  </span>
                                  {b.regSignature && (
                                    <span
                                      className="tag"
                                      style={{
                                        background: "#e8f8f0",
                                        color: "#0b7a4b",
                                      }}
                                    >
                                      Signed
                                    </span>
                                  )}
                                  <a
                                    className="secondary"
                                    href={`/pay/${b.id}`}
                                    target="_blank"
                                    rel="noreferrer"
                                    style={{
                                      padding: "4px 8px",
                                      fontSize: 11,
                                      textDecoration: "none",
                                    }}
                                  >
                                    Pay
                                  </a>
                                  <a
                                    className="secondary"
                                    href={`/reg/${b.id}`}
                                    target="_blank"
                                    rel="noreferrer"
                                    style={{
                                      padding: "4px 8px",
                                      fontSize: 11,
                                      textDecoration: "none",
                                    }}
                                  >
                                    Reg
                                  </a>
                                  <a
                                    className="secondary"
                                    href={`/invoice/${b.id}`}
                                    target="_blank"
                                    rel="noreferrer"
                                    style={{
                                      padding: "4px 8px",
                                      fontSize: 11,
                                      textDecoration: "none",
                                    }}
                                  >
                                    PDF
                                  </a>
                                </div>
                              ) : (
                                "—"
                              )}
                            </td>
                            <td>
                              <button
                                className="secondary"
                                onClick={() => openB(b)}
                              >
                                {b.imported ? "View" : "Edit"}
                              </button>
                            </td>
                          </tr>
                          );
                        })}
                    </tbody>
                  </table>
                  {!data.bookings.length && data.properties.length > 0 && (
                    <div className="empty">
                      No reservations yet. Add your first reservation.
                    </div>
                  )}
                </div>
              )}
              {view === "Ledger" && (() => {
                const allLedger = data.ledger || [];
                const pendingBookings = data.bookings.filter(
                  (bk) => bk.type === "direct" && bk.paymentStatus === "pending_verification"
                );
                const paidBookingsMissingLedger = data.bookings.filter(
                  (bk) =>
                    bk.type === "direct" &&
                    bk.paymentStatus === "paid" &&
                    !allLedger.some((l) => l.bookingId === bk.id)
                );
                const combinedPaidEntries: LedgerEntry[] = [
                  ...allLedger,
                  ...paidBookingsMissingLedger.map((bk): LedgerEntry => {
                    const prop = data.properties.find((pr) => pr.id === bk.property);
                    return {
                      id: `ldg-${bk.id}`,
                      bookingId: bk.id,
                      propertyId: bk.property,
                      propertyName: prop?.name || "Property",
                      guestName: bk.guest,
                      amount: parseAmountNum(bk.amount),
                      currency: prop?.currency || data.paymentSettings?.currency || "EGP",
                      method: bk.source || "Direct",
                      reference: bk.paymentRef || "",
                      status: "paid",
                      type: "booking_payment",
                      date: (bk.paymentConfirmedAt || bk.paymentSubmittedAt || bk.start).slice(0, 10),
                      createdAt: bk.paymentSubmittedAt || bk.start,
                      confirmedAt: bk.paymentConfirmedAt,
                      notes: bk.notes || "",
                    };
                  }),
                ].sort((a, c) => c.date.localeCompare(a.date) || c.createdAt.localeCompare(a.createdAt));

                const pendingAsEntries: LedgerEntry[] = pendingBookings.map((bk) => {
                  const prop = data.properties.find((pr) => pr.id === bk.property);
                  return {
                    id: `pending-${bk.id}`,
                    bookingId: bk.id,
                    propertyId: bk.property,
                    propertyName: prop?.name || "Property",
                    guestName: bk.guest,
                    amount: parseAmountNum(bk.amount),
                    currency: prop?.currency || data.paymentSettings?.currency || "EGP",
                    method: bk.source || "Direct",
                    reference: bk.paymentRef || "",
                    status: "pending_verification",
                    type: "booking_payment",
                    date: (bk.paymentSubmittedAt || bk.start).slice(0, 10),
                    createdAt: bk.paymentSubmittedAt || bk.start,
                    notes: bk.notes || "",
                  };
                });

                const allRows = [...pendingAsEntries, ...combinedPaidEntries];
                const filteredRows = allRows.filter((row) => {
                  if (ledgerProp !== "all" && row.propertyId !== ledgerProp) return false;
                  if (ledgerType !== "all" && row.type !== ledgerType) return false;
                  if (ledgerStatus !== "all" && row.status !== ledgerStatus) return false;
                  if (ledgerFrom && row.date < ledgerFrom) return false;
                  if (ledgerTo && row.date > ledgerTo) return false;
                  if (ledgerQuery.trim()) {
                    const q = ledgerQuery.trim().toLowerCase();
                    const hit =
                      row.guestName.toLowerCase().includes(q) ||
                      row.reference.toLowerCase().includes(q) ||
                      row.propertyName.toLowerCase().includes(q) ||
                      row.method.toLowerCase().includes(q) ||
                      (row.notes || "").toLowerCase().includes(q) ||
                      (row.reasonCategory || "").toLowerCase().includes(q);
                    if (!hit) return false;
                  }
                  return true;
                });

                const settledRows = combinedPaidEntries.filter((r) => r.status !== "pending_verification");
                const grossCollected = settledRows
                  .filter((r) => r.type === "booking_payment" || r.type === "manual_income" || (r.type === "adjustment" && r.amount >= 0))
                  .filter((r) => r.status !== "refunded" && r.status !== "cancelled_retained")
                  .reduce((acc, r) => acc + r.amount, 0);
                const totalRetained = settledRows
                  .filter((r) => r.type === "forfeited_cancellation" || r.status === "cancelled_retained")
                  .reduce((acc, r) => acc + Math.abs(r.amount), 0);
                const totalRefunded = settledRows
                  .filter((r) => r.type === "refund" || r.status === "refunded")
                  .reduce((acc, r) => acc + Math.abs(r.amount), 0);
                const totalExpenses = settledRows
                  .filter((r) => r.type === "expense")
                  .reduce((acc, r) => acc + Math.abs(r.amount), 0);
                const netBalance = settledRows.reduce((acc, r) => acc + signedLedgerAmount(r), 0);
                const totalPending = pendingAsEntries.reduce((acc, r) => acc + r.amount, 0);
                const defaultCur = data.paymentSettings?.currency || "EGP";

                const exportLedgerCsv = () => {
                  const headers = [
                    "Date",
                    "Guest / Payee",
                    "Property",
                    "Category / Type",
                    "Method",
                    "Reference #",
                    "Signed Amount",
                    "Currency",
                    "Status",
                    "Has Screenshot",
                    "Reason Category",
                    "Reason / Accounting Notes",
                  ];
                  const csvEscape = (v: string | number) => `"${String(v ?? "").replaceAll('"', '""')}"`;
                  const filteredNet = filteredRows
                    .filter((r) => r.status !== "pending_verification")
                    .reduce((acc, r) => acc + signedLedgerAmount(r), 0);
                  const lines = [
                    headers.join(","),
                    ...filteredRows.map((row) => {
                      const linked = row.bookingId ? data.bookings.find((bk) => bk.id === row.bookingId) : undefined;
                      const hasShot = Boolean(row.receiptImage || linked?.paymentReceipt);
                      return [
                        row.date,
                        row.guestName,
                        row.propertyName,
                        LEDGER_TYPE_LABELS[row.type] || row.type,
                        row.method,
                        row.reference,
                        signedLedgerAmount(row),
                        row.currency,
                        LEDGER_STATUS_META[row.status]?.label || row.status,
                        hasShot ? "Yes" : "No",
                        row.reasonCategory || "",
                        row.notes || "",
                      ].map(csvEscape).join(",");
                    }),
                    ["", "TOTAL NET (SETTLED)", "", "", "", "", filteredNet, defaultCur, "", "", "", `${filteredRows.length} rows`].map(csvEscape).join(","),
                  ].join("\r\n");
                  const blob = new Blob(["\uFEFF" + lines], { type: "text/csv;charset=utf-8;" });
                  const url = URL.createObjectURL(blob);
                  const a = document.createElement("a");
                  a.href = url;
                  a.download = `diviq-accounting-ledger-${today()}.csv`;
                  a.click();
                  URL.revokeObjectURL(url);
                };

                return (
                  <div style={{ display: "grid", gap: 16 }}>
                    {/* KPI Cards */}
                    <div style={{ display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(185px, 1fr))", gap: 12 }}>
                      <div className="tablecard" style={{ padding: 16 }}>
                        <div style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", color: "#71717a", letterSpacing: "0.06em" }}>
                          Gross Collected
                        </div>
                        <div style={{ fontSize: 22, fontWeight: 800, marginTop: 6, color: "#0b7a4b" }}>
                          +{grossCollected.toLocaleString()} {defaultCur}
                        </div>
                        <div style={{ fontSize: 12, color: "#71717a", marginTop: 4 }}>
                          Paid bookings &amp; income
                        </div>
                      </div>
                      <div className="tablecard" style={{ padding: 16 }}>
                        <div style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", color: "#71717a", letterSpacing: "0.06em" }}>
                          Cancelled (Retained)
                        </div>
                        <div style={{ fontSize: 22, fontWeight: 800, marginTop: 6, color: "#92400e" }}>
                          +{totalRetained.toLocaleString()} {defaultCur}
                        </div>
                        <div style={{ fontSize: 12, color: "#71717a", marginTop: 4 }}>
                          Forfeited / policy violations
                        </div>
                      </div>
                      <div className="tablecard" style={{ padding: 16 }}>
                        <div style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", color: "#71717a", letterSpacing: "0.06em" }}>
                          Refunded
                        </div>
                        <div style={{ fontSize: 22, fontWeight: 800, marginTop: 6, color: "#b42318" }}>
                          -{totalRefunded.toLocaleString()} {defaultCur}
                        </div>
                        <div style={{ fontSize: 12, color: "#71717a", marginTop: 4 }}>
                          Returned to guests
                        </div>
                      </div>
                      <div className="tablecard" style={{ padding: 16 }}>
                        <div style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", color: "#71717a", letterSpacing: "0.06em" }}>
                          Expenses / Payouts
                        </div>
                        <div style={{ fontSize: 22, fontWeight: 800, marginTop: 6, color: "#52525b" }}>
                          -{totalExpenses.toLocaleString()} {defaultCur}
                        </div>
                        <div style={{ fontSize: 12, color: "#71717a", marginTop: 4 }}>
                          Owner payouts &amp; costs
                        </div>
                      </div>
                      <div className="tablecard" style={{ padding: 16, border: "1.5px solid #18181b" }}>
                        <div style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", color: "#71717a", letterSpacing: "0.06em" }}>
                          Net Balance
                        </div>
                        <div style={{ fontSize: 22, fontWeight: 800, marginTop: 6, color: netBalance >= 0 ? "#18181b" : "#b42318" }}>
                          {netBalance.toLocaleString()} {defaultCur}
                        </div>
                        <div style={{ fontSize: 12, color: "#71717a", marginTop: 4 }}>
                          {settledRows.length} settled · {totalPending.toLocaleString()} pending
                        </div>
                      </div>
                      <div className="tablecard" style={{ padding: 16, display: "flex", flexDirection: "column", justifyContent: "space-between", gap: 8 }}>
                        <div style={{ fontSize: 11, fontWeight: 700, textTransform: "uppercase", color: "#71717a", letterSpacing: "0.06em" }}>
                          Ledger Actions
                        </div>
                        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
                          <button
                            type="button"
                            className="primary"
                            onClick={() =>
                              setManualLedger({
                                propertyId: data.properties[0]?.id || "",
                                guestName: "",
                                amount: "",
                                method: "InstaPay",
                                reference: "",
                                date: today(),
                                type: "manual_income",
                                notes: "",
                                receiptImage: "",
                              })
                            }
                          >
                            <Icons name="plus" /> Add Entry
                          </button>
                          <button type="button" className="secondary" onClick={exportLedgerCsv}>
                            <Icons name="download" /> Export Excel CSV
                          </button>
                        </div>
                      </div>
                    </div>

                    {/* Pending Verification Queue */}
                    {pendingBookings.length > 0 && (
                      <div className="tablecard" style={{ padding: 16, borderColor: "#c7d2fe", background: "#f8f9ff" }}>
                        <div style={{ fontSize: 13, fontWeight: 700, marginBottom: 10, color: "#1e1b4b" }}>
                          Pending Verification Queue ({pendingBookings.length})
                        </div>
                        <div style={{ display: "grid", gap: 10 }}>
                          {pendingBookings.map((bk) => {
                            const prop = data.properties.find((pr) => pr.id === bk.property);
                            return (
                              <div
                                key={bk.id}
                                style={{
                                  display: "flex",
                                  alignItems: "center",
                                  justifyContent: "space-between",
                                  gap: 12,
                                  flexWrap: "wrap",
                                  background: "#fff",
                                  border: "1px solid #e5e5df",
                                  borderRadius: 10,
                                  padding: "10px 14px",
                                }}
                              >
                                <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
                                  {bk.paymentReceipt ? (
                                    <img
                                      src={bk.paymentReceipt}
                                      alt="Receipt"
                                      onClick={() =>
                                        setLightboxImg({
                                          src: bk.paymentReceipt!,
                                          title: `${bk.guest} — ${prop?.name || ""} (${bk.paymentRef || "No Ref"})`,
                                        })
                                      }
                                      style={{ width: 52, height: 52, objectFit: "cover", borderRadius: 8, border: "1px solid #d4d4d8", cursor: "pointer" }}
                                    />
                                  ) : (
                                    <div style={{ width: 52, height: 52, borderRadius: 8, background: "#f4f4f5", display: "grid", placeItems: "center", fontSize: 11, color: "#71717a" }}>
                                      No img
                                    </div>
                                  )}
                                  <div>
                                    <div style={{ fontWeight: 700, fontSize: 14 }}>
                                      {bk.guest} · {bk.amount || "—"} {prop?.currency || defaultCur}
                                    </div>
                                    <div style={{ fontSize: 12, color: "#64646d" }}>
                                      {prop?.name || "Property"} · {bk.start} → {bk.end} {bk.paymentRef ? `· Ref: ${bk.paymentRef}` : ""}
                                    </div>
                                  </div>
                                </div>
                                <div style={{ display: "flex", gap: 8 }}>
                                  {bk.paymentReceipt && (
                                    <button
                                      type="button"
                                      className="secondary"
                                      onClick={() =>
                                        setLightboxImg({
                                          src: bk.paymentReceipt!,
                                          title: `${bk.guest} — ${prop?.name || ""} (${bk.paymentRef || "No Ref"})`,
                                        })
                                      }
                                    >
                                      View Screenshot
                                    </button>
                                  )}
                                  <button
                                    type="button"
                                    className="primary"
                                    disabled={saving}
                                    onClick={() => void confirmBookingPayment(bk)}
                                  >
                                    Confirm &amp; Mark Paid
                                  </button>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}

                    {/* Filters */}
                    <div className="tablecard" style={{ padding: 14, display: "flex", gap: 10, flexWrap: "wrap", alignItems: "center" }}>
                      <input
                        type="search"
                        placeholder="Search guest, ref, property, notes…"
                        value={ledgerQuery}
                        onChange={(e) => setLedgerQuery(e.target.value)}
                        style={{ minWidth: 200, flex: "1 1 200px" }}
                      />
                      <select value={ledgerProp} onChange={(e) => setLedgerProp(e.target.value)}>
                        <option value="all">All properties</option>
                        {data.properties.map((pr) => (
                          <option key={pr.id} value={pr.id}>{pr.name}</option>
                        ))}
                      </select>
                      <select value={ledgerType} onChange={(e) => setLedgerType(e.target.value)}>
                        <option value="all">All categories</option>
                        {Object.entries(LEDGER_TYPE_LABELS).map(([k, lbl]) => (
                          <option key={k} value={k}>{lbl}</option>
                        ))}
                      </select>
                      <select value={ledgerStatus} onChange={(e) => setLedgerStatus(e.target.value)}>
                        <option value="all">All statuses</option>
                        <option value="paid">Paid</option>
                        <option value="pending_verification">Pending Verification</option>
                        <option value="refunded">Refunded</option>
                        <option value="cancelled_retained">Cancelled — Retained</option>
                      </select>
                      <input type="date" value={ledgerFrom} onChange={(e) => setLedgerFrom(e.target.value)} title="From date" />
                      <input type="date" value={ledgerTo} onChange={(e) => setLedgerTo(e.target.value)} title="To date" />
                      {(ledgerQuery || ledgerProp !== "all" || ledgerType !== "all" || ledgerStatus !== "all" || ledgerFrom || ledgerTo) && (
                        <button
                          type="button"
                          className="secondary"
                          onClick={() => {
                            setLedgerQuery("");
                            setLedgerProp("all");
                            setLedgerType("all");
                            setLedgerStatus("all");
                            setLedgerFrom("");
                            setLedgerTo("");
                          }}
                        >
                          Reset
                        </button>
                      )}
                    </div>

                    {/* Ledger Table */}
                    <div className="tablecard">
                      <table>
                        <thead>
                          <tr>
                            <th>Date</th>
                            <th>Guest / Payee</th>
                            <th>Property</th>
                            <th>Category</th>
                            <th>Method</th>
                            <th>Reference #</th>
                            <th>Amount</th>
                            <th>Screenshot</th>
                            <th>Status</th>
                            <th>Reason / Notes</th>
                            <th>Actions</th>
                          </tr>
                        </thead>
                        <tbody>
                          {filteredRows.map((row) => {
                            const linked = row.bookingId
                              ? data.bookings.find((bk) => bk.id === row.bookingId)
                              : undefined;
                            const shot = row.receiptImage || linked?.paymentReceipt || "";
                            const signed = signedLedgerAmount(row);
                            const stMeta = LEDGER_STATUS_META[row.status] || LEDGER_STATUS_META.paid;
                            return (
                              <tr key={row.id}>
                                <td style={{ whiteSpace: "nowrap" }}>{row.date}</td>
                                <td><b>{row.guestName}</b></td>
                                <td>{row.propertyName}</td>
                                <td><span className="tag">{LEDGER_TYPE_LABELS[row.type] || row.type}</span></td>
                                <td><span className="tag">{row.method}</span></td>
                                <td style={{ fontFamily: "monospace", fontSize: 12 }}>
                                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexWrap: "wrap" }}>
                                    <span>{row.reference || "—"}</span>
                                    {shot && (
                                      <button
                                        type="button"
                                        className="secondary"
                                        disabled={scanningRowId === row.id}
                                        style={{ padding: "2px 6px", fontSize: 11 }}
                                        onClick={() => void scanLedgerRowRef(row, shot)}
                                        title="Extract reference number from screenshot via OCR"
                                      >
                                        {scanningRowId === row.id ? "Scanning…" : row.reference ? "Re-scan" : "Scan Ref"}
                                      </button>
                                    )}
                                  </div>
                                </td>
                                <td style={{ whiteSpace: "nowrap", color: signed < 0 ? "#b42318" : "#0b7a4b" }}>
                                  <b>{signed < 0 ? "-" : "+"}{Math.abs(signed).toLocaleString()} {row.currency}</b>
                                </td>
                                <td>
                                  {shot ? (
                                    <button
                                      type="button"
                                      className="secondary"
                                      style={{ padding: "4px 8px", display: "inline-flex", alignItems: "center", gap: 6 }}
                                      onClick={() =>
                                        setLightboxImg({
                                          src: shot,
                                          title: `${row.guestName} · ${row.amount} ${row.currency} (${row.reference || "No Ref"})`,
                                        })
                                      }
                                    >
                                      <img
                                        src={shot}
                                        alt="Receipt"
                                        style={{ width: 24, height: 24, objectFit: "cover", borderRadius: 4 }}
                                      />
                                      View
                                    </button>
                                  ) : (
                                    <span style={{ color: "#a1a1aa", fontSize: 12 }}>—</span>
                                  )}
                                </td>
                                <td>
                                  <span
                                    className="tag"
                                    style={{
                                      background: stMeta.bg,
                                      color: stMeta.color,
                                      whiteSpace: "nowrap",
                                    }}
                                  >
                                    {stMeta.label}
                                  </span>
                                </td>
                                <td style={{ maxWidth: 240, fontSize: 12 }}>
                                  {row.notes ? (
                                    <div style={{ whiteSpace: "pre-wrap", wordBreak: "break-word" }}>{row.notes}</div>
                                  ) : (
                                    <span style={{ color: "#a1a1aa" }}>No note</span>
                                  )}
                                  <button
                                    type="button"
                                    className="secondary"
                                    style={{ padding: "2px 6px", fontSize: 11, marginTop: 4 }}
                                    onClick={() =>
                                      setLedgerActionModal({
                                        row,
                                        mode: "note",
                                        notes: row.notes || "",
                                        reasonCategory: row.reasonCategory || "",
                                        reference: row.reference || "",
                                        amount: String(Math.abs(row.amount)),
                                        releaseBooking: false,
                                      })
                                    }
                                  >
                                    Edit Note
                                  </button>
                                </td>
                                <td>
                                  <div className="smallactions" style={{ flexWrap: "wrap" }}>
                                    {linked && (
                                      <button type="button" className="secondary" onClick={() => openB(linked)}>
                                        Booking
                                      </button>
                                    )}
                                    {linked && row.status === "pending_verification" && (
                                      <button
                                        type="button"
                                        className="primary"
                                        onClick={() => void confirmBookingPayment(linked)}
                                      >
                                        Confirm
                                      </button>
                                    )}
                                    {row.status === "paid" && (
                                      <button
                                        type="button"
                                        className="secondary"
                                        style={{ color: "#b42318" }}
                                        onClick={() =>
                                          setLedgerActionModal({
                                            row,
                                            mode: "refund",
                                            notes: row.notes || "",
                                            reasonCategory: row.reasonCategory || "",
                                            reference: row.reference || "",
                                            amount: String(Math.abs(row.amount)),
                                            releaseBooking: Boolean(linked),
                                          })
                                        }
                                      >
                                        Refund / Cancel
                                      </button>
                                    )}
                                    {!linked && (
                                      <button
                                        type="button"
                                        className="danger"
                                        onClick={() => {
                                          if (confirm("Delete this manual ledger entry?")) {
                                            void save({
                                              ...data,
                                              ledger: (data.ledger || []).filter((x) => x.id !== row.id),
                                            });
                                          }
                                        }}
                                      >
                                        Delete
                                      </button>
                                    )}
                                  </div>
                                </td>
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                      {!filteredRows.length && (
                        <div className="empty">
                          No ledger transactions match the current filters.
                        </div>
                      )}
                    </div>
                  </div>
                );
              })()}
              {!ready ? (
                <div className="empty">Loading your workspace…</div>
              ) : !data.properties.length ? (
                <div className="empty">
                  <div className="emptyicon">
                    <Icons name="building" />
                  </div>
                  <h2>Add your first property</h2>
                  <p>
                    Start building your own availability calendar, or import
                    from Vesta Live.
                  </p>
                  <div className="smallactions" style={{ justifyContent: "center" }}>
                    <button className="primary" onClick={() => openP()}>
                      <Icons name="plus" /> Add property
                    </button>
                    <button
                      className="secondary"
                      onClick={() => setView("Vesta Live")}
                    >
                      <Icons name="globe" /> Import from Vesta Live
                    </button>
                  </div>
                  <button
                    className="linkbtn"
                    disabled={saving}
                    onClick={demo}
                  >
                    Load sample data instead
                  </button>
                </div>
              ) : !filtered.length ? (
                <div className="empty">
                  No properties match your filters.
                </div>
              ) : null}
            </section>
            {data.properties.length > 0 && (
              <footer>
                <span>
                  All times and calendar dates use Cairo time. Check-out dates
                  are not occupied nights.
                </span>
                <span>
                  {saving
                    ? "Saving…"
                    : cloudSync
                      ? "Cloud synced (live across team)"
                      : "Saved in browser"}
                </span>
              </footer>
            )}
          </>
        )}
      </main>
      {modal && (
        <div className="overlay" onClick={() => !saving && setModal(null)}>
          <div
            className="dialog"
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="dialoghead">
              <h2>
                {modal === "paymentSettings"
                  ? "Direct Payment Settings (InstaPay & IBAN)"
                  : modal === "bulkIcal"
                    ? "Bulk Upload Apartments & iCal Links"
                  : modal === "restriction"
                    ? "Booking restriction"
                  : modal === "calendar"
                    ? "Calendar connection"
                    : modal === "pricing"
                      ? "Nightly pricing & rules"
                      : modal === "property"
                        ? data.properties.some((x) => x.id === p?.id)
                          ? "Edit property"
                          : "New property"
                        : b?.type === "block"
                          ? data.bookings.some((x) => x.id === b?.id)
                            ? "Edit block"
                            : "Block unit"
                          : data.bookings.some((x) => x.id === b?.id)
                            ? "Edit reservation"
                            : "New reservation"}
              </h2>
              <button
                className="iconbtn"
                aria-label="Close"
                onClick={() => setModal(null)}
              >
                <Icons name="close" />
              </button>
            </div>
            {modal === "paymentSettings" && (
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void save({
                    ...data,
                    paymentSettings: paySettingsForm,
                  });
                }}
              >
                <p style={{ fontSize: 12.5, color: "#64646d", marginBottom: 12 }}>
                  These details appear on every Guest Payment Link and Invoice (Fatwora).
                </p>
                <label>
                  InstaPay Link (URL)
                  <input
                    value={paySettingsForm.instapayLink}
                    onChange={(e) =>
                      setPaySettingsForm({
                        ...paySettingsForm,
                        instapayLink: e.target.value,
                      })
                    }
                    placeholder="https://ipn.eg/S/yourhandle/instapay"
                  />
                </label>
                <label>
                  InstaPay Address / Handle
                  <input
                    value={paySettingsForm.instapayHandle}
                    onChange={(e) =>
                      setPaySettingsForm({
                        ...paySettingsForm,
                        instapayHandle: e.target.value,
                      })
                    }
                    placeholder="yourname@instapay"
                  />
                </label>
                <div className="formgrid">
                  <label>
                    Bank Name
                    <input
                      value={paySettingsForm.bankName}
                      onChange={(e) =>
                        setPaySettingsForm({
                          ...paySettingsForm,
                          bankName: e.target.value,
                        })
                      }
                      placeholder="CIB / Banque Misr / QNB"
                    />
                  </label>
                  <label>
                    Account Holder Name
                    <input
                      value={paySettingsForm.accountHolder}
                      onChange={(e) =>
                        setPaySettingsForm({
                          ...paySettingsForm,
                          accountHolder: e.target.value,
                        })
                      }
                      placeholder="DIVIQ Hospitality"
                    />
                  </label>
                </div>
                <label>
                  IBAN
                  <input
                    value={paySettingsForm.iban}
                    onChange={(e) =>
                      setPaySettingsForm({
                        ...paySettingsForm,
                        iban: e.target.value,
                      })
                    }
                    placeholder="EG00 0000 0000 0000 0000 0000 0000 0"
                  />
                </label>
                <div className="formgrid">
                  <label>
                    Account Number (Optional)
                    <input
                      value={paySettingsForm.accountNumber}
                      onChange={(e) =>
                        setPaySettingsForm({
                          ...paySettingsForm,
                          accountNumber: e.target.value,
                        })
                      }
                      placeholder="000000000000"
                    />
                  </label>
                  <label>
                    Default Currency
                    <input
                      value={paySettingsForm.currency}
                      onChange={(e) =>
                        setPaySettingsForm({
                          ...paySettingsForm,
                          currency: e.target.value,
                        })
                      }
                      placeholder="EGP"
                    />
                  </label>
                </div>
                <div className="dialogfoot">
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => setModal(null)}
                  >
                    Cancel
                  </button>
                  <button className="primary" disabled={saving}>
                    {saving ? "Saving…" : "Save Payment Settings"}
                  </button>
                </div>
              </form>
            )}
            {modal === "property" && p && (
              <form onSubmit={saveP}>
                <label>
                  Property name
                  <input
                    required
                    value={p.name}
                    onChange={(e) => setP({ ...p, name: e.target.value })}
                    placeholder="e.g. Apartment 101"
                  />
                </label>
                <div className="formgrid">
                  <label>
                    Area
                    <input
                      value={p.area}
                      onChange={(e) => setP({ ...p, area: e.target.value })}
                      placeholder="New Cairo"
                    />
                  </label>
                  <label>
                    Company
                    <input
                      value={p.company}
                      onChange={(e) => setP({ ...p, company: e.target.value })}
                      placeholder="DIVIQ"
                    />
                  </label>
                  <label>
                    Bedrooms
                    <input
                      type="number"
                      min="0"
                      max="100"
                      required
                      value={p.bedrooms}
                      onChange={(e) =>
                        setP({ ...p, bedrooms: Number(e.target.value) })
                      }
                    />
                  </label>
                  <label>
                    Management type
                    <select
                      value={p.mode}
                      onChange={(e) =>
                        setP({
                          ...p,
                          mode: e.target.value as Property["mode"],
                        })
                      }
                    >
                      <option value="manual">Manual</option>
                      <option value="external">External partner</option>
                    </select>
                  </label>
                </div>
                <label>
                  Location / Google Maps URL (optional)
                  <input
                    value={p.locationUrl || ""}
                    onChange={(e) => setP({ ...p, locationUrl: e.target.value })}
                    placeholder="https://maps.google.com/..."
                  />
                </label>
                <label>
                  iCal URL (optional)
                  <input
                    type="url"
                    value={p.ical}
                    onChange={(e) => setP({ ...p, ical: e.target.value })}
                    placeholder="https://…"
                  />
                </label>
                <div className="info">
                  The system will import availability from this link when saved.
                </div>
                {formError && <div className="error">{formError}</div>}
                <div className="dialogfoot">
                  {data.properties.some((x) => x.id === p.id) && (
                    <button
                      type="button"
                      className="danger"
                      disabled={saving}
                      onClick={() => {
                        if (
                          confirm(
                            "Delete this property and all its reservations?"
                          )
                        )
                          void save({
                            ...data,
                            properties: data.properties.filter(
                              (x) => x.id !== p.id
                            ),
                            bookings: data.bookings.filter(
                              (x) => x.property !== p.id
                            ),
                          });
                      }}
                    >
                      Delete property
                    </button>
                  )}
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => setModal(null)}
                  >
                    Cancel
                  </button>
                  <button className="primary" disabled={saving}>
                    {saving ? "Saving…" : "Save property"}
                  </button>
                </div>
              </form>
            )}
            {modal === "calendar" && p && (
              <form onSubmit={saveP}>
                <div className="info">
                  <b>{p.name}</b> · {p.area || "Property"}
                  <br />
                  Import a public HTTPS iCalendar feed.
                </div>
                <label>
                  Import iCal URL
                  <input
                    value={p.ical}
                    onChange={(e) => setP({ ...p, ical: e.target.value })}
                    placeholder="https://provider.example/calendar.ics"
                  />
                </label>
                <p className="fine">
                  Last sync: {syncTime(data.calendar?.[p.id]?.lastSuccess)} ·{" "}
                  {syncLabel(p)}.
                </p>
                {formError && <div className="error">{formError}</div>}
                <div className="dialogfoot">
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => setModal(null)}
                  >
                    Cancel
                  </button>
                  <button className="primary" disabled={saving}>
                    Save connection
                  </button>
                </div>
              </form>
            )}
            {modal === "pricing" && p && (
              <form onSubmit={savePrice}>
                <div className="info">
                  <b>{p.name}</b> · Nightly rate
                </div>
                <div className="formgrid">
                  <label>
                    Base price per night
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      required
                      value={p.basePrice ?? 0}
                      onChange={(e) =>
                        setP({ ...p, basePrice: Number(e.target.value) })
                      }
                    />
                  </label>
                  <label>
                    Currency
                    <select
                      value={p.currency || "EGP"}
                      onChange={(e) => setP({ ...p, currency: e.target.value })}
                    >
                      {["EGP", "USD", "EUR", "AED", "GBP", "SAR"].map((x) => (
                        <option key={x}>{x}</option>
                      ))}
                    </select>
                  </label>
                </div>
                <div className="ruleshead">
                  <h3>Rule sets</h3>
                  <button
                    className="secondary"
                    type="button"
                    onClick={addRule}
                  >
                    + Add rule
                  </button>
                </div>
                {(p.rules || []).map((r) => (
                  <div className="ruleitem" key={r.id}>
                    <div>
                      <b>{r.name}</b>
                      <small>
                        {r.start} — {r.end} ·{" "}
                        {r.kind === "fixed"
                          ? p.currency + " " + r.value
                          : r.kind === "discount"
                            ? "-" + r.value + "%"
                            : "+" + r.value + "%"}
                      </small>
                    </div>
                    <button
                      className="secondary"
                      type="button"
                      onClick={() => setRule({ ...r })}
                    >
                      Edit
                    </button>
                    <button
                      className="danger"
                      type="button"
                      onClick={() => {
                        setP({
                          ...p,
                          rules: p.rules?.filter((x) => x.id !== r.id),
                        });
                        if (rule?.id === r.id) setRule(null);
                      }}
                    >
                      Remove
                    </button>
                  </div>
                ))}
                {rule && (
                  <div className="ruleeditor">
                    <label>
                      Rule name
                      <input
                        value={rule.name}
                        onChange={(e) =>
                          setRule({ ...rule, name: e.target.value })
                        }
                      />
                    </label>
                    <div className="formgrid">
                      <label>
                        Start date
                        <input
                          type="date"
                          value={rule.start}
                          onChange={(e) =>
                            setRule({ ...rule, start: e.target.value })
                          }
                        />
                      </label>
                      <label>
                        End date (exclusive)
                        <input
                          type="date"
                          value={rule.end}
                          onChange={(e) =>
                            setRule({ ...rule, end: e.target.value })
                          }
                        />
                      </label>
                      <label>
                        Adjustment
                        <select
                          value={rule.kind}
                          onChange={(e) =>
                            setRule({
                              ...rule,
                              kind: e.target.value as Rule["kind"],
                            })
                          }
                        >
                          <option value="discount">Discount %</option>
                          <option value="markup">Markup %</option>
                          <option value="fixed">Fixed nightly rate</option>
                        </select>
                      </label>
                      <label>
                        Value
                        <input
                          type="number"
                          min="0"
                          max={rule.kind === "discount" ? 100 : undefined}
                          step="0.01"
                          value={rule.value}
                          onChange={(e) =>
                            setRule({ ...rule, value: Number(e.target.value) })
                          }
                        />
                      </label>
                    </div>
                    <button
                      type="button"
                      className="secondary"
                      onClick={() => setRule(null)}
                    >
                      Cancel rule
                    </button>
                    <button
                      type="button"
                      className="primary"
                      onClick={commitRule}
                    >
                      Apply rule
                    </button>
                  </div>
                )}
                <p className="fine">
                  Rules calculate against base price; the most recently added or
                  edited matching rule wins.
                </p>
                {formError && <div className="error">{formError}</div>}
                <div className="dialogfoot">
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => setModal(null)}
                  >
                    Cancel
                  </button>
                  <button className="primary" disabled={saving}>
                    Save pricing
                  </button>
                </div>
              </form>
            )}
            {modal === "bulkIcal" && (
              <form onSubmit={applyBulkIcal}>
                <p className="mutedblock" style={{ marginTop: 0, marginBottom: 12 }}>
                  Upload a CSV exported from Google Sheets (or paste rows directly from Excel / Google Sheets) with{" "}
                  <b>Apartment Name</b> and <b>iCal URL</b>. Apartments are matched by name, linked, and synced immediately.
                </p>
                <div style={{ display: "flex", gap: 8, marginBottom: 10, flexWrap: "wrap" }}>
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => {
                      const csv = [
                        "Property Name,iCal Link",
                        ...(vestaIcalSeed as { name: string; ical: string }[]).map(
                          (x) => `"${x.name.replace(/"/g, '""')}",${x.ical}`
                        ),
                      ].join("\n");
                      setBulkIcalText(csv);
                      setBulkCreateMissing(true);
                      setFormError("");
                    }}
                  >
                    Load Vesta Sheet ({vestaIcalSeed.length} Apartments)
                  </button>
                </div>
                <label>
                  Upload CSV / TSV file
                  <input
                    type="file"
                    accept=".csv,.tsv,.txt"
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      const txt = await file.text();
                      setBulkIcalText(txt);
                      setFormError("");
                    }}
                  />
                </label>
                <label>
                  Or paste rows (Name, iCal URL)
                  <textarea
                    rows={6}
                    value={bulkIcalText}
                    onChange={(e) => {
                      setBulkIcalText(e.target.value);
                      setFormError("");
                    }}
                    placeholder={"Apartment Name,iCal URL\nZamalek Nile View 2BR,https://www.airbnb.com/calendar/ical/...\nMaadi Garden Studio,https://admin.booking.com/..."}
                  />
                </label>
                <label style={{ display: "flex", flexDirection: "row", alignItems: "center", gap: 8, fontSize: 13 }}>
                  <input
                    type="checkbox"
                    checked={bulkCreateMissing}
                    onChange={(e) => setBulkCreateMissing(e.target.checked)}
                    style={{ width: "auto" }}
                  />
                  Create missing apartments automatically if name is not in PMS
                </label>
                {bulkIcalPreview.length > 0 && (
                  <div style={{ marginTop: 12 }}>
                    <div style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>
                      Preview: {bulkIcalPreview.filter((r) => !r.error && r.matched).length} matched ·{" "}
                      {bulkIcalPreview.filter((r) => !r.error && !r.matched).length} unmatched ·{" "}
                      {bulkIcalPreview.filter((r) => r.error).length} invalid
                    </div>
                    <div className="tablewrap" style={{ maxHeight: 210, overflowY: "auto" }}>
                      <table>
                        <thead>
                          <tr>
                            <th>#</th>
                            <th>File Name</th>
                            <th>PMS Match</th>
                            <th>Status</th>
                          </tr>
                        </thead>
                        <tbody>
                          {bulkIcalPreview.slice(0, 100).map((r) => (
                            <tr key={r.rowNum}>
                              <td>{r.rowNum}</td>
                              <td>{r.rawName || "—"}</td>
                              <td>{r.matched ? r.matched.name : bulkCreateMissing && !r.error ? "+ New apartment" : "Not found"}</td>
                              <td>
                                {r.error ? (
                                  <span className="tag warn">{r.error}</span>
                                ) : r.matched ? (
                                  <span className="tag ok">Ready</span>
                                ) : bulkCreateMissing ? (
                                  <span className="tag ok">Will create</span>
                                ) : (
                                  <span className="tag warn">Skipped</span>
                                )}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>
                )}
                {formError && <div className="error">{formError}</div>}
                <div className="dialogfoot">
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => setModal(null)}
                  >
                    Cancel
                  </button>
                  <button
                    className="primary"
                    disabled={saving || syncing || !bulkIcalPreview.some((r) => !r.error && (r.matched || bulkCreateMissing))}
                  >
                    {saving || syncing ? "Linking & Syncing…" : "Link & Sync iCal"}
                  </button>
                </div>
              </form>
            )}
            {modal === "restriction" && restriction && (
              <form onSubmit={saveRestriction}>
                <label>
                  Property
                  <select
                    required
                    value={restrictionProperty}
                    onChange={(e) => setRestrictionProperty(e.target.value)}
                  >
                    {data.properties.map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label>
                  Restriction type
                  <select
                    value={restriction.kind}
                    onChange={(e) =>
                      setRestriction({
                        ...restriction,
                        kind: e.target.value as RestrictionKind,
                      })
                    }
                  >
                    {Object.entries(restrictionLabels).map(([k, v]) => (
                      <option value={k} key={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                </label>
                <div className="formgrid">
                  <label>
                    From date
                    <input
                      type="date"
                      required
                      value={restriction.start}
                      onChange={(e) =>
                        e.target.value &&
                        setRestriction({
                          ...restriction,
                          start: e.target.value,
                          end:
                            restriction.end <= e.target.value
                              ? add(e.target.value, 1)
                              : restriction.end,
                        })
                      }
                    />
                  </label>
                  <label>
                    Until (exclusive)
                    <input
                      type="date"
                      required
                      min={add(restriction.start, 1)}
                      value={restriction.end}
                      onChange={(e) =>
                        setRestriction({ ...restriction, end: e.target.value })
                      }
                    />
                  </label>
                </div>
                {["minStay", "maxStay"].includes(restriction.kind) && (
                  <label>
                    Number of nights
                    <input
                      type="number"
                      min="1"
                      max="3650"
                      step="1"
                      required
                      value={restriction.nights ?? 2}
                      onChange={(e) =>
                        setRestriction({
                          ...restriction,
                          nights: Number(e.target.value),
                        })
                      }
                    />
                  </label>
                )}
                <label>
                  Notes (optional)
                  <textarea
                    maxLength={1000}
                    value={restriction.notes}
                    onChange={(e) =>
                      setRestriction({ ...restriction, notes: e.target.value })
                    }
                  />
                </label>
                {formError && <div className="error">{formError}</div>}
                <div className="dialogfoot">
                  {data.properties.some((x) =>
                    x.restrictions?.some((r) => r.id === restriction.id)
                  ) && (
                    <button
                      type="button"
                      className="danger"
                      disabled={saving}
                      onClick={deleteRestriction}
                    >
                      Delete
                    </button>
                  )}
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => setModal(null)}
                  >
                    Cancel
                  </button>
                  <button className="primary" disabled={saving}>
                    {saving ? "Saving…" : "Save restriction"}
                  </button>
                </div>
              </form>
            )}
            {modal === "booking" && b?.imported && (
              <div className="info">
                <b>Imported reservation</b>
                <p>
                  {b.start} — {b.end}
                </p>
                <p>
                  Read-only: update this reservation in its source calendar and
                  refresh iCal.
                </p>
                <button className="primary" onClick={() => setModal(null)}>
                  Close
                </button>
              </div>
            )}
            {modal === "booking" && b && !b.imported && (
              <form onSubmit={saveB}>
                <div className="prop-picker">
                  <label style={{ marginBottom: 0 }}>
                    Property ({data.properties.length})
                  </label>
                  <input
                    className="prop-picker-search"
                    type="search"
                    placeholder="Search unit by name or area…"
                    value={propQuery}
                    onChange={(e) => setPropQuery(e.target.value)}
                  />
                  <div className="prop-picker-list" role="listbox" aria-label="Properties">
                    {data.properties
                      .filter(
                        (pr) =>
                          !propQuery.trim() ||
                          [pr.name, pr.area, pr.company]
                            .join(" ")
                            .toLowerCase()
                            .includes(propQuery.trim().toLowerCase())
                      )
                      .map((pr) => (
                        <button
                          key={pr.id}
                          type="button"
                          className={
                            "prop-picker-item" +
                            (b.property === pr.id ? " selected" : "")
                          }
                          onClick={() => {
                            if (b.type !== "block" && !amountManual) {
                              const calc = computeAutoAmount(
                                pr.id,
                                b.start,
                                b.end
                              );
                              setB({
                                ...b,
                                property: pr.id,
                                amount: calc.amount,
                              });
                              setAmountHint(calc.hint);
                              void fetchLiveBookingPrice(pr.id, b.start, b.end);
                            } else {
                              setB({ ...b, property: pr.id });
                            }
                          }}
                        >
                          <span>{pr.name}</span>
                          <small>{pr.area || `${pr.bedrooms} BR`}</small>
                        </button>
                      ))}
                  </div>
                </div>
                <label>
                  Reservation type
                  <select
                    value={b.type}
                    onChange={(e) =>
                      setB({
                        ...b,
                        type: e.target.value as Booking["type"],
                        source:
                          e.target.value === "external"
                            ? "Partner"
                            : e.target.value === "block"
                              ? "Block"
                              : "Direct",
                        blockCategory:
                          e.target.value === "block" ? "Maintenance" : undefined,
                        guest:
                          e.target.value === "block"
                            ? "Maintenance"
                            : b.type === "block"
                              ? ""
                              : b.guest,
                      })
                    }
                  >
                    <option value="direct">Direct reservation</option>
                    <option value="external">
                      External reservation (manual entry)
                    </option>
                    <option value="block">Block dates</option>
                  </select>
                </label>
                {b.type === "block" && (
                  <label>
                    Block category
                    <select
                      value={b.blockCategory || "Other"}
                      onChange={(e) =>
                        setB({
                          ...b,
                          blockCategory: e.target.value,
                          guest:
                            !b.guest ||
                            blockCategories.some((c) => c === b.guest)
                              ? e.target.value
                              : b.guest,
                        })
                      }
                    >
                      {blockCategories.map((c) => (
                        <option key={c}>{c}</option>
                      ))}
                    </select>
                  </label>
                )}
                <label>
                  {b.type === "block" ? "Block headline" : "Guest name"}
                  <input
                    required
                    value={b.guest}
                    onChange={(e) => setB({ ...b, guest: e.target.value })}
                    placeholder={
                      b.type === "block" ? "Maintenance" : "Guest full name"
                    }
                  />
                </label>
                <div className="formgrid">
                  <label>
                    {b.type === "block" ? "From date" : "Check-in"}
                    <input
                      type="date"
                      required
                      value={b.start}
                      onChange={(e) => {
                        const nextStart = e.target.value;
                        const nextEnd =
                          b.end <= nextStart ? add(nextStart, 1) : b.end;
                        if (b.type !== "block" && !amountManual) {
                          const calc = computeAutoAmount(
                            b.property,
                            nextStart,
                            nextEnd
                          );
                          setB({
                            ...b,
                            start: nextStart,
                            end: nextEnd,
                            amount: calc.amount,
                          });
                          setAmountHint(calc.hint);
                          void fetchLiveBookingPrice(
                            b.property,
                            nextStart,
                            nextEnd
                          );
                        } else {
                          setB({ ...b, start: nextStart, end: nextEnd });
                        }
                      }}
                    />
                  </label>
                  <label>
                    {b.type === "block" ? "Until (exclusive)" : "Check-out"}
                    <input
                      type="date"
                      required
                      min={add(b.start, 1)}
                      value={b.end}
                      onChange={(e) => {
                        const nextEnd = e.target.value;
                        if (b.type !== "block" && !amountManual) {
                          const calc = computeAutoAmount(
                            b.property,
                            b.start,
                            nextEnd
                          );
                          setB({ ...b, end: nextEnd, amount: calc.amount });
                          setAmountHint(calc.hint);
                          void fetchLiveBookingPrice(
                            b.property,
                            b.start,
                            nextEnd
                          );
                        } else {
                          setB({ ...b, end: nextEnd });
                        }
                      }}
                    />
                  </label>
                  {b.type !== "block" && (
                    <>
                      <label>
                        Source
                        <input
                          value={b.source}
                          onChange={(e) =>
                            setB({ ...b, source: e.target.value })
                          }
                          placeholder="Direct / Airbnb / Partner"
                        />
                      </label>
                      <label>
                        Total amount{" "}
                        <button
                          type="button"
                          className="linkbtn"
                          style={{
                            display: "inline",
                            marginLeft: 6,
                            fontSize: 11,
                            color: "#7a1e38",
                            background: "none",
                            padding: 0,
                          }}
                          onClick={() => {
                            setAmountManual(false);
                            void fetchLiveBookingPrice(
                              b.property,
                              b.start,
                              b.end
                            );
                          }}
                        >
                          ↻ Fetch Vesta
                        </button>
                        <input
                          value={b.amount}
                          onChange={(e) => {
                            setAmountManual(true);
                            setAmountHint("");
                            setB({ ...b, amount: e.target.value });
                          }}
                          placeholder="Auto-calculated from Vesta"
                        />
                        {amountHint && (
                          <span className="amount-hint">{amountHint}</span>
                        )}
                      </label>
                    </>
                  )}
                  {b.type !== "block" && (
                    <>
                      <label>
                        Guest Email
                        <input
                          type="email"
                          value={b.guestEmail || ""}
                          onChange={(e) =>
                            setB({ ...b, guestEmail: e.target.value })
                          }
                          placeholder="guest@example.com"
                        />
                      </label>
                      <label>
                        Guest Phone / WhatsApp
                        <input
                          value={b.guestPhone || ""}
                          onChange={(e) =>
                            setB({ ...b, guestPhone: e.target.value })
                          }
                          placeholder="+20 1..."
                        />
                      </label>
                      <label>
                        Guest ID / Passport
                        <input
                          value={b.guestIdNumber || ""}
                          onChange={(e) =>
                            setB({ ...b, guestIdNumber: e.target.value })
                          }
                          placeholder="National ID or Passport"
                        />
                      </label>
                    </>
                  )}
                  {b.type === "direct" && (
                    <label>
                      Payment Status
                      <select
                        value={b.paymentStatus || "unpaid"}
                        onChange={(e) =>
                          setB({
                            ...b,
                            paymentStatus: e.target.value as PaymentStatus,
                            paymentConfirmedAt:
                              e.target.value === "paid"
                                ? b.paymentConfirmedAt || new Date().toISOString()
                                : b.paymentConfirmedAt,
                          })
                        }
                      >
                        <option value="unpaid">Unpaid</option>
                        <option value="pending_verification">
                          Pending Verification (Receipt uploaded)
                        </option>
                        <option value="paid">Paid</option>
                      </select>
                    </label>
                  )}
                </div>
                {b.type === "direct" &&
                  data.bookings.some((x) => x.id === b.id) && (
                    <div
                      style={{
                        border: "1px solid #e5e5df",
                        borderRadius: 10,
                        padding: 12,
                        marginBottom: 12,
                        background: "#fafaf8",
                      }}
                    >
                      <div
                        style={{
                          fontSize: 12,
                          fontWeight: 700,
                          marginBottom: 8,
                        }}
                      >
                        Direct Reservation Tools (Save changes first if edited)
                      </div>
                      <div
                        style={{
                          display: "flex",
                          flexWrap: "wrap",
                          gap: 8,
                        }}
                      >
                        <button
                          type="button"
                          className="secondary"
                          onClick={() => {
                            const url = `${window.location.origin}/pay/${b.id}`;
                            void navigator.clipboard.writeText(url);
                            setCopied(`pay-${b.id}`);
                            setTimeout(() => setCopied(""), 2000);
                          }}
                        >
                          {copied === `pay-${b.id}`
                            ? "Copied Pay Link ✓"
                            : "Copy Payment Link"}
                        </button>
                        <a
                          className="secondary"
                          href={`/pay/${b.id}`}
                          target="_blank"
                          rel="noreferrer"
                          style={{ textDecoration: "none" }}
                        >
                          Open Pay Page ↗
                        </a>
                        <button
                          type="button"
                          className="secondary"
                          onClick={() => {
                            const url = `${window.location.origin}/reg/${b.id}`;
                            void navigator.clipboard.writeText(url);
                            setCopied(`reg-${b.id}`);
                            setTimeout(() => setCopied(""), 2000);
                          }}
                        >
                          {copied === `reg-${b.id}`
                            ? "Copied Reg Link ✓"
                            : "Copy Reg Card Link"}
                        </button>
                        <a
                          className="secondary"
                          href={`/reg/${b.id}`}
                          target="_blank"
                          rel="noreferrer"
                          style={{ textDecoration: "none" }}
                        >
                          Reg Card {b.regSignature ? "(Signed ✓)" : "↗"}
                        </a>
                        <a
                          className="secondary"
                          href={`/invoice/${b.id}`}
                          target="_blank"
                          rel="noreferrer"
                          style={{ textDecoration: "none" }}
                        >
                          Invoice (Fatwora) PDF ↗
                        </a>
                        {b.guestEmail && (
                          <>
                            <button
                              type="button"
                              className="secondary"
                              disabled={sendingEmail}
                              onClick={async () => {
                                const res = await sendGuestEmail("payment_link", b);
                                if (res.ok) {
                                  setNotice(`Payment link email sent to ${b.guestEmail}.`);
                                } else {
                                  setFormError(`Email error: ${res.error}`);
                                }
                              }}
                            >
                              {sendingEmail ? "Sending…" : "Send Payment Link Email"}
                            </button>
                            <button
                              type="button"
                              className="secondary"
                              disabled={sendingEmail}
                              onClick={async () => {
                                const res = await sendGuestEmail("registration_card", b);
                                if (res.ok) {
                                  setNotice(`RC & location email sent to ${b.guestEmail}.`);
                                } else {
                                  setFormError(`Email error: ${res.error}`);
                                }
                              }}
                            >
                              {sendingEmail ? "Sending…" : "Send RC Email"}
                            </button>
                            <button
                              type="button"
                              className="secondary"
                              disabled={sendingEmail}
                              onClick={async () => {
                                const res = await sendGuestEmail("booking_confirmation", b);
                                if (res.ok) {
                                  const stamped: Booking = {
                                    ...b,
                                    confirmationEmailSentAt: new Date().toISOString(),
                                  };
                                  setB(stamped);
                                  await save({
                                    ...data,
                                    bookings: data.bookings.map((x) => (x.id === b.id ? stamped : x)),
                                  });
                                  setNotice(`Confirmation email sent to ${b.guestEmail}.`);
                                } else {
                                  setFormError(`Email error: ${res.error}`);
                                }
                              }}
                            >
                              {sendingEmail
                                ? "Sending…"
                                : b.confirmationEmailSentAt
                                  ? "Resend Confirmation Email"
                                  : "Send Confirmation Email"}
                            </button>
                          </>
                        )}
                        {b.guestEmail && b.paymentStatus === "paid" && (
                          <button
                            type="button"
                            className="secondary"
                            disabled={sendingEmail}
                            onClick={async () => {
                              const res = await sendGuestEmail("payment_confirmed", b);
                              if (res.ok) {
                                const stamped: Booking = {
                                  ...b,
                                  paymentEmailSentAt: new Date().toISOString(),
                                };
                                setB(stamped);
                                await save({
                                  ...data,
                                  bookings: data.bookings.map((x) => (x.id === b.id ? stamped : x)),
                                });
                                setNotice(`Paid receipt email sent to ${b.guestEmail}.`);
                              } else {
                                setFormError(`Email error: ${res.error}`);
                              }
                            }}
                          >
                            Resend Paid Receipt Email
                          </button>
                        )}
                      </div>
                      {b.confirmationEmailSentAt && (
                        <div style={{ fontSize: 11, color: "#0b7a4b", marginTop: 6 }}>
                          ✓ Confirmation email sent on {new Date(b.confirmationEmailSentAt).toLocaleString()}
                        </div>
                      )}

                      {b.paymentReceipt && (
                        <div
                          style={{
                            marginTop: 10,
                            paddingTop: 10,
                            borderTop: "1px solid #e5e5df",
                          }}
                        >
                          <div
                            style={{
                              fontSize: 12,
                              fontWeight: 700,
                              marginBottom: 6,
                            }}
                          >
                            Uploaded Transfer Receipt{" "}
                            {b.paymentRef ? `(Ref: ${b.paymentRef})` : ""}
                          </div>
                          <img
                            src={b.paymentReceipt}
                            alt="Guest transfer receipt"
                            onClick={() =>
                              setLightboxImg({
                                src: b.paymentReceipt!,
                                title: `${b.guest} (${b.paymentRef || "No Ref"})`,
                              })
                            }
                            style={{
                              maxHeight: 150,
                              borderRadius: 8,
                              border: "1px solid #d4d4d8",
                              display: "block",
                              marginBottom: 8,
                              cursor: "pointer",
                            }}
                          />
                          {b.paymentStatus !== "paid" && (
                            <button
                              type="button"
                              className="primary"
                              disabled={saving}
                              onClick={() => void confirmBookingPayment(b)}
                            >
                              Confirm Payment (Mark Paid)
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  )}
                {b.type === "direct" && !data.bookings.some((x) => x.id === b.id) && (
                  <label style={{ display: "flex", flexDirection: "row", alignItems: "center", gap: 8, fontSize: 13 }}>
                    <input
                      type="checkbox"
                      checked={sendEmailOnSave}
                      onChange={(e) => setSendEmailOnSave(e.target.checked)}
                      style={{ width: "auto" }}
                    />
                    Automatically email guest (Reg Card + Pay Link + Invoice) on save
                  </label>
                )}
                <label>
                  {b.type === "block" ? "Reason / notes" : "Notes"}
                  <textarea
                    value={b.notes}
                    onChange={(e) => setB({ ...b, notes: e.target.value })}
                  />
                </label>
                {formError && <div className="error">{formError}</div>}
                <div className="dialogfoot">
                  {data.bookings.some((x) => x.id === b.id) && (
                    <button
                      type="button"
                      className="danger"
                      disabled={saving}
                      onClick={() => {
                        if (confirm("Remove this reservation or block?"))
                          void save({
                            ...data,
                            bookings: data.bookings.filter(
                              (x) => x.id !== b.id
                            ),
                          });
                      }}
                    >
                      Delete
                    </button>
                  )}
                  <button
                    type="button"
                    className="secondary"
                    onClick={() => setModal(null)}
                  >
                    Cancel
                  </button>
                  <button className="primary" disabled={saving}>
                    {saving
                      ? "Saving…"
                      : b.type === "block"
                        ? "Save block"
                        : "Save reservation"}
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}
      {lightboxImg && (
        <div className="backdrop" onClick={() => setLightboxImg(null)} style={{ zIndex: 120 }}>
          <div className="dialog" onClick={(e) => e.stopPropagation()} style={{ maxWidth: 680 }}>
            <div className="dialoghead">
              <h2>{lightboxImg.title || "Transaction Screenshot"}</h2>
              <button className="close" onClick={() => setLightboxImg(null)}>×</button>
            </div>
            <div style={{ padding: "8px 0", textAlign: "center" }}>
              <img
                src={lightboxImg.src}
                alt={lightboxImg.title}
                style={{ maxWidth: "100%", maxHeight: "70vh", borderRadius: 10, border: "1px solid #e5e5df" }}
              />
            </div>
          </div>
        </div>
      )}
      {manualLedger && (
        <div className="backdrop" onClick={() => setManualLedger(null)}>
          <div className="dialog" onClick={(e) => e.stopPropagation()}>
            <div className="dialoghead">
              <h2>Add Manual Ledger Entry</h2>
              <button className="close" onClick={() => setManualLedger(null)}>×</button>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const amt = parseAmountNum(manualLedger.amount);
                if (!manualLedger.guestName.trim() || !amt) return;
                const prop = data.properties.find((pr) => pr.id === manualLedger.propertyId);
                const nowIso = new Date().toISOString();
                const entry: LedgerEntry = {
                  id: `ldg-man-${id()}`,
                  propertyId: manualLedger.propertyId,
                  propertyName: prop?.name || "General / Portfolio",
                  guestName: manualLedger.guestName.trim(),
                  amount: amt,
                  currency: prop?.currency || data.paymentSettings?.currency || "EGP",
                  method: manualLedger.method.trim() || "Cash",
                  reference: manualLedger.reference.trim(),
                  status:
                    manualLedger.type === "refund"
                      ? "refunded"
                      : manualLedger.type === "forfeited_cancellation"
                        ? "cancelled_retained"
                        : "paid",
                  type: manualLedger.type,
                  date: manualLedger.date || today(),
                  createdAt: nowIso,
                  confirmedAt: nowIso,
                  receiptImage: manualLedger.receiptImage || undefined,
                  notes: manualLedger.notes.trim(),
                };
                const ok = await save({
                  ...data,
                  ledger: [entry, ...(data.ledger || [])],
                });
                if (ok) {
                  setManualLedger(null);
                  setNotice("Manual ledger entry recorded.");
                }
              }}
            >
              <div className="grid2">
                <label>
                  Guest / Payee *
                  <input
                    required
                    value={manualLedger.guestName}
                    onChange={(e) => setManualLedger({ ...manualLedger, guestName: e.target.value })}
                  />
                </label>
                <label>
                  Property
                  <select
                    value={manualLedger.propertyId}
                    onChange={(e) => setManualLedger({ ...manualLedger, propertyId: e.target.value })}
                  >
                    <option value="">General / Portfolio</option>
                    {data.properties.map((pr) => (
                      <option key={pr.id} value={pr.id}>{pr.name}</option>
                    ))}
                  </select>
                </label>
                <label>
                  Amount *
                  <input
                    required
                    type="number"
                    step="0.01"
                    value={manualLedger.amount}
                    onChange={(e) => setManualLedger({ ...manualLedger, amount: e.target.value })}
                  />
                </label>
                <label>
                  Payment Method
                  <select
                    value={manualLedger.method}
                    onChange={(e) => setManualLedger({ ...manualLedger, method: e.target.value })}
                  >
                    <option value="Cash">Cash</option>
                    <option value="InstaPay">InstaPay</option>
                    <option value="Bank Transfer">Bank Transfer</option>
                    <option value="Card">Card</option>
                  </select>
                </label>
                <label>
                  Entry Type
                  <select
                    value={manualLedger.type}
                    onChange={(e) => setManualLedger({ ...manualLedger, type: e.target.value as LedgerEntryType })}
                  >
                    <option value="manual_income">Manual Income</option>
                    <option value="booking_payment">Booking Payment</option>
                    <option value="forfeited_cancellation">Cancelled (Funds Retained)</option>
                    <option value="refund">Refund (Deducted)</option>
                    <option value="expense">Expense / Payout (Deducted)</option>
                    <option value="adjustment">Adjustment</option>
                  </select>
                </label>
                <label>
                  Date
                  <input
                    type="date"
                    value={manualLedger.date}
                    onChange={(e) => setManualLedger({ ...manualLedger, date: e.target.value })}
                  />
                </label>
              </div>
              <label>
                Reference / Receipt #
                <input
                  value={manualLedger.reference}
                  onChange={(e) => setManualLedger({ ...manualLedger, reference: e.target.value })}
                  placeholder={manualScanning ? "Scanning screenshot…" : "Auto-detected from screenshot or enter manually"}
                />
              </label>
              <label>
                Transaction Screenshot (Optional — auto-scans Ref #)
                <input
                  type="file"
                  accept="image/*"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    try {
                      const compressed = await compressReceiptFile(file);
                      setManualLedger((prev) => (prev ? { ...prev, receiptImage: compressed } : prev));
                      setManualScanning(true);
                      try {
                        const ocr = await extractPaymentRefFromImage(compressed);
                        if (ocr.ref) {
                          setManualLedger((prev) =>
                            prev ? { ...prev, reference: prev.reference.trim() || ocr.ref } : prev
                          );
                          setNotice(`Auto-detected Ref # ${ocr.ref} from screenshot.`);
                          setTimeout(() => setNotice(""), 3500);
                        }
                      } finally {
                        setManualScanning(false);
                      }
                    } catch {
                      setManualScanning(false);
                    }
                  }}
                />
              </label>
              <label>
                Reason / Accounting Notes
                <textarea
                  value={manualLedger.notes}
                  onChange={(e) => setManualLedger({ ...manualLedger, notes: e.target.value })}
                  placeholder="e.g. Refunded due to..., or Cancelled — funds retained because guest violated house rules..."
                />
              </label>
              <div className="dialogfoot">
                <button type="button" className="secondary" onClick={() => setManualLedger(null)}>Cancel</button>
                <button className="primary" disabled={saving || manualScanning}>
                  {saving ? "Saving…" : manualScanning ? "Scanning Ref…" : "Save Entry"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {ledgerActionModal && (
        <div className="backdrop" onClick={() => setLedgerActionModal(null)}>
          <div className="dialog" onClick={(e) => e.stopPropagation()}>
            <div className="dialoghead">
              <h2>
                {ledgerActionModal.mode === "note"
                  ? "Edit Transaction Note & Ref #"
                  : ledgerActionModal.mode === "refund"
                    ? "Mark as Refunded"
                    : "Cancelled — Funds Retained"}
              </h2>
              <button className="close" onClick={() => setLedgerActionModal(null)}>×</button>
            </div>
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                const { row, mode, notes, reasonCategory, reference, amount, releaseBooking } = ledgerActionModal;
                if (mode !== "note" && !notes.trim()) {
                  setError("Please enter the reason/note explaining why this transaction was refunded or retained.");
                  return;
                }
                const curData = dataRef.current;
                const nowIso = new Date().toISOString();
                const parsedAmt = parseAmountNum(amount) || Math.abs(row.amount);
                const nextStatus: LedgerStatus =
                  mode === "refund"
                    ? "refunded"
                    : mode === "cancelled_retained"
                      ? "cancelled_retained"
                      : row.status;
                const nextType: LedgerEntryType =
                  mode === "refund"
                    ? "refund"
                    : mode === "cancelled_retained"
                      ? "forfeited_cancellation"
                      : row.type;

                const updatedRow: LedgerEntry = {
                  ...row,
                  id: row.bookingId && row.id.startsWith("pending-") ? `ldg-${row.bookingId}` : row.id,
                  status: nextStatus,
                  type: nextType,
                  amount: parsedAmt,
                  reference: reference.trim(),
                  reasonCategory: reasonCategory.trim() || undefined,
                  notes: notes.trim(),
                  updatedAt: nowIso,
                };

                const existingIdx = (curData.ledger || []).findIndex(
                  (x) => x.id === row.id || x.id === updatedRow.id || (row.bookingId && x.bookingId === row.bookingId)
                );
                const nextLedger =
                  existingIdx >= 0
                    ? (curData.ledger || []).map((x, idx) => (idx === existingIdx ? updatedRow : x))
                    : [updatedRow, ...(curData.ledger || [])];

                let nextBookings = curData.bookings;
                if (row.bookingId) {
                  if (mode !== "note" && releaseBooking) {
                    nextBookings = curData.bookings.filter((bk) => bk.id !== row.bookingId);
                  } else {
                    nextBookings = curData.bookings.map((bk) =>
                      bk.id === row.bookingId
                        ? { ...bk, paymentRef: reference.trim(), notes: notes.trim() }
                        : bk
                    );
                  }
                }

                const ok = await save({ ...curData, ledger: nextLedger, bookings: nextBookings });
                if (ok) {
                  setLedgerActionModal(null);
                  setNotice(
                    mode === "note"
                      ? "Transaction note & reference updated."
                      : mode === "refund"
                        ? "Transaction marked as Refunded in Ledger."
                        : "Transaction recorded as Cancelled (Funds Retained)."
                  );
                  setTimeout(() => setNotice(""), 4000);
                }
              }}
            >
              <div className="info">
                <b>{ledgerActionModal.row.guestName}</b> · {ledgerActionModal.row.propertyName} ({ledgerActionModal.row.date})
              </div>
              {ledgerActionModal.mode !== "note" && (
                <div style={{ display: "flex", gap: 8 }}>
                  <button
                    type="button"
                    className={ledgerActionModal.mode === "refund" ? "primary" : "secondary"}
                    onClick={() => setLedgerActionModal({ ...ledgerActionModal, mode: "refund" })}
                  >
                    Refunded (Money Returned)
                  </button>
                  <button
                    type="button"
                    className={ledgerActionModal.mode === "cancelled_retained" ? "primary" : "secondary"}
                    onClick={() => setLedgerActionModal({ ...ledgerActionModal, mode: "cancelled_retained" })}
                  >
                    Cancelled (Funds Retained)
                  </button>
                </div>
              )}
              <div className="grid2">
                <label>
                  Reference #
                  <input
                    value={ledgerActionModal.reference}
                    onChange={(e) => setLedgerActionModal({ ...ledgerActionModal, reference: e.target.value })}
                    placeholder="Transfer reference"
                  />
                </label>
                {ledgerActionModal.mode !== "note" && (
                  <label>
                    Amount ({ledgerActionModal.row.currency})
                    <input
                      type="number"
                      step="0.01"
                      value={ledgerActionModal.amount}
                      onChange={(e) => setLedgerActionModal({ ...ledgerActionModal, amount: e.target.value })}
                    />
                  </label>
                )}
              </div>
              {ledgerActionModal.mode !== "note" && (
                <label>
                  Quick Reason Preset
                  <select
                    value=""
                    onChange={(e) => {
                      const val = e.target.value;
                      if (!val) return;
                      setLedgerActionModal({
                        ...ledgerActionModal,
                        reasonCategory: val,
                        notes: ledgerActionModal.notes ? `${val} — ${ledgerActionModal.notes}` : val,
                      });
                    }}
                  >
                    <option value="">-- Select a common reason (optional) --</option>
                    {(ledgerActionModal.mode === "refund" ? REFUND_REASON_PRESETS : RETAINED_REASON_PRESETS).map((preset) => (
                      <option key={preset} value={preset}>{preset}</option>
                    ))}
                  </select>
                </label>
              )}
              <label>
                {ledgerActionModal.mode === "note"
                  ? "Accounting Note / Reason"
                  : ledgerActionModal.mode === "refund"
                    ? "Refund Reason / Note *"
                    : "Cancellation & Rule Violation Reason *"}
                <textarea
                  rows={3}
                  required={ledgerActionModal.mode !== "note"}
                  value={ledgerActionModal.notes}
                  onChange={(e) => setLedgerActionModal({ ...ledgerActionModal, notes: e.target.value })}
                  placeholder={
                    ledgerActionModal.mode === "refund"
                      ? "Explain why this payment was refunded..."
                      : ledgerActionModal.mode === "cancelled_retained"
                        ? "Explain which rule/policy was violated and why funds were retained..."
                        : "Add accounting note..."
                  }
                />
              </label>
              {ledgerActionModal.mode !== "note" && ledgerActionModal.row.bookingId && (
                <label style={{ display: "flex", flexDirection: "row", alignItems: "center", gap: 8, fontSize: 13 }}>
                  <input
                    type="checkbox"
                    checked={ledgerActionModal.releaseBooking}
                    onChange={(e) => setLedgerActionModal({ ...ledgerActionModal, releaseBooking: e.target.checked })}
                    style={{ width: "auto" }}
                  />
                  Also remove/cancel linked reservation from Calendar so dates become available
                </label>
              )}
              <div className="dialogfoot">
                <button type="button" className="secondary" onClick={() => setLedgerActionModal(null)}>Cancel</button>
                <button className="primary" disabled={saving}>{saving ? "Saving…" : "Save"}</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
