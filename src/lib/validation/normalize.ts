import type { PartyData, WeightData } from "../schemas";

/**
 * Normalisation turns "what the document printed" into values code can compare.
 * The LLM copies values as printed; everything in this file is deterministic code.
 */

const KG_PER: Record<"KG" | "LB" | "MT", number> = {
  KG: 1,
  LB: 0.45359237,
  MT: 1000,
};

/** Converts a printed weight to kilograms. Null stays null. */
export function toKg(w: WeightData | undefined): number | null {
  if (!w) return null;
  return round(w.value * KG_PER[w.unit], 3);
}

export function round(n: number, dp = 2): number {
  const f = 10 ** dp;
  return Math.round(n * f) / f;
}

/**
 * True when two numbers agree within an absolute OR relative tolerance.
 * Money: abs 0.01 catches rounding on unit prices; weights: use a relative tolerance,
 * because scales and rounding differ between documents.
 */
export function approxEqual(a: number, b: number, opts: { abs?: number; rel?: number } = {}): boolean {
  const abs = opts.abs ?? 0.01;
  const rel = opts.rel ?? 0;
  const diff = Math.abs(a - b);
  return diff <= abs || diff <= rel * Math.max(Math.abs(a), Math.abs(b));
}

// Legal-form suffixes that vary between documents for the same company.
const COMPANY_SUFFIXES = [
  "co", "company", "corp", "corporation", "inc", "incorporated", "ltd", "limited", "llc", "plc",
  "pvt", "private", "pte", "gmbh", "bv", "sa", "srl", "jsc", "group", "trading",
  "nig", "nigeria", "vietnam", "vn", "china", "international", "intl",
];

/** "SHENZHEN BRIGHTVOLT ELECTRONICS CO., LTD." → "shenzhen brightvolt electronics" */
export function normalizeCompanyName(name: string | null | undefined): string {
  if (!name) return "";
  const tokens = name
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "") // strip accents (Vietnamese names)
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9 ]+/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  // Drop suffixes only from the end, so "Trading" in the middle of a name survives.
  while (tokens.length > 1 && COMPANY_SUFFIXES.includes(tokens[tokens.length - 1])) tokens.pop();
  return tokens.join(" ");
}

export function tokens(s: string): Set<string> {
  return new Set(
    s
      .toLowerCase()
      // "10000mAh" and "10000 mAh" should match: split numbers from units.
      .replace(/(\d)([a-z])/g, "$1 $2")
      .replace(/([a-z])(\d)/g, "$1 $2")
      .replace(/[^a-z0-9 ]+/g, " ")
      .split(/\s+/)
      .filter((t) => t.length > 1),
  );
}

/** Jaccard overlap of word sets, 0..1. */
export function tokenSimilarity(a: string, b: string): number {
  const ta = tokens(a);
  const tb = tokens(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let inter = 0;
  for (const t of ta) if (tb.has(t)) inter++;
  return inter / (ta.size + tb.size - inter);
}

export type NameMatch = "same" | "similar" | "different" | "unknown";

/** Compares two party names after normalisation. "unknown" when either side is missing. */
export function compareParties(a: PartyData | null | undefined, b: PartyData | null | undefined): NameMatch {
  const na = normalizeCompanyName(a?.name);
  const nb = normalizeCompanyName(b?.name);
  if (!na || !nb) return "unknown";
  if (na === nb) return "same";
  if (na.includes(nb) || nb.includes(na) || tokenSimilarity(na, nb) >= 0.6) return "similar";
  return "different";
}

/** "INV-2026/0417 " → "INV20260417": document numbers differ only in punctuation surprisingly often. */
export function normalizeRef(ref: string | null | undefined): string {
  return (ref ?? "").toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/**
 * Pairs line items across two documents by description similarity (greedy, best match first).
 * Returns index pairs plus the unmatched indexes on each side.
 */
export function matchLines<A extends { description: string }, B extends { description: string }>(
  left: A[],
  right: B[],
  minScore = 0.34,
): { pairs: { l: number; r: number; score: number }[]; unmatchedLeft: number[]; unmatchedRight: number[] } {
  const candidates: { l: number; r: number; score: number }[] = [];
  left.forEach((a, l) =>
    right.forEach((b, r) => {
      const score = tokenSimilarity(a.description, b.description);
      if (score >= minScore) candidates.push({ l, r, score });
    }),
  );
  candidates.sort((x, y) => y.score - x.score);
  const usedL = new Set<number>();
  const usedR = new Set<number>();
  const pairs: { l: number; r: number; score: number }[] = [];
  for (const c of candidates) {
    if (usedL.has(c.l) || usedR.has(c.r)) continue;
    usedL.add(c.l);
    usedR.add(c.r);
    pairs.push(c);
  }
  return {
    pairs: pairs.sort((x, y) => x.l - y.l),
    unmatchedLeft: left.map((_, i) => i).filter((i) => !usedL.has(i)),
    unmatchedRight: right.map((_, i) => i).filter((i) => !usedR.has(i)),
  };
}
