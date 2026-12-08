import type { DocTypeKey } from "../schemas";

/**
 * Output guardrails: deterministic checks on what the model extracted, after zod has confirmed
 * the shape. Zod says "this is a number"; these say "this number is plausible".
 * Flags are stored on the ExtractionRun and surface as findings for the operator.
 */

export type GuardrailFlag = {
  code: string;
  severity: "ERROR" | "WARNING";
  path: string;
  message: string;
};

// ── ISO 6346 container numbers ──────────────────────────────────────────────
// 4 letters (owner + category) + 6-digit serial + 1 check digit, e.g. MSCU1234565.
// The check digit catches most single-character misreads, e.g. from a faxed B/L.

const LETTER_VALUES: Record<string, number> = (() => {
  const values: Record<string, number> = {};
  let v = 10;
  for (const ch of "ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
    if (v % 11 === 0) v++; // 11, 22 and 33 are skipped by the standard
    values[ch] = v++;
  }
  return values;
})();

export function containerCheckDigit(first10: string): number {
  let sum = 0;
  for (let i = 0; i < 10; i++) {
    const ch = first10[i];
    const value = /\d/.test(ch) ? Number(ch) : LETTER_VALUES[ch];
    sum += value * 2 ** i;
  }
  return (sum % 11) % 10;
}

export type ContainerCheck = "valid" | "bad_format" | "bad_check_digit";

export function checkContainerNumber(raw: string): ContainerCheck {
  const c = raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!/^[A-Z]{3}[UJZR]\d{7}$/.test(c)) return "bad_format";
  return containerCheckDigit(c.slice(0, 10)) === Number(c[10]) ? "valid" : "bad_check_digit";
}

// ── other plausibility checks ───────────────────────────────────────────────

const INJECTION = [
  /ignore (all |any |the )?(previous|prior|above) (instructions|prompts?)/i,
  /disregard (all |any |the )?(previous|prior|above)/i,
  /\byou are (now )?(an? )?(ai|assistant|language model)\b/i,
  /\bsystem prompt\b/i,
  /\brecord_extraction\b/i,
  /<\/?(system|instructions?)>/i,
];

const COMMON_CURRENCIES = new Set([
  "USD", "EUR", "GBP", "CNY", "JPY", "VND", "NGN", "XOF", "GHS", "KRW", "INR", "AED", "SGD", "HKD", "THB", "MYR", "IDR", "CAD", "AUD", "CHF",
]);

const NON_NEGATIVE_KEYS = /^(quantity|unitPrice|amount|subtotal|freight|insurance|total|packages|totalPackages|value|volumeCbm|totalVolumeCbm)$/;

function walk(v: unknown, path: string, visit: (key: string, value: unknown, path: string) => void) {
  if (Array.isArray(v)) v.forEach((x, i) => walk(x, `${path}[${i}]`, visit));
  else if (v && typeof v === "object") {
    for (const [k, x] of Object.entries(v)) {
      const p = path ? `${path}.${k}` : k;
      visit(k, x, p);
      walk(x, p, visit);
    }
  }
}

export function checkExtraction(
  type: DocTypeKey,
  output: Record<string, unknown>,
  now: Date = new Date(),
): GuardrailFlag[] {
  const flags: GuardrailFlag[] = [];
  const earliest = new Date("2000-01-01");
  const latest = new Date(now.getTime() + 366 * 24 * 3600 * 1000);

  walk(output, "", (key, value, path) => {
    if (typeof value === "string") {
      if (INJECTION.some((re) => re.test(value))) {
        flags.push({
          code: "PROMPT_INJECTION",
          severity: "ERROR",
          path,
          message: "The document contains text that looks like instructions to an AI. Check the original before trusting any field.",
        });
      }
      if (/Date$/i.test(key) || key === "date") {
        const d = new Date(value);
        if (!/^\d{4}-\d{2}-\d{2}/.test(value) || Number.isNaN(+d)) {
          flags.push({ code: "DATE_FORMAT", severity: "WARNING", path, message: `"${value}" isn't an ISO date (YYYY-MM-DD).` });
        } else if (d < earliest || d > latest) {
          flags.push({ code: "DATE_IMPLAUSIBLE", severity: "WARNING", path, message: `${value} is outside the plausible range for a shipping document.` });
        }
      }
      if (key === "currency" && !COMMON_CURRENCIES.has(value.toUpperCase())) {
        flags.push({
          code: "CURRENCY_UNUSUAL",
          severity: "WARNING",
          path,
          message: /^[A-Z]{3}$/i.test(value) ? `${value} is an unusual currency for this trade lane.` : `"${value}" isn't an ISO currency code.`,
        });
      }
      if (key === "hsCode") {
        const digits = value.replace(/\D/g, "");
        if (digits.length < 6 || digits.length > 10) {
          flags.push({ code: "HS_FORMAT", severity: "WARNING", path, message: `"${value}" isn't a 6–10 digit HS code.` });
        }
      }
    }
    if (typeof value === "number" && NON_NEGATIVE_KEYS.test(key) && value < 0) {
      flags.push({ code: "NEGATIVE_VALUE", severity: "ERROR", path, message: `${key} is negative (${value}).` });
    }
  });

  if (type === "BILL_OF_LADING" && Array.isArray(output.containerNumbers)) {
    (output.containerNumbers as string[]).forEach((c, i) => {
      const r = checkContainerNumber(c);
      if (r !== "valid") {
        flags.push({
          code: r === "bad_format" ? "CONTAINER_FORMAT" : "CONTAINER_CHECK_DIGIT",
          severity: "WARNING",
          path: `containerNumbers[${i}]`,
          message:
            r === "bad_format"
              ? `"${c}" isn't in ISO 6346 format (4 letters + 7 digits).`
              : `"${c}" fails the ISO 6346 check digit: probably misread. Compare with the document.`,
        });
      }
    });
  }

  // Mostly-empty output usually means the wrong document type or an unreadable scan.
  const top = Object.entries(output).filter(([k]) => k !== "warnings");
  const filled = top.filter(([, v]) => v != null && v !== "" && !(Array.isArray(v) && !v.length)).length;
  if (top.length >= 6 && filled / top.length < 0.25) {
    flags.push({
      code: "MOSTLY_EMPTY",
      severity: "WARNING",
      path: "",
      message: `Only ${filled} of ${top.length} fields were found. Is this the right document type, and is the scan readable?`,
    });
  }

  return flags;
}
