import nodemailer from "nodemailer";

export const dynamic = "force-dynamic";

type EmailKind = "booking_confirmation" | "payment_confirmed";

interface SendEmailPayload {
  kind: EmailKind;
  bookingId: string;
  to: string;
  guestName: string;
  propertyName: string;
  start: string;
  end: string;
  amount?: string;
  currency?: string;
  paymentRef?: string;
  invoiceNumber?: string;
  baseUrl?: string;
}

function escapeHtml(val: string): string {
  return val
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim());
}

function resolveBaseUrl(req: Request, provided?: string): string {
  const fromEnv = process.env.NEXT_PUBLIC_APP_URL?.trim();
  const origin = req.headers.get("origin")?.trim();
  const raw = provided?.trim() || origin || fromEnv || "https://diviq.vercel.app";
  return raw.replace(/\/+$/, "");
}

function buildBookingConfirmationHtml(
  payload: SendEmailPayload,
  baseUrl: string
): { subject: string; html: string } {
  const guest = escapeHtml(payload.guestName || "Guest");
  const prop = escapeHtml(payload.propertyName || "DIVIQ Residence");
  const start = escapeHtml(payload.start || "");
  const end = escapeHtml(payload.end || "");
  const amount = escapeHtml(payload.amount || "—");
  const currency = escapeHtml(payload.currency || "EGP");
  const id = encodeURIComponent(payload.bookingId);

  const regUrl = `${baseUrl}/reg/${id}`;
  const payUrl = `${baseUrl}/pay/${id}`;
  const invoiceUrl = `${baseUrl}/invoice/${id}`;

  const subject = `Booking Confirmed: ${payload.propertyName || "DIVIQ Residence"} (${payload.start} → ${payload.end})`;

  const html = `<!DOCTYPE html>
<html>
  <body style="margin:0;padding:24px;background:#f7f5f2;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#111115;">
    <div style="max-width:580px;margin:0 auto;background:#ffffff;border:1px solid #e5e5df;border-radius:14px;overflow:hidden;">
      <div style="background:#111115;padding:22px 26px;color:#ffffff;">
        <div style="font-size:11px;letter-spacing:0.14em;text-transform:uppercase;color:#d6b8bc;font-weight:700;">DIVIQ Hospitality</div>
        <h1 style="margin:6px 0 0;font-size:22px;font-weight:700;">Reservation Confirmed</h1>
      </div>
      <div style="padding:26px;">
        <p style="margin:0 0 14px;font-size:15px;line-height:1.5;">Dear <strong>${guest}</strong>,</p>
        <p style="margin:0 0 18px;font-size:14px;line-height:1.6;color:#4a4a52;">
          Thank you for booking with DIVIQ. Your reservation at <strong>${prop}</strong> is confirmed. Please use the links below to complete your pre-check-in registration, submit payment, and access your invoice.
        </p>

        <div style="background:#faf9f7;border:1px solid #e5e5df;border-radius:10px;padding:16px;margin-bottom:22px;font-size:13px;">
          <div style="margin-bottom:6px;"><strong>Property:</strong> ${prop}</div>
          <div style="margin-bottom:6px;"><strong>Check-in:</strong> ${start}</div>
          <div style="margin-bottom:6px;"><strong>Check-out:</strong> ${end}</div>
          <div><strong>Total Amount:</strong> ${amount} ${currency}</div>
        </div>

        <div style="display:block;margin-bottom:10px;">
          <a href="${regUrl}" style="display:block;text-align:center;background:#721c24;color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;padding:12px 18px;border-radius:8px;margin-bottom:10px;">
            1. Complete Pre-Check-In &amp; Registration →
          </a>
          <a href="${payUrl}" style="display:block;text-align:center;background:#111115;color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;padding:12px 18px;border-radius:8px;margin-bottom:10px;">
            2. Pay Online / Upload Transfer Receipt →
          </a>
          <a href="${invoiceUrl}" style="display:block;text-align:center;background:#ffffff;color:#111115;border:1px solid #d4d4d8;text-decoration:none;font-weight:700;font-size:14px;padding:11px 18px;border-radius:8px;">
            3. View &amp; Print Invoice →
          </a>
        </div>

        <p style="margin:20px 0 0;font-size:12px;color:#71717a;line-height:1.5;">
          If you have any questions before arrival, simply reply to this email.
        </p>
      </div>
    </div>
  </body>
</html>`;

  return { subject, html };
}

function buildPaymentConfirmedHtml(
  payload: SendEmailPayload,
  baseUrl: string
): { subject: string; html: string } {
  const guest = escapeHtml(payload.guestName || "Guest");
  const prop = escapeHtml(payload.propertyName || "DIVIQ Residence");
  const start = escapeHtml(payload.start || "");
  const end = escapeHtml(payload.end || "");
  const amount = escapeHtml(payload.amount || "—");
  const currency = escapeHtml(payload.currency || "EGP");
  const ref = payload.paymentRef ? escapeHtml(payload.paymentRef) : "Verified";
  const invNo = payload.invoiceNumber ? escapeHtml(payload.invoiceNumber) : escapeHtml(payload.bookingId.slice(0, 8).toUpperCase());
  const id = encodeURIComponent(payload.bookingId);

  const invoiceUrl = `${baseUrl}/invoice/${id}`;
  const regUrl = `${baseUrl}/reg/${id}`;

  const subject = `Payment Confirmed & Receipt: ${payload.propertyName || "DIVIQ Residence"} (Inv #${payload.invoiceNumber || payload.bookingId.slice(0, 8).toUpperCase()})`;

  const html = `<!DOCTYPE html>
<html>
  <body style="margin:0;padding:24px;background:#f7f5f2;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#111115;">
    <div style="max-width:580px;margin:0 auto;background:#ffffff;border:1px solid #e5e5df;border-radius:14px;overflow:hidden;">
      <div style="background:#0b7a4b;padding:22px 26px;color:#ffffff;">
        <div style="font-size:11px;letter-spacing:0.14em;text-transform:uppercase;color:#d1fae5;font-weight:700;">DIVIQ Hospitality</div>
        <h1 style="margin:6px 0 0;font-size:22px;font-weight:700;">Payment Confirmed ✓</h1>
      </div>
      <div style="padding:26px;">
        <p style="margin:0 0 14px;font-size:15px;line-height:1.5;">Dear <strong>${guest}</strong>,</p>
        <p style="margin:0 0 18px;font-size:14px;line-height:1.6;color:#4a4a52;">
          We have verified and confirmed your payment for your upcoming stay at <strong>${prop}</strong>. Your official paid invoice is ready below.
        </p>

        <div style="background:#faf9f7;border:1px solid #e5e5df;border-radius:10px;padding:16px;margin-bottom:22px;font-size:13px;">
          <div style="margin-bottom:6px;"><strong>Invoice #:</strong> ${invNo}</div>
          <div style="margin-bottom:6px;"><strong>Property:</strong> ${prop}</div>
          <div style="margin-bottom:6px;"><strong>Stay Dates:</strong> ${start} → ${end}</div>
          <div style="margin-bottom:6px;"><strong>Amount Paid:</strong> ${amount} ${currency}</div>
          <div><strong>Payment Reference:</strong> ${ref}</div>
        </div>

        <a href="${invoiceUrl}" style="display:block;text-align:center;background:#111115;color:#ffffff;text-decoration:none;font-weight:700;font-size:14px;padding:12px 18px;border-radius:8px;margin-bottom:10px;">
          View Paid Invoice &amp; Receipt →
        </a>
        <a href="${regUrl}" style="display:block;text-align:center;background:#ffffff;color:#111115;border:1px solid #d4d4d8;text-decoration:none;font-weight:700;font-size:14px;padding:11px 18px;border-radius:8px;">
          Check-In Instructions &amp; House Rules →
        </a>
      </div>
    </div>
  </body>
</html>`;

  return { subject, html };
}

export async function POST(req: Request) {
  const gmailUser =
    process.env.GMAIL_USER?.trim() || "diviqhospitality@gmail.com";
  const gmailPass = process.env.GMAIL_APP_PASSWORD?.trim();
  const resendKey = process.env.RESEND_API_KEY?.trim();
  const fromEmail =
    process.env.RESEND_FROM_EMAIL?.trim() || `DIVIQ Hospitality <${gmailUser}>`;

  if (!gmailPass && !resendKey) {
    return Response.json(
      {
        ok: false,
        error:
          "Email not configured: set GMAIL_APP_PASSWORD (for diviqhospitality@gmail.com) or RESEND_API_KEY on the server.",
      },
      { status: 503 }
    );
  }

  try {
    const payload = (await req.json()) as SendEmailPayload;
    if (!payload || !payload.bookingId || !payload.to || !isValidEmail(payload.to)) {
      return Response.json(
        { ok: false, error: "Valid recipient email and bookingId are required." },
        { status: 400 }
      );
    }

    const baseUrl = resolveBaseUrl(req, payload.baseUrl);
    const { subject, html } =
      payload.kind === "payment_confirmed"
        ? buildPaymentConfirmedHtml(payload, baseUrl)
        : buildBookingConfirmationHtml(payload, baseUrl);

    if (gmailPass) {
      const transporter = nodemailer.createTransport({
        service: "gmail",
        auth: {
          user: gmailUser,
          pass: gmailPass.replace(/\s+/g, ""),
        },
      });
      const info = await transporter.sendMail({
        from: `DIVIQ Hospitality <${gmailUser}>`,
        to: payload.to.trim(),
        replyTo: gmailUser,
        subject,
        html,
      });
      return Response.json({ ok: true, id: info.messageId || null, provider: "gmail" });
    }

    const resp = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${resendKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from: fromEmail,
        to: [payload.to.trim()],
        subject,
        html,
      }),
    });

    const json = (await resp.json().catch(() => ({}))) as {
      id?: string;
      message?: string;
      error?: string;
    };

    if (!resp.ok) {
      return Response.json(
        {
          ok: false,
          error: json.message || json.error || `Resend failed (HTTP ${resp.status})`,
        },
        { status: resp.status }
      );
    }

    return Response.json({ ok: true, id: json.id || null, provider: "resend" });
  } catch (err) {
    return Response.json(
      { ok: false, error: err instanceof Error ? err.message : "Failed to send email" },
      { status: 500 }
    );
  }
}
