# DIVIQ PMS — Developer Handoff Guide (Cloudflare + Supabase + Auth)

This guide explains how the backend routes work, why some features appear "UI-only" without environment variables, and how to deploy on **Cloudflare** and migrate storage/auth to **Supabase**.

---

## 1. Why Functions Fail Without Setup

When cloning from GitHub, secret keys are excluded. Without them:
- `/api/workspace`, `/api/public/booking/[id]`, and `/api/pricing/year` return `503 Cloud storage not configured`.
- The dashboard falls back to browser `localStorage`, and guest links (`/pay/[id]`, `/reg/[id]`, `/invoice/[id]`) return **Not found**.
- `/api/email/send` cannot send emails without `RESEND_API_KEY` or `GMAIL_APP_PASSWORD`.

Copy `.env.example` to `.env.local` (or set the keys in **Cloudflare Dashboard → Settings → Environment Variables**).

---

## 2. Cloudflare Deployment Rules

1. **Do NOT use `output: "export"` (Static Export)** in `next.config.ts`. Static export strips the entire `app/api/` directory.
   - Use **`@opennextjs/cloudflare`** (Cloudflare Workers Next.js adapter) with `nodejs_compat` enabled so Server Routes (`app/api/**`) work.
2. **Email on Cloudflare:**
   - `nodemailer` (Gmail SMTP) uses Node TCP sockets, which do not work reliably in Cloudflare Workers.
   - Use **`RESEND_API_KEY`** + **`RESEND_FROM_EMAIL`** — `app/api/email/send/route.ts` already supports Resend via standard HTTP `fetch`.
3. **Browser-side OCR:**
   - `lib/receipt-ocr.ts` uses `tesseract.js` in the browser (no server API keys or server CPU needed).

---

## 3. Architecture & Route Map

### Data Storage (Currently Upstash Redis)
All workspace persistence is isolated to **3 API route files** using `diviq:pms:workspace` and `diviq:vesta:year-pricing`:
- `app/api/workspace/route.ts` — `GET` & `PUT` workspace (`properties`, `bookings`, `ledger`, `paymentSettings`, `calendar`, `revision`)
- `app/api/public/booking/[id]/route.ts` — `GET` & `PATCH` single booking (used by guest Payment & Registration Card pages)
- `app/api/pricing/year/route.ts` — `GET` & `PUT` 365-day Vesta pricing cache

### External Sync & Email Routes
- `app/api/calendar/sync/route.ts` — Fetches & parses external iCal (`.ics`) feeds
- `app/api/vesta/scrape/route.ts` — Live pricing & availability scraper from `vesta-hospitality.com`
- `app/api/email/send/route.ts` — Sends Confirmation, Payment Link, RC & Location, and Payment Receipt emails

### UI Pages
- `app/page.tsx` → `app/dashboard.tsx` — Main PMS Dashboard (Timeline, Properties, Bookings, Pricing, Ledger, Vesta Live)
- `app/pay/[id]/page.tsx` — Guest Payment Portal (transfer screenshot upload + auto OCR ref extraction)
- `app/reg/[id]/page.tsx` — Guest Registration Card (ID/phone/email + signature canvas + Google Maps link)
- `app/invoice/[id]/page.tsx` — Guest Printable Invoice

---

## 4. Migrating to Supabase + Adding Authentication

### Step A: Add Supabase Auth (Keep Guest Routes Public!)
When adding Supabase Auth middleware (`middleware.ts`), **protect** the admin dashboard and admin APIs, while leaving guest portals **public**:
- **Protected (require login):**
  - `/`
  - `/api/workspace`
  - `/api/email/send`
  - `/api/calendar/sync`
  - `/api/vesta/scrape`
  - `/api/pricing/year`
- **Public (NO login required — sent to guests):**
  - `/pay/[id]`
  - `/reg/[id]`
  - `/invoice/[id]`
  - `/api/public/booking/[id]`

### Step B: Migrate Storage from Redis to Supabase
You do **not** need to rewrite `app/dashboard.tsx`. Keep the exact same JSON shapes defined in `lib/calendar.ts` (`Data`, `Property`, `Booking`, `LedgerEntry`, `PaymentSettings`) and replace `redisGet` / `redisSet` inside:
1. `app/api/workspace/route.ts`
2. `app/api/public/booking/[id]/route.ts`
3. `app/api/pricing/year/route.ts`

Start by connecting Upstash Redis first so every feature works end-to-end, then swap those 3 routes to Supabase tables/queries one by one.
