import { matchLines } from "../validation/normalize";

/**
 * Field-level scoring of an extraction against ground truth.
 *
 * Only fields present in the ground truth are scored, so a ground-truth file can label as
 * few or as many fields as it likes. Each field gets one outcome:
 *
 *   correct       values match after normalisation (or both are null)
 *   wrong         both have a value, and they differ
 *   missed        ground truth has a value, extraction is null
 *   hallucinated  ground truth is null, extraction made a value up  ← worst for customs
 *
 * Line items are paired by description first, then scored field by field.
 */

export type Outcome = "correct" | "wrong" | "missed" | "hallucinated";

export type FieldScore = {
  /** Path with line indexes removed, so all line items aggregate: "lineItems[].quantity". */
  field: string;
  /** Exact path in this document: "lineItems[2].quantity". */
  path: string;
  outcome: Outcome;
  expected: unknown;
  got: unknown;
};

type Comparator = (expected: unknown, got: unknown) => boolean;

const isBlank = (v: unknown) => v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0);

/** Lowercase, strip accents and punctuation, collapse spaces. "MV  Pacific-Larkspur." → "mv pacific larkspur" */
export function normText(v: unknown): string {
  return String(v)
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

/** Reference numbers: punctuation and case don't matter. "BWCL-1508 3340" = "bwcl15083340" */
const normCode = (v: unknown) => String(v).toUpperCase().replace(/[^A-Z0-9]/g, "");
/** Enums: "Third Party" = "THIRD_PARTY" = "third-party" */
const normEnum = (v: unknown) => String(v).toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_|_$/g, "");

const KG: Record<string, number> = { KG: 1, KGS: 1, LB: 0.45359237, LBS: 0.45359237, MT: 1000 };

const comparators: Record<string, Comparator> = {
  text: (e, g) => normText(e) === normText(g),
  code: (e, g) => normCode(e) === normCode(g),
  enum: (e, g) => normEnum(e) === normEnum(g),
  date: (e, g) => String(e).slice(0, 10) === String(g).slice(0, 10),
  number: (e, g) => {
    const a = Number(e);
    const b = Number(g);
    return Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= Math.max(0.01, 0.0005 * Math.abs(a));
  },
  weight: (e, g) => {
    const we = e as { value: number; unit: string };
    const wg = g as { value: number; unit: string };
    const ke = we.value * (KG[normEnum(we.unit)] ?? NaN);
    const kg = wg?.value * (KG[normEnum(wg?.unit)] ?? NaN);
    return Number.isFinite(ke) && Number.isFinite(kg) && Math.abs(ke - kg) <= Math.max(0.05, 0.0005 * ke);
  },
  /** Unordered list of codes: container numbers, seal numbers. */
  set: (e, g) => {
    const a = new Set((e as unknown[]).map(normCode));
    const b = new Set(((g as unknown[]) ?? []).map(normCode));
    return a.size === b.size && [...a].every((x) => b.has(x));
  },
};

const ENUM_KEYS = new Set(["currency", "incoterm", "freightTerms", "unit", "packageType"]);
const CODE_KEYS = /(Number|No|Code|blNumber)$/;
const DATE_KEYS = /(Date|date)$/;

/** Picks how to compare a field from its name and the ground-truth value's shape. */
export function comparatorFor(key: string, expected: unknown): keyof typeof comparators {
  if (typeof expected === "number") return "number";
  if (expected && typeof expected === "object" && !Array.isArray(expected) && "value" in expected && "unit" in expected) return "weight";
  if (Array.isArray(expected)) return "set";
  if (ENUM_KEYS.has(key)) return "enum";
  if (DATE_KEYS.test(key)) return "date";
  if (CODE_KEYS.test(key) || key === "hsCode" || key === "voyageNumber") return "code";
  return "text";
}

function scoreLeaf(key: string, path: string, field: string, expected: unknown, got: unknown): FieldScore {
  const eBlank = isBlank(expected);
  const gBlank = isBlank(got);
  let outcome: Outcome;
  if (eBlank && gBlank) outcome = "correct";
  else if (eBlank) outcome = "hallucinated";
  else if (gBlank) outcome = "missed";
  else outcome = comparators[comparatorFor(key, expected)](expected, got) ? "correct" : "wrong";
  return { field, path, outcome, expected: expected ?? null, got: got ?? null };
}

const isPlainObject = (v: unknown): v is Record<string, unknown> =>
  !!v && typeof v === "object" && !Array.isArray(v) && !("value" in (v as object) && "unit" in (v as object));

/** Scores every ground-truth field of one document. */
export function scoreDocument(expected: Record<string, unknown>, got: Record<string, unknown> | null): FieldScore[] {
  const out: FieldScore[] = [];

  const walk = (e: Record<string, unknown>, g: Record<string, unknown> | null, path: string, field: string) => {
    for (const [key, ev] of Object.entries(e)) {
      const gv = g?.[key];
      const p = path ? `${path}.${key}` : key;
      const f = field ? `${field}.${key}` : key;

      // Arrays of objects (line items): pair by description, then score each pair.
      if (Array.isArray(ev) && ev.length && isPlainObject(ev[0])) {
        const eItems = ev as Record<string, unknown>[];
        const gItems = (Array.isArray(gv) ? gv : []) as Record<string, unknown>[];
        const withDesc = (xs: Record<string, unknown>[]) => xs.map((x) => ({ ...x, description: String(x.description ?? "") }));
        const { pairs, unmatchedLeft } = matchLines(withDesc(eItems), withDesc(gItems), 0.3);
        for (const { l, r } of pairs) walk(eItems[l], gItems[r], `${p}[${l}]`, `${f}[]`);
        for (const l of unmatchedLeft) walk(eItems[l], null, `${p}[${l}]`, `${f}[]`);
        continue;
      }
      if (isPlainObject(ev)) {
        walk(ev, isPlainObject(gv) ? gv : null, p, f);
        continue;
      }
      out.push(scoreLeaf(key, p, f, ev, gv));
    }
  };

  walk(expected, got, "", "");
  return out;
}

export type Tally = { total: number; correct: number; wrong: number; missed: number; hallucinated: number };

export function tally(scores: FieldScore[]): Tally {
  const t: Tally = { total: scores.length, correct: 0, wrong: 0, missed: 0, hallucinated: 0 };
  for (const s of scores) t[s.outcome]++;
  return t;
}

export const accuracy = (t: Tally) => (t.total ? t.correct / t.total : 0);

/** Per-field accuracy across many documents, worst first. */
export function byField(scores: FieldScore[]): (Tally & { field: string; accuracy: number })[] {
  const groups = new Map<string, FieldScore[]>();
  for (const s of scores) groups.set(s.field, [...(groups.get(s.field) ?? []), s]);
  return [...groups.entries()]
    .map(([field, ss]) => {
      const t = tally(ss);
      return { field, ...t, accuracy: accuracy(t) };
    })
    .sort((a, b) => a.accuracy - b.accuracy || b.total - a.total);
}

// ───────────────────────────── dataset adapters ─────────────────────────────

/** bol-bench (data.jsonl) row → ground truth shaped like our BillOfLading schema. */
export function bolBenchToGroundTruth(row: Record<string, unknown>): Record<string, unknown> {
  return {
    blNumber: row.bol_number ?? null,
    carrier: row.carrier_name ?? null,
    shipper: { name: row.shipper_name ?? null },
    consignee: { name: row.consignee_name ?? null },
    vesselName: row.vessel ?? null,
    voyageNumber: row.voyage ?? null,
    portOfLoading: row.port_of_loading ?? null,
    portOfDischarge: row.port_of_discharge ?? null,
    containerNumbers: row.container_numbers ?? [],
    sealNumbers: row.seal_numbers ?? [],
    freightTerms: row.freight_terms ?? null,
    dateOfIssue: row.date_of_issue ?? null,
    packages: row.total_packages ?? null,
    grossWeight:
      row.total_weight_value != null ? { value: row.total_weight_value, unit: row.total_weight_unit ?? "KG" } : null,
    // Not scored: scac, trailer/pro numbers and hazmat (not in our schema); origin/destination (different meaning).
  };
}
