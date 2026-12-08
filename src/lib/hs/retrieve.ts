import { db } from "../db";
import { toTsQuery } from "./text";
export { formatHs } from "./text";

/**
 * Retrieval half of the HS classifier ("R" in RAG).
 *
 * Postgres full-text search over each subheading's full path
 * ("Section > Chapter > Heading > Subheading"), so a subheading that just says "Other"
 * still matches on its parents' words. Several queries are run (the model writes them in
 * tariff language) and merged with reciprocal rank fusion. No embeddings or extra
 * services needed; swapping in pgvector later only changes this file.
 */

export type Candidate = {
  code: string;
  description: string;
  path: string;
  score: number;
  dutyRateMin: number | null;
  dutyRateMax: number | null;
};

type Row = {
  code: string;
  description: string;
  searchText: string;
  dutyRateMin: number | null;
  dutyRateMax: number | null;
  rank: number;
};

async function search(tsquery: string, chapters: string[] | null, limit: number): Promise<Row[]> {
  // to_tsquery drops English stop words and stems the rest ("accumulators" → "accumul").
  // ts_rank_cd rewards lines that cover more of the query terms close together;
  // normalisation 1 divides by log(document length) so long section names don't dominate.
  return db.$queryRaw<Row[]>`
    SELECT code, description, "searchText", "dutyRateMin", "dutyRateMax",
           ts_rank_cd(to_tsvector('english', "searchText"), q, 1) AS rank
    FROM "TariffLine", to_tsquery('english', ${tsquery}) q
    WHERE level = 6
      AND to_tsvector('english', "searchText") @@ q
      AND (${chapters}::text[] IS NULL OR left(code, 2) = ANY(${chapters}::text[]))
    ORDER BY rank DESC, code
    LIMIT ${limit}`;
}

const RRF_K = 60;

/**
 * Runs every query against the whole tariff, and again inside the model's likely chapters,
 * then fuses the ranked lists. Searching inside the hinted chapters protects recall when the
 * product's everyday words don't appear in the right chapter's legal text.
 */
export async function retrieveCandidates(
  queries: string[],
  opts: { chapters?: string[]; limit?: number } = {},
): Promise<Candidate[]> {
  const limit = opts.limit ?? 25;
  const chapters = (opts.chapters ?? []).map((c) => c.replace(/\D/g, "").padStart(2, "0").slice(0, 2)).filter(Boolean);

  const lists: Row[][] = [];
  for (const q of queries) {
    const tsq = toTsQuery(q);
    if (!tsq) continue;
    lists.push(await search(tsq, null, 30));
    if (chapters.length) lists.push(await search(tsq, chapters, 15));
  }

  const fused = new Map<string, { row: Row; score: number }>();
  for (const list of lists) {
    list.forEach((row, i) => {
      const e = fused.get(row.code) ?? { row, score: 0 };
      e.score += 1 / (RRF_K + i + 1);
      fused.set(row.code, e);
    });
  }

  return [...fused.values()]
    .sort((a, b) => b.score - a.score || a.row.code.localeCompare(b.row.code))
    .slice(0, limit)
    .map(({ row, score }) => ({
      code: row.code,
      description: row.description,
      path: row.searchText,
      score: Math.round(score * 10000) / 10000,
      dutyRateMin: row.dutyRateMin,
      dutyRateMax: row.dutyRateMax,
    }));
}

/** Looks up a 6-digit subheading; used to validate operator overrides. */
export async function findSubheading(code: string) {
  const digits = code.replace(/\D/g, "");
  if (digits.length < 6) return null;
  return db.tariffLine.findFirst({ where: { code: digits.slice(0, 6), level: 6 } });
}
