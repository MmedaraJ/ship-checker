import { db } from "../db";

/** Latest suggestion per invoice line, made after the invoice's latest successful extraction. */
export async function currentHsSuggestions(documentId: string) {
  const run = await db.extractionRun.findFirst({
    where: { documentId, status: "SUCCEEDED" },
    orderBy: { createdAt: "desc" },
    select: { createdAt: true },
  });
  if (!run) return [];
  const rows = await db.hsSuggestion.findMany({
    where: { documentId, createdAt: { gte: run.createdAt } },
    orderBy: [{ lineIndex: "asc" }, { createdAt: "desc" }],
  });
  const latest = new Map<number, (typeof rows)[number]>();
  for (const r of rows) if (!latest.has(r.lineIndex)) latest.set(r.lineIndex, r);
  return [...latest.values()];
}
