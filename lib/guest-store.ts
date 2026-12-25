import {
  type Booking,
  type Data,
  type PaymentSettings,
  type Property,
  defaultPaymentSettings,
} from "./calendar";

export const WORKSPACE_STORAGE_KEY = "diviq_pms_workspace_v1";

export interface PublicBookingBundle {
  booking: Booking;
  property: Property | null;
  paymentSettings: PaymentSettings;
  source: "cloud" | "local";
}

export async function loadPublicBooking(
  id: string
): Promise<PublicBookingBundle | null> {
  // 1) Try cloud endpoint first
  try {
    const res = await fetch(`/api/public/booking/${encodeURIComponent(id)}`, {
      cache: "no-store",
    });
    if (res.ok) {
      const json = (await res.json()) as {
        booking: Booking;
        property: Property | null;
        paymentSettings: PaymentSettings;
      };
      return {
        booking: json.booking,
        property: json.property,
        paymentSettings: json.paymentSettings || defaultPaymentSettings(),
        source: "cloud",
      };
    }
  } catch {
    // ignore network error and fall back to localStorage
  }

  // 2) Fallback to localStorage on same device
  if (typeof window !== "undefined") {
    try {
      const raw = localStorage.getItem(WORKSPACE_STORAGE_KEY);
      if (raw) {
        const data = JSON.parse(raw) as Data;
        const booking = (data.bookings || []).find((b) => b.id === id);
        if (booking) {
          const property =
            (data.properties || []).find((p) => p.id === booking.property) ||
            null;
          return {
            booking,
            property,
            paymentSettings: data.paymentSettings || defaultPaymentSettings(),
            source: "local",
          };
        }
      }
    } catch {
      // ignore parse error
    }
  }

  return null;
}

export async function updatePublicBooking(
  id: string,
  patch: Partial<Booking>
): Promise<Booking | null> {
  let updatedFromCloud: Booking | null = null;

  // 1) Try cloud PATCH
  try {
    const res = await fetch(`/api/public/booking/${encodeURIComponent(id)}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(patch),
    });
    if (res.ok) {
      const json = (await res.json()) as { booking: Booking };
      updatedFromCloud = json.booking;
    }
  } catch {
    // fall back to localStorage
  }

  // 2) Also update localStorage if present
  if (typeof window !== "undefined") {
    try {
      const raw = localStorage.getItem(WORKSPACE_STORAGE_KEY);
      if (raw) {
        const data = JSON.parse(raw) as Data;
        const idx = (data.bookings || []).findIndex((b) => b.id === id);
        if (idx >= 0) {
          const merged: Booking = updatedFromCloud || {
            ...data.bookings[idx],
            ...patch,
          };
          const nextBookings = [...data.bookings];
          nextBookings[idx] = merged;
          localStorage.setItem(
            WORKSPACE_STORAGE_KEY,
            JSON.stringify({ ...data, bookings: nextBookings })
          );
          return merged;
        }
      }
    } catch {
      // ignore
    }
  }

  return updatedFromCloud;
}

export function calcNights(start: string, end: string): number {
  const diff = Math.round((Date.parse(end) - Date.parse(start)) / 86400000);
  return Math.max(1, diff);
}

export function formatInvoiceNumber(booking: Booking): string {
  if (booking.invoiceNumber) return booking.invoiceNumber;
  const year = (booking.start || new Date().toISOString().slice(0, 4)).slice(0, 4);
  const short = booking.id.replace(/[^a-zA-Z0-9]/g, "").slice(-5).toUpperCase();
  return `INV-${year}-${short || "0001"}`;
}
