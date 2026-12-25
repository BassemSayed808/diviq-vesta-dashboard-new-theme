"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import {
  calcNights,
  formatInvoiceNumber,
  loadPublicBooking,
  type PublicBookingBundle,
} from "../../../lib/guest-store";

export default function InvoicePage() {
  const params = useParams<{ id: string }>();
  const bookingId = params?.id || "";

  const [bundle, setBundle] = useState<PublicBookingBundle | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let active = true;
    void (async () => {
      const res = await loadPublicBooking(bookingId);
      if (!active) return;
      setBundle(res);
      setLoading(false);
    })();
    return () => {
      active = false;
    };
  }, [bookingId]);

  if (loading) {
    return (
      <div style={pageWrap}>
        <div style={cardStyle}>Loading Invoice…</div>
      </div>
    );
  }

  if (!bundle) {
    return (
      <div style={pageWrap}>
        <div style={cardStyle}>
          <h2>Invoice not found</h2>
          <p style={{ color: "#64646d" }}>
            No reservation matches this invoice link.
          </p>
        </div>
      </div>
    );
  }

  const { booking, property, paymentSettings } = bundle;
  const nights = calcNights(booking.start, booking.end);
  const totalNum = Number(String(booking.amount || "0").replace(/[^0-9.]/g, "")) || 0;
  const nightly = nights > 0 ? Math.round((totalNum / nights) * 100) / 100 : totalNum;
  const currency = property?.currency || paymentSettings.currency || "EGP";
  const invNo = formatInvoiceNumber(booking);
  const status = booking.paymentStatus || "unpaid";

  const statusBadge =
    status === "paid"
      ? { label: "PAID", bg: "#e8f8f0", color: "#0b7a4b" }
      : status === "pending_verification"
        ? { label: "PENDING VERIFICATION", bg: "#eef0ff", color: "#3b42d6" }
        : { label: "UNPAID", bg: "#fef5e6", color: "#a65e00" };

  return (
    <div style={pageWrap} className="print-page-wrap">
      <style>{`
        @media print {
          @page { size: A4; margin: 12mm; }
          body { background: #ffffff !important; }
          .no-print { display: none !important; }
          .print-page-wrap { padding: 0 !important; background: #ffffff !important; }
          .print-card {
            box-shadow: none !important;
            border: none !important;
            max-width: 100% !important;
            padding: 0 !important;
          }
        }
      `}</style>

      <div style={cardStyle} className="print-card">
        {/* Top Action Bar */}
        <div
          className="no-print"
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            marginBottom: 20,
            paddingBottom: 14,
            borderBottom: "1px solid #e5e5df",
          }}
        >
          <span style={{ fontSize: 12, color: "#64646d", fontWeight: 600 }}>
            DIVIQ · Tax / Accommodation Invoice (Fatwora)
          </span>
          <button
            type="button"
            onClick={() => window.print()}
            style={{
              background: "#111113",
              color: "#ffffff",
              border: "none",
              borderRadius: 8,
              padding: "9px 16px",
              fontSize: 13,
              fontWeight: 600,
              cursor: "pointer",
            }}
          >
            Download / Print PDF
          </button>
        </div>

        {/* Invoice Header */}
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "flex-start",
            marginBottom: 24,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <img
              src="/diviq-logo.png"
              alt="DIVIQ Hospitality"
              style={{ height: 44, width: "auto", objectFit: "contain" }}
            />
            <div>
              <div style={{ fontSize: 20, fontWeight: 800 }}>INVOICE / فاتورة</div>
              <div style={{ fontSize: 12, color: "#64646d" }}>
                {paymentSettings.accountHolder || "DIVIQ Hospitality"}
              </div>
            </div>
          </div>

          <div style={{ textAlign: "right" }}>
            <div style={{ fontSize: 16, fontWeight: 800 }}>{invNo}</div>
            <div style={{ fontSize: 12, color: "#64646d", marginTop: 2 }}>
              Issue Date: {new Date().toISOString().slice(0, 10)}
            </div>
            <span
              style={{
                display: "inline-block",
                marginTop: 8,
                padding: "4px 10px",
                borderRadius: 999,
                fontSize: 11,
                fontWeight: 800,
                background: statusBadge.bg,
                color: statusBadge.color,
              }}
            >
              {statusBadge.label}
            </span>
          </div>
        </div>

        {/* Bill To / Stay Summary */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "1fr 1fr",
            gap: 16,
            marginBottom: 24,
            background: "#f8f8f6",
            border: "1px solid #e5e5df",
            borderRadius: 12,
            padding: 16,
          }}
        >
          <div>
            <div style={cap}>Billed To</div>
            <div style={{ fontSize: 15, fontWeight: 700 }}>{booking.guest}</div>
            {booking.guestPhone && (
              <div style={{ fontSize: 12, color: "#64646d" }}>
                Tel: {booking.guestPhone}
              </div>
            )}
            {booking.guestEmail && (
              <div style={{ fontSize: 12, color: "#64646d" }}>
                {booking.guestEmail}
              </div>
            )}
            {booking.guestIdNumber && (
              <div style={{ fontSize: 12, color: "#64646d" }}>
                ID/Passport: {booking.guestIdNumber}
              </div>
            )}
          </div>
          <div>
            <div style={cap}>Accommodation Details</div>
            <div style={{ fontSize: 15, fontWeight: 700 }}>
              {property?.name || "Apartment Stay"}
            </div>
            {property?.area && (
              <div style={{ fontSize: 12, color: "#64646d" }}>
                Location: {property.area}
              </div>
            )}
            <div style={{ fontSize: 12, color: "#64646d" }}>
              Stay: {booking.start} to {booking.end} ({nights}{" "}
              {nights === 1 ? "night" : "nights"})
            </div>
          </div>
        </div>

        {/* Line Items Table */}
        <table
          style={{
            width: "100%",
            borderCollapse: "collapse",
            marginBottom: 22,
            fontSize: 13.5,
          }}
        >
          <thead>
            <tr
              style={{
                background: "#111113",
                color: "#ffffff",
                textAlign: "left",
              }}
            >
              <th style={thStyle}>Description</th>
              <th style={thStyle}>Dates</th>
              <th style={{ ...thStyle, textAlign: "center" }}>Nights</th>
              <th style={{ ...thStyle, textAlign: "right" }}>Rate / Night</th>
              <th style={{ ...thStyle, textAlign: "right" }}>Total</th>
            </tr>
          </thead>
          <tbody>
            <tr style={{ borderBottom: "1px solid #e5e5df" }}>
              <td style={tdStyle}>
                <strong>{property?.name || "Serviced Apartment"}</strong>
                <div style={{ fontSize: 12, color: "#64646d" }}>
                  Direct Reservation Accommodation
                </div>
              </td>
              <td style={tdStyle}>
                {booking.start} — {booking.end}
              </td>
              <td style={{ ...tdStyle, textAlign: "center" }}>{nights}</td>
              <td style={{ ...tdStyle, textAlign: "right" }}>
                {nightly.toLocaleString()} {currency}
              </td>
              <td style={{ ...tdStyle, textAlign: "right", fontWeight: 700 }}>
                {totalNum.toLocaleString()} {currency}
              </td>
            </tr>
          </tbody>
        </table>

        {/* Totals */}
        <div
          style={{
            display: "flex",
            justifyContent: "flex-end",
            marginBottom: 24,
          }}
        >
          <div
            style={{
              width: 280,
              border: "1px solid #e5e5df",
              borderRadius: 10,
              padding: 14,
              background: "#fafaf8",
            }}
          >
            <div style={totRow}>
              <span>Subtotal</span>
              <span>
                {totalNum.toLocaleString()} {currency}
              </span>
            </div>
            <div style={totRow}>
              <span>Paid</span>
              <span>
                {status === "paid" ? totalNum.toLocaleString() : "0"} {currency}
              </span>
            </div>
            <div
              style={{
                ...totRow,
                borderTop: "1px solid #d4d4d8",
                paddingTop: 8,
                marginTop: 8,
                fontSize: 16,
                fontWeight: 800,
              }}
            >
              <span>Balance Due</span>
              <span>
                {status === "paid" ? "0" : totalNum.toLocaleString()} {currency}
              </span>
            </div>
          </div>
        </div>

        {/* Payment Details */}
        <div
          style={{
            border: "1px solid #e5e5df",
            borderRadius: 12,
            padding: 14,
            fontSize: 12.5,
            background: "#fcfcfa",
          }}
        >
          <div style={{ fontWeight: 700, marginBottom: 6 }}>
            Payment Information (Direct Transfer)
          </div>
          {status === "paid" ? (
            <div style={{ color: "#0b7a4b", fontWeight: 600 }}>
              Payment received & confirmed
              {booking.paymentConfirmedAt
                ? ` on ${new Date(booking.paymentConfirmedAt).toLocaleString()}`
                : ""}
              {booking.paymentRef ? ` · Ref: ${booking.paymentRef}` : ""}.
            </div>
          ) : (
            <div style={{ color: "#44444c", lineHeight: 1.7 }}>
              <div>
                <strong>InstaPay:</strong> {paymentSettings.instapayHandle} (
                {paymentSettings.instapayLink})
              </div>
              <div>
                <strong>Bank:</strong> {paymentSettings.bankName} ·{" "}
                <strong>Account Holder:</strong> {paymentSettings.accountHolder}
              </div>
              <div>
                <strong>IBAN:</strong> {paymentSettings.iban}
                {paymentSettings.accountNumber
                  ? ` · Account: ${paymentSettings.accountNumber}`
                  : ""}
              </div>
            </div>
          )}
        </div>

        {booking.notes && (
          <div style={{ marginTop: 14, fontSize: 12, color: "#64646d" }}>
            <strong>Notes:</strong> {booking.notes}
          </div>
        )}

        <div
          style={{
            marginTop: 28,
            paddingTop: 12,
            borderTop: "1px solid #e5e5df",
            display: "flex",
            justifyContent: "space-between",
            fontSize: 11,
            color: "#64646d",
          }}
        >
          <span>Thank you for choosing DIVIQ Hospitality</span>
          <span>
            {invNo} · Reservation {booking.id.slice(0, 8).toUpperCase()}
          </span>
        </div>
      </div>
    </div>
  );
}

const pageWrap: React.CSSProperties = {
  minHeight: "100vh",
  background: "#f4f4f1",
  padding: "28px 16px",
  fontFamily: "'Segoe UI', Tahoma, Geneva, Verdana, sans-serif",
  color: "#111113",
};

const cardStyle: React.CSSProperties = {
  maxWidth: 820,
  margin: "0 auto",
  background: "#ffffff",
  border: "1px solid #e5e5df",
  borderRadius: 16,
  padding: 28,
  boxShadow: "0 10px 30px rgba(17,17,19,0.06)",
};

const cap: React.CSSProperties = {
  fontSize: 11,
  textTransform: "uppercase",
  letterSpacing: "0.05em",
  color: "#64646d",
  fontWeight: 700,
  marginBottom: 4,
};

const thStyle: React.CSSProperties = {
  padding: "10px 12px",
  fontSize: 12,
  fontWeight: 700,
};

const tdStyle: React.CSSProperties = {
  padding: "12px",
  verticalAlign: "top",
};

const totRow: React.CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  fontSize: 13.5,
  marginBottom: 6,
};
