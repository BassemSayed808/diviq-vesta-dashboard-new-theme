/**
 * Browser-side OCR reference number extractor for Egyptian & international
 * payment screenshots (InstaPay, CIB/NBE/QNB bank transfers, Vodafone Cash, etc.).
 * Uses Tesseract.js on-demand in the browser with zero external API keys.
 */

const ARABIC_DIGITS: Record<string, string> = {
  "٠": "0",
  "١": "1",
  "٢": "2",
  "٣": "3",
  "٤": "4",
  "٥": "5",
  "٦": "6",
  "٧": "7",
  "٨": "8",
  "٩": "9",
  "۰": "0",
  "۱": "1",
  "۲": "2",
  "۳": "3",
  "۴": "4",
  "۵": "5",
  "۶": "6",
  "۷": "7",
  "۸": "8",
  "۹": "9",
};

export function normalizeReceiptOcrText(raw: string): string {
  return raw
    .replace(/[٠-٩۰-۹]/g, (ch) => ARABIC_DIGITS[ch] ?? ch)
    .replace(/[|]/g, "1")
    .replace(/\r\n/g, "\n");
}

function isLikelyFalsePositive(token: string): boolean {
  const clean = token.trim();
  if (!clean || clean.length < 6) return true;
  // Egyptian mobile numbers: 010/011/012/015 + 8 digits (11 digits total) or +201...
  if (/^(?:\+?20)?0?1[0125]\d{8}$/.test(clean)) return true;
  // Pure date-like numbers (YYYYMMDD or DDMMYYYY)
  if (/^(?:19|20)\d{6}$/.test(clean)) return true;
  if (/^\d{2}(?:0[1-9]|1[0-2])(?:19|20)\d{2}$/.test(clean)) return true;
  // All identical digits (e.g. 00000000)
  if (/^(.)\1+$/.test(clean)) return true;
  return false;
}

/**
 * Pure text parser (exported for unit testing) that extracts the most likely
 * transaction reference number from normalized OCR text.
 */
export function parsePaymentRefFromText(rawText: string): string {
  if (!rawText) return "";
  const text = normalizeReceiptOcrText(rawText);

  // 1. High-confidence labeled patterns (InstaPay, Bank transfers, Wallets)
  const labeledPatterns: RegExp[] = [
    /(?:reference\s*(?:number|no\.?|#)|ref(?:erence)?\s*(?:no\.?|id|#|:)|ipn\s*ref(?:erence)?|transaction\s*(?:id|no\.?|number|ref)|txn\s*(?:id|no\.?|ref)|operation\s*(?:id|no\.?|number)|confirmation\s*(?:no\.?|number|id)|auth(?:orization)?\s*(?:code|no\.?)|rrn|utr|رقم\s*المرجع|الرقم\s*المرجعي|رقم\s*العملية)\s*[:#\-–]?\s*([A-Z0-9][A-Z0-9\-]{5,25})/gi,
    /(?:reference|ref|txn|trx|operation)\s*\n+\s*([A-Z0-9][A-Z0-9\-]{5,25})/gi,
  ];

  for (const rx of labeledPatterns) {
    let m: RegExpExecArray | null;
    while ((m = rx.exec(text)) !== null) {
      const candidate = (m[1] || "").replace(/^-+|-+$/g, "");
      if (!isLikelyFalsePositive(candidate) && /\d{4,}/.test(candidate)) {
        return candidate;
      }
    }
  }

  // 2. Known structured bank/InstaPay prefixes (e.g. FT25..., IPN..., TXN...)
  const prefixedMatch = text.match(/\b(?:FT|IPN|TXN|REF|OP)\d[A-Z0-9]{5,20}\b/i);
  if (prefixedMatch && !isLikelyFalsePositive(prefixedMatch[0])) {
    return prefixedMatch[0].toUpperCase();
  }

  // 3. Fallback: longest standalone 8-18 digit number (excluding phone numbers, dates, IBANs)
  const stripped = text
    .replace(/\bEG\d{2}[A-Z0-9]{10,30}\b/gi, " ") // IBAN
    .replace(/\b\d{1,4}[\/\-]\d{1,2}[\/\-]\d{2,4}\b/g, " ") // Dates
    .replace(/\b\d{1,2}:\d{2}(?::\d{2})?\b/g, " "); // Times

  const numericMatches = stripped.match(/\b\d{8,18}\b/g) || [];
  const validNums = numericMatches
    .filter((n) => !isLikelyFalsePositive(n))
    .sort((a, b) => b.length - a.length);

  return validNums[0] || "";
}

export interface OcrScanResult {
  ref: string;
  confidence: number;
  rawText: string;
}

/**
 * Runs browser-side Tesseract OCR on an image (data URL, URL, File, or Blob)
 * and extracts the transaction reference number.
 */
export async function extractPaymentRefFromImage(
  imageSource: string | File | Blob
): Promise<OcrScanResult> {
  const Tesseract = await import("tesseract.js");
  const worker = await Tesseract.createWorker("eng");
  try {
    const result = await worker.recognize(imageSource);
    const rawText = result?.data?.text || "";
    const confidence = Number(result?.data?.confidence || 0);
    const ref = parsePaymentRefFromText(rawText);
    return { ref, confidence, rawText };
  } finally {
    await worker.terminate();
  }
}
