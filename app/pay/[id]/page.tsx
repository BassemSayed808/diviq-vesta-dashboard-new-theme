"use client";

import { useEffect, useState } from "react";
import { useParams } from "next/navigation";
import {
  calcNights,
  loadPublicBooking,
  type PublicBookingBundle,
  updatePublicBooking,
} from "../../../lib/guest-store";
import { extractPaymentRefFromImage } from "../../../lib/receipt-ocr";

async function compressImageToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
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
}

export default function GuestPaymentLinkPage() {
  const params = useParams<{ id: string }>();
  const bookingId = params?.id || "";

  const [bundle, setBundle] = useState<PublicBookingBundle | null>(null);
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState("");
  const [receiptPreview, setReceiptPreview] = useState("");
  const [paymentRef, setPaymentRef] = useState("");
  const [scanningRef, setScanningRef] = useState(false);
  const [ocrHint, setOcrHint] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [msg, setMsg] = useState("");

  useEffect(() => {
    let active = true;
    void (async () => {
      const res = await loadPublicBooking(bookingId);
      if (!active) return;
      setBundle(res);
      if (res) {
        setReceiptPreview(res.booking.paymentReceipt || "");
        setPaymentRef(res.booking.paymentRef || "");
      }
      setLoading(false);
    })();
    return () => {
      active = false;
    };
  }, [bookingId]);

  const copyText = async (label: string, val: string) => {
    try {
      await navigator.clipboard.writeText(val);
      setCopied(label);
      setTimeout(() => setCopied(""), 2000);
    } catch {
      // ignore
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await compressImageToDataUrl(file);
      setReceiptPreview(dataUrl);
      setMsg("");
      setOcrHint("");
      setScanningRef(true);
      try {
        const res = await extractPaymentRefFromImage(dataUrl);
        if (res.ref) {
          setPaymentRef((prev) => prev.trim() || res.ref);
          setOcrHint(`Auto-detected Ref: ${res.ref} (please verify)`);
        } else {
          setOcrHint("Could not auto-detect reference number — you can enter it manually.");
        }
      } catch {
        setOcrHint("Could not auto-detect reference number — you can enter it manually.");
      } finally {
        setScanningRef(false);
      }
    } catch {
      setMsg("Please select a valid image file (PNG/JPG).");
    }
  };

  const handleSubmitReceipt = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bundle) return;
    if (!receiptPreview) {
      setMsg("Please upload your transfer screenshot / receipt first.");
      return;
    }
    setSubmitting(true);
    setMsg("");
    const updated = await updatePublicBooking(bookingId, {
      paymentReceipt: receiptPreview,
      paymentRef: paymentRef.trim(),
      paymentSubmittedAt: new Date().toISOString(),
      paymentStatus:
        bundle.booking.paymentStatus === "paid"
          ? "paid"
          : "pending_verification",
    });
    setSubmitting(false);
    if (updated) {
      setBundle({ ...bundle, booking: updated });
      setMsg("Receipt submitted! Our team will verify and confirm shortly.");
    } else {
      setMsg("Could not submit receipt. Please try again.");
    }
  };

  if (loading) {
    return (
      <div style={pageWrap}>
        <div style={cardStyle}>Loading Payment Link…</div>
      </div>
    );
  }

  if (!bundle) {
    return (
      <div style={pageWrap}>
        <div style={cardStyle}>
          <h2>Payment link not found</h2>
          <p style={{ color: "#64646d" }}>
            This reservation link is invalid or has been removed.
          </p>
        </div>
      </div>
    );
  }

  const { booking, property, paymentSettings } = bundle;
  const nights = calcNights(booking.start, booking.end);
  const currency = property?.currency || paymentSettings.currency || "EGP";
  const status = booking.paymentStatus || "unpaid";

  return (
    <div style={pageWrap}>
      <div style={cardStyle}>
        {/* Header */}
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            marginBottom: 18,
            paddingBottom: 14,
            borderBottom: "1px solid #e5e5df",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
            <img
              src="/diviq-logo.png"
              alt="DIVIQ"
              style={{ height: 36, width: "auto" }}
            />
            <div>
              <div style={{ fontSize: 16, fontWeight: 800 }}>
                DIVIQ Direct Payment
              </div>
              <div style={{ fontSize: 12, color: "#64646d" }}>
                Reservation #{booking.id.slice(0, 8).toUpperCase()}
              </div>
            </div>
          </div>
          <span
            style={{
              padding: "5px 12px",
              borderRadius: 999,
              fontSize: 11.5,
              fontWeight: 800,
              background:
                status === "paid"
                  ? "#e8f8f0"
                  : status === "pending_verification"
                    ? "#eef0ff"
                    : "#fef5e6",
              color:
                status === "paid"
                  ? "#0b7a4b"
                  : status === "pending_verification"
                    ? "#3b42d6"
                    : "#a65e00",
            }}
          >
            {status === "paid"
              ? "PAID"
              : status === "pending_verification"
                ? "PENDING VERIFICATION"
                : "AWAITING PAYMENT"}
          </span>
        </div>

        {/* Summary */}
        <div
          style={{
            background: "#111113",
            color: "#ffffff",
            borderRadius: 14,
            padding: 18,
            marginBottom: 18,
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            flexWrap: "wrap",
            gap: 12,
          }}
        >
          <div>
            <div style={{ fontSize: 12, color: "#a1a1aa" }}>
              {property?.name || "Serviced Apartment"} · {nights}{" "}
              {nights === 1 ? "Night" : "Nights"}
            </div>
            <div style={{ fontSize: 15, fontWeight: 700, marginTop: 2 }}>
              {booking.guest} ({booking.start} → {booking.end})
            </div>
          </div>
          <div style={{ textAlign: "right" }}>
            <div style={{ fontSize: 11, color: "#a1a1aa" }}>Amount Due</div>
            <div style={{ fontSize: 24, fontWeight: 800 }}>
              {booking.amount || "0"} {currency}
            </div>
          </div>
        </div>

        {status === "paid" ? (
          <div
            style={{
              background: "#e8f8f0",
              border: "1px solid #b7ebc9",
              color: "#0b7a4b",
              borderRadius: 12,
              padding: 16,
              fontWeight: 600,
              marginBottom: 16,
            }}
          >
            Your payment has been confirmed! Thank you for booking with DIVIQ.
          </div>
        ) : (
          <>
            {/* Option 1: InstaPay */}
            <div style={boxStyle}>
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  marginBottom: 8,
                  gap: 10,
                }}
              >
                <div>
                  <div style={{ fontSize: 15, fontWeight: 800 }}>
                    1. Pay via InstaPay
                  </div>
                  <div style={{ fontSize: 12, color: "#64646d" }}>
                    Instant transfer directly to our account (0% gateway fees)
                  </div>
                </div>
                {paymentSettings.instapayLink && (
                  <a
                    href={paymentSettings.instapayLink}
                    target="_blank"
                    rel="noreferrer"
                    style={{
                      background: "#5b21b6",
                      color: "#ffffff",
                      textDecoration: "none",
                      padding: "9px 14px",
                      borderRadius: 8,
                      fontSize: 13,
                      fontWeight: 700,
                      whiteSpace: "nowrap",
                    }}
                  >
                    Open InstaPay Link ↗
                  </a>
                )}
              </div>

              <div style={copyRow}>
                <span>
                  InstaPay Address:{" "}
                  <strong>{paymentSettings.instapayHandle}</strong>
                </span>
                <button
                  type="button"
                  onClick={() =>
                    void copyText("InstaPay", paymentSettings.instapayHandle)
                  }
                  style={copyBtn}
                >
                  {copied === "InstaPay" ? "Copied ✓" : "Copy"}
                </button>
              </div>
            </div>

            {/* Option 2: Bank Transfer / IBAN */}
            <div style={boxStyle}>
              <div style={{ fontSize: 15, fontWeight: 800, marginBottom: 4 }}>
                2. Bank Transfer (IBAN)
              </div>
              <div style={{ fontSize: 12, color: "#64646d", marginBottom: 10 }}>
                {paymentSettings.bankName} · {paymentSettings.accountHolder}
              </div>

              <div style={{ ...copyRow, marginBottom: 8 }}>
                <span>
                  IBAN: <strong>{paymentSettings.iban}</strong>
                </span>
                <button
                  type="button"
                  onClick={() => void copyText("IBAN", paymentSettings.iban)}
                  style={copyBtn}
                >
                  {copied === "IBAN" ? "Copied ✓" : "Copy IBAN"}
                </button>
              </div>

              {paymentSettings.accountNumber && (
                <div style={copyRow}>
                  <span>
                    Account No: <strong>{paymentSettings.accountNumber}</strong>
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      void copyText("Account", paymentSettings.accountNumber)
                    }
                    style={copyBtn}
                  >
                    {copied === "Account" ? "Copied ✓" : "Copy"}
                  </button>
                </div>
              )}
            </div>

            {/* Upload Receipt */}
            <form onSubmit={handleSubmitReceipt} style={boxStyle}>
              <div style={{ fontSize: 15, fontWeight: 800, marginBottom: 4 }}>
                3. Upload Transfer Screenshot / Receipt
              </div>
              <div style={{ fontSize: 12, color: "#64646d", marginBottom: 12 }}>
                Once you complete the transfer, upload the screenshot here so
                our dashboard marks your reservation as verified.
              </div>

              <input
                type="file"
                accept="image/*"
                onChange={(e) => void handleFileChange(e)}
                style={{ marginBottom: 10, fontSize: 13 }}
              />

              {receiptPreview && (
                <div style={{ marginBottom: 10 }}>
                  <img
                    src={receiptPreview}
                    alt="Transfer receipt"
                    style={{
                      maxHeight: 200,
                      maxWidth: "100%",
                      borderRadius: 8,
                      border: "1px solid #d4d4d8",
                    }}
                  />
                </div>
              )}

              <input
                type="text"
                value={paymentRef}
                onChange={(e) => setPaymentRef(e.target.value)}
                placeholder="Transfer reference number (auto-detected from screenshot)"
                style={{
                  width: "100%",
                  padding: "9px 11px",
                  borderRadius: 8,
                  border: "1px solid #d4d4d8",
                  fontSize: 13,
                  marginBottom: scanningRef || ocrHint ? 6 : 12,
                  boxSizing: "border-box",
                }}
              />
              {scanningRef && (
                <div style={{ fontSize: 12, color: "#3b42d6", marginBottom: 10, fontWeight: 600 }}>
                  Scanning screenshot for reference number…
                </div>
              )}
              {!scanningRef && ocrHint && (
                <div
                  style={{
                    fontSize: 12,
                    color: ocrHint.startsWith("Auto-detected") ? "#0b7a4b" : "#64646d",
                    marginBottom: 10,
                    fontWeight: 600,
                  }}
                >
                  {ocrHint}
                </div>
              )}

              <button
                type="submit"
                disabled={submitting}
                style={{
                  width: "100%",
                  background: "#111113",
                  color: "#ffffff",
                  border: "none",
                  borderRadius: 8,
                  padding: "11px 16px",
                  fontSize: 14,
                  fontWeight: 700,
                  cursor: "pointer",
                }}
              >
                {submitting
                  ? "Submitting…"
                  : status === "pending_verification"
                    ? "Update Transfer Receipt"
                    : "Submit Payment Receipt"}
              </button>

              {msg && (
                <div
                  style={{
                    marginTop: 10,
                    padding: "9px 12px",
                    borderRadius: 8,
                    fontSize: 13,
                    fontWeight: 600,
                    background: msg.includes("submitted")
                      ? "#e8f8f0"
                      : "#fdecec",
                    color: msg.includes("submitted") ? "#0b7a4b" : "#b42318",
                  }}
                >
                  {msg}
                </div>
              )}
            </form>
          </>
        )}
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
  maxWidth: 620,
  margin: "0 auto",
  background: "#ffffff",
  border: "1px solid #e5e5df",
  borderRadius: 16,
  padding: 24,
  boxShadow: "0 10px 30px rgba(17,17,19,0.06)",
};

const boxStyle: React.CSSProperties = {
  border: "1px solid #e5e5df",
  borderRadius: 12,
  padding: 16,
  marginBottom: 14,
  background: "#fcfcfa",
};

const copyRow: React.CSSProperties = {
  display: "flex",
  justifyContent: "space-between",
  alignItems: "center",
  gap: 8,
  background: "#ffffff",
  border: "1px solid #e5e5df",
  borderRadius: 8,
  padding: "8px 12px",
  fontSize: 13,
};

const copyBtn: React.CSSProperties = {
  background: "#f4f4f1",
  border: "1px solid #d4d4d8",
  borderRadius: 6,
  padding: "4px 10px",
  fontSize: 12,
  fontWeight: 600,
  cursor: "pointer",
};
