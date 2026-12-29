"use client";

import { useEffect, useRef, useState } from "react";
import { useParams } from "next/navigation";
import {
  calcNights,
  loadPublicBooking,
  type PublicBookingBundle,
  updatePublicBooking,
} from "../../../lib/guest-store";
import { findVestaLocation } from "../../../lib/vesta-locations";

export default function RegistrationCardPage() {
  const params = useParams<{ id: string }>();
  const bookingId = params?.id || "";

  const [bundle, setBundle] = useState<PublicBookingBundle | null>(null);
  const [loading, setLoading] = useState(true);
  const [signerName, setSignerName] = useState("");
  const [idNumber, setIdNumber] = useState("");
  const [phone, setPhone] = useState("");
  const [email, setEmail] = useState("");
  const [agreed, setAgreed] = useState(true);
  const [saving, setSaving] = useState(false);
  const [savedMsg, setSavedMsg] = useState("");
  const [hasStroke, setHasStroke] = useState(false);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);

  useEffect(() => {
    let active = true;
    void (async () => {
      const res = await loadPublicBooking(bookingId);
      if (!active) return;
      setBundle(res);
      if (res) {
        setSignerName(res.booking.regSignerName || res.booking.guest || "");
        setIdNumber(res.booking.guestIdNumber || "");
        setPhone(res.booking.guestPhone || "");
        setEmail(res.booking.guestEmail || "");
      }
      setLoading(false);
    })();
    return () => {
      active = false;
    };
  }, [bookingId]);

  const getPoint = (
    e: React.PointerEvent<HTMLCanvasElement>,
    canvas: HTMLCanvasElement
  ) => {
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / rect.width;
    const scaleY = canvas.height / rect.height;
    return {
      x: (e.clientX - rect.left) * scaleX,
      y: (e.clientY - rect.top) * scaleY,
    };
  };

  const onPointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    canvas.setPointerCapture(e.pointerId);
    drawingRef.current = true;
    const pt = getPoint(e, canvas);
    ctx.beginPath();
    ctx.moveTo(pt.x, pt.y);
    ctx.lineWidth = 2.4;
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.strokeStyle = "#111113";
  };

  const onPointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!drawingRef.current) return;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    const pt = getPoint(e, canvas);
    ctx.lineTo(pt.x, pt.y);
    ctx.stroke();
    setHasStroke(true);
  };

  const onPointerUp = () => {
    drawingRef.current = false;
  };

  const clearCanvas = () => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext("2d");
    if (!ctx) return;
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    setHasStroke(false);
  };

  const handleSaveSignature = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bundle) return;
    if (!agreed) {
      setSavedMsg("Please confirm the check-in terms before signing.");
      return;
    }

    let signatureData = bundle.booking.regSignature || "";
    if (hasStroke && canvasRef.current) {
      signatureData = canvasRef.current.toDataURL("image/png");
    }
    if (!signatureData) {
      setSavedMsg("Please draw your signature in the signature box.");
      return;
    }

    setSaving(true);
    setSavedMsg("");
    const updated = await updatePublicBooking(bookingId, {
      regSignerName: signerName.trim() || bundle.booking.guest,
      guestIdNumber: idNumber.trim(),
      guestPhone: phone.trim(),
      guestEmail: email.trim(),
      regSignature: signatureData,
      regSignedAt: new Date().toISOString(),
    });
    setSaving(false);

    if (updated) {
      setBundle({ ...bundle, booking: updated });
      setHasStroke(false);
      setSavedMsg("Registration Card signed & saved successfully.");
    } else {
      setSavedMsg("Could not save signature. Please try again.");
    }
  };

  if (loading) {
    return (
      <div style={pageWrap}>
        <div style={cardStyle}>Loading Registration Card…</div>
      </div>
    );
  }

  if (!bundle) {
    return (
      <div style={pageWrap}>
        <div style={cardStyle}>
          <h2 style={{ marginBottom: 8 }}>Reservation not found</h2>
          <p style={{ color: "#64646d" }}>
            This registration card link is invalid or the reservation was removed.
          </p>
        </div>
      </div>
    );
  }

  const { booking, property } = bundle;
  const nights = calcNights(booking.start, booking.end);
  const isElGouna = /gouna/i.test(`${property?.area || ""} ${property?.name || ""}`);
  const customMapUrl = (
    property?.locationUrl ||
    (property?.name ? findVestaLocation(property.name) : "")
  ).trim();
  const mapUrl = /^https?:\/\//i.test(customMapUrl)
    ? customMapUrl
    : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent([property?.name, property?.area].filter(Boolean).join(" ") || "Egypt")}`;
  const rulesList = isElGouna
    ? [
        "All guests are subject to approval by the El Gouna Community in accordance with its rules and regulations. The approval process and any disapprovals are entirely beyond VESTA’s control, and the Community does not provide reasons for rejected IDs.",
        "Please send a clear copy of the passport or valid ID for all guests at least 24 to 48 hours before arrival to arrange entry permits. For same-day bookings, IDs must be sent before 3:00 PM (Cairo time). All guest IDs must be submitted to El Gouna Community for approval according to the community rules.",
        "Guest Communication: For all reservations, excluding last minute bookings, guest will be contacted three days prior to their arrival.",
        "Access Code: The access code will be sent to the guest at the official check-in time of 3:00 PM (Egypt local time).",
        "Amount should be collected 7 days before arrival to avoid automated cancellation.",
        "Guests will be requested to sign an online registration card upon arrival.",
        "Self-Check in and out — Check-in: 3:00 PM · Check-out: 12:00 PM.",
        "No late check out is permitted.",
        "No early check in is permitted.",
        "Smoking Not Allowed.",
        "A USD 300 security deposit will be held on your credit card during your stay and released after check-out.",
        "Guests may also be asked to provide a valid Egyptian residence or visit visa, where applicable.",
        "Pets allowed upon prior approval; however, aggressive dog breeds are strictly prohibited.",
        "Proof of relation may be asked to be provided to us (example: Marriage Certificate).",
        "Unmarried couples, visitors and mixed groups are not allowed.",
      ]
    : [
        "Please send a clear copy of the passport or valid ID for all guests at least 24 to 48 hours before arrival to arrange entry permits. For same-day bookings, IDs must be sent before 3:00 PM (Cairo time), so we can provide entry permits.",
        "Guest Communication: For all reservations, excluding last minute bookings, guest will be contacted three days prior to their arrival.",
        "Access Code: The access code will be sent to the guest at the official check-in time of 3:00 PM (Egypt local time).",
        "Amount should be collected 7 days before arrival to avoid automated cancellation.",
        "Guest will be requested to sign an online registration card upon arrival.",
        "Self-Check in and out — Check-in: 3:00 PM · Check-out: 12:00 PM.",
        "No late check out is permitted.",
        "No early check in is permitted.",
        "Smoking Not Allowed.",
        "A USD 300 security deposit will be held on your credit card during your stay and released after check-out.",
        "Guests may also be asked to provide a valid Egyptian residence or visit visa, where applicable.",
        "Pets Not allowed.",
        "Proof of relation may be asked to be provided to us (example: Marriage Certificate).",
        "Unmarried couples, visitors and mixed groups are not allowed.",
      ];

  return (
    <div style={pageWrap} className="print-page-wrap">
      <style>{`
        @media print {
          @page { size: A4; margin: 10mm; }
          body { background: #ffffff !important; }
          .no-print { display: none !important; }
          .print-page-wrap { padding: 0 !important; background: #ffffff !important; }
          .print-card {
            box-shadow: none !important;
            border: 1px solid #d4d4d8 !important;
            max-width: 100% !important;
            padding: 20px !important;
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
            gap: 12,
            marginBottom: 18,
            paddingBottom: 14,
            borderBottom: "1px solid #e5e5df",
          }}
        >
          <span style={{ fontSize: 12, color: "#64646d", fontWeight: 600 }}>
            DIVIQ · Guest Registration Card
          </span>
          <div style={{ display: "flex", gap: 8 }}>
            <button
              type="button"
              onClick={() => window.print()}
              style={primaryBtn}
            >
              Download / Print PDF
            </button>
          </div>
        </div>

        {/* Branded Header */}
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "flex-start",
            gap: 16,
            marginBottom: 20,
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
            <img
              src="/diviq-logo.png"
              alt="DIVIQ"
              style={{ height: 42, width: "auto", objectFit: "contain" }}
            />
            <div>
              <h1 style={{ fontSize: 20, fontWeight: 800, margin: 0 }}>
                GUEST REGISTRATION CARD
              </h1>
              <div style={{ fontSize: 12, color: "#64646d" }}>
                Check-In Confirmation & Apartment Entry Agreement
              </div>
            </div>
          </div>
          <div style={{ textAlign: "right", fontSize: 12 }}>
            <div
              style={{
                display: "inline-block",
                padding: "4px 10px",
                borderRadius: 999,
                fontWeight: 700,
                background: booking.regSignature ? "#e8f8f0" : "#fef5e6",
                color: booking.regSignature ? "#0b7a4b" : "#a65e00",
              }}
            >
              {booking.regSignature ? "SIGNED" : "PENDING SIGNATURE"}
            </div>
            <div style={{ color: "#64646d", marginTop: 6 }}>
              Ref: {booking.id.slice(0, 8).toUpperCase()}
            </div>
          </div>
        </div>

        {/* Stay & Apartment Details */}
        <div
          style={{
            display: "grid",
            gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
            gap: 12,
            background: "#f8f8f6",
            border: "1px solid #e5e5df",
            borderRadius: 12,
            padding: 16,
            marginBottom: 18,
          }}
        >
          <div>
            <div style={labelCap}>Apartment / Unit</div>
            <div style={valStrong}>{property?.name || "Assigned Unit"}</div>
            {property?.area && (
              <div style={{ fontSize: 12, color: "#64646d" }}>
                {property.area} · {property.bedrooms} BR
              </div>
            )}
            <div style={{ marginTop: 4 }}>
              <a
                href={mapUrl}
                target="_blank"
                rel="noreferrer"
                style={{ fontSize: 12, color: "#721c24", fontWeight: 600, textDecoration: "none" }}
              >
                View Apartment Location on Map ↗
              </a>
            </div>
          </div>
          <div>
            <div style={labelCap}>Guest Name</div>
            <div style={valStrong}>{signerName || booking.guest}</div>
            {idNumber && (
              <div style={{ fontSize: 12, color: "#64646d" }}>
                ID / Passport: {idNumber}
              </div>
            )}
          </div>
          <div>
            <div style={labelCap}>Check-in / Check-out</div>
            <div style={valStrong}>
              {booking.start} → {booking.end}
            </div>
            <div style={{ fontSize: 12, color: "#64646d" }}>
              {nights} {nights === 1 ? "Night" : "Nights"}
            </div>
          </div>
          <div>
            <div style={labelCap}>Total Reservation Amount</div>
            <div style={valStrong}>
              {booking.amount || "—"} {property?.currency || "EGP"}
            </div>
            <div style={{ fontSize: 12, color: "#64646d" }}>
              Source: {booking.source || "Direct"}
            </div>
          </div>
        </div>

        {/* Terms */}
        <div
          style={{
            border: "1px solid #e5e5df",
            borderRadius: 12,
            padding: 14,
            marginBottom: 18,
            fontSize: 12.5,
            lineHeight: 1.6,
            color: "#333338",
          }}
        >
          <div style={{ fontWeight: 700, marginBottom: 6 }}>
            Confirmation &amp; House Rules ({isElGouna ? "El Gouna" : "Cairo"})
          </div>
          <ul style={{ margin: 0, paddingLeft: 18 }}>
            {rulesList.map((ruleText, i) => (
              <li key={i} style={{ marginBottom: 4 }}>
                {ruleText}
              </li>
            ))}
          </ul>
        </div>

        {/* Interactive Form (hidden only if already signed & printing, inputs become clean text in print) */}
        <form onSubmit={handleSaveSignature}>
          <div
            className="no-print"
            style={{
              display: "grid",
              gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
              gap: 12,
              marginBottom: 16,
            }}
          >
            <label style={fieldLabel}>
              Full Name (as on ID / Passport)
              <input
                style={inputStyle}
                required
                value={signerName}
                onChange={(e) => setSignerName(e.target.value)}
                placeholder="Guest full name"
              />
            </label>
            <label style={fieldLabel}>
              National ID / Passport Number
              <input
                style={inputStyle}
                required
                value={idNumber}
                onChange={(e) => setIdNumber(e.target.value)}
                placeholder="e.g. 2990101... or A1234567"
              />
            </label>
            <label style={fieldLabel}>
              Phone / WhatsApp
              <input
                style={inputStyle}
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                placeholder="+20 1..."
              />
            </label>
            <label style={fieldLabel}>
              Email
              <input
                style={inputStyle}
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="guest@example.com"
              />
            </label>
          </div>

          {/* Signature Box */}
          <div style={{ marginBottom: 14 }}>
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                marginBottom: 6,
              }}
            >
              <span style={{ fontSize: 13, fontWeight: 700 }}>
                Guest Signature (Apartment Entry Confirmation)
              </span>
              {booking.regSignedAt && (
                <span style={{ fontSize: 11.5, color: "#0b7a4b", fontWeight: 600 }}>
                  Signed on {new Date(booking.regSignedAt).toLocaleString()}
                </span>
              )}
            </div>

            {booking.regSignature && !hasStroke ? (
              <div
                style={{
                  border: "1px solid #d4d4d8",
                  borderRadius: 10,
                  padding: 12,
                  background: "#ffffff",
                  textAlign: "center",
                }}
              >
                <img
                  src={booking.regSignature}
                  alt="Guest signature"
                  style={{ maxHeight: 130, maxWidth: "100%", objectFit: "contain" }}
                />
              </div>
            ) : null}

            <div className="no-print" style={{ marginTop: 10 }}>
              <div style={{ fontSize: 12, color: "#64646d", marginBottom: 6 }}>
                {booking.regSignature
                  ? "Draw below only if you want to update the signature:"
                  : "Sign inside the box below using mouse or finger:"}
              </div>
              <canvas
                ref={canvasRef}
                width={640}
                height={180}
                onPointerDown={onPointerDown}
                onPointerMove={onPointerMove}
                onPointerUp={onPointerUp}
                onPointerCancel={onPointerUp}
                style={{
                  width: "100%",
                  height: 160,
                  border: "1.5px dashed #9ca3af",
                  borderRadius: 10,
                  background: "#fcfcfa",
                  touchAction: "none",
                  cursor: "crosshair",
                }}
              />
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  marginTop: 10,
                  flexWrap: "wrap",
                  gap: 10,
                }}
              >
                <label
                  style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 8,
                    fontSize: 12.5,
                    cursor: "pointer",
                  }}
                >
                  <input
                    type="checkbox"
                    checked={agreed}
                    onChange={(e) => setAgreed(e.target.checked)}
                  />
                  I confirm all apartment details and house rules above.
                </label>
                <div style={{ display: "flex", gap: 8 }}>
                  <button
                    type="button"
                    onClick={clearCanvas}
                    style={secondaryBtn}
                  >
                    Clear Signature
                  </button>
                  <button type="submit" disabled={saving} style={primaryBtn}>
                    {saving ? "Saving…" : "Confirm & Save Signature"}
                  </button>
                </div>
              </div>
            </div>
          </div>

          {savedMsg && (
            <div
              className="no-print"
              style={{
                marginTop: 10,
                padding: "10px 12px",
                borderRadius: 8,
                fontSize: 13,
                fontWeight: 600,
                background: savedMsg.includes("successfully")
                  ? "#e8f8f0"
                  : "#fdecec",
                color: savedMsg.includes("successfully")
                  ? "#0b7a4b"
                  : "#b42318",
              }}
            >
              {savedMsg}
            </div>
          )}
        </form>

        {/* Print Footer */}
        <div
          style={{
            marginTop: 22,
            paddingTop: 12,
            borderTop: "1px solid #e5e5df",
            display: "flex",
            justifyContent: "space-between",
            fontSize: 11,
            color: "#64646d",
          }}
        >
          <span>DIVIQ Hospitality · Guest Registration Card</span>
          <span>Reservation ID: {booking.id}</span>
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

const labelCap: React.CSSProperties = {
  fontSize: 11,
  textTransform: "uppercase",
  letterSpacing: "0.05em",
  color: "#64646d",
  fontWeight: 700,
  marginBottom: 4,
};

const valStrong: React.CSSProperties = {
  fontSize: 15,
  fontWeight: 700,
  color: "#111113",
};

const fieldLabel: React.CSSProperties = {
  display: "flex",
  flexDirection: "column",
  gap: 5,
  fontSize: 12.5,
  fontWeight: 600,
};

const inputStyle: React.CSSProperties = {
  padding: "9px 11px",
  borderRadius: 8,
  border: "1px solid #d4d4d8",
  fontSize: 13.5,
  outline: "none",
};

const primaryBtn: React.CSSProperties = {
  background: "#111113",
  color: "#ffffff",
  border: "none",
  borderRadius: 8,
  padding: "9px 16px",
  fontSize: 13,
  fontWeight: 600,
  cursor: "pointer",
};

const secondaryBtn: React.CSSProperties = {
  background: "#f4f4f1",
  color: "#111113",
  border: "1px solid #d4d4d8",
  borderRadius: 8,
  padding: "9px 14px",
  fontSize: 13,
  fontWeight: 600,
  cursor: "pointer",
};
