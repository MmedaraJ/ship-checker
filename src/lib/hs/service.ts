import type { Prisma } from "@/generated/prisma/client";
import { db } from "../db";
import type { InvoiceData } from "../schemas";
import { costUsd } from "../evals/pricing";
import { assertBudget, ESTIMATE_USD } from "../guardrails/budget";
import { GuardrailError, NotFoundError } from "../guardrails/errors";
import { validateShipment } from "../validation/service";
import { classifyLine, HS_MODEL, HS_PROMPT_VERSION } from "./classify";
import { findSubheading } from "./retrieve";
export { currentHsSuggestions } from "./current";

const CONCURRENCY = 3;

async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T, i: number) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.min(limit, items.length) }, async () => {
      while (next < items.length) {
        const i = next++;
        out[i] = await fn(items[i], i);
      }
    }),
  );
  return out;
}

/**
 * Suggests HS codes for every line of an invoice's latest successful extraction.
 * The caller re-runs the checks afterwards (inline route or Temporal workflow).
 */
export async function classifyInvoice(documentId: string) {
  const doc = await db.document.findUnique({
    where: { id: documentId },
    include: { extractions: { where: { status: "SUCCEEDED" }, orderBy: { createdAt: "desc" }, take: 1 } },
  });
  if (!doc) throw new NotFoundError("Document not found");
  if (doc.type !== "COMMERCIAL_INVOICE") throw new GuardrailError("HS codes are suggested for commercial invoices only.", "NOT_AN_INVOICE");
  const run = doc.extractions[0];
  if (!run) throw new GuardrailError("Extract the invoice first.", "NOT_EXTRACTED");

  const tariffCount = await db.tariffLine.count({ where: { level: 6 } });
  if (!tariffCount) throw new GuardrailError("The tariff table is empty. Run `npm run tariff:load` first.", "NO_TARIFF");

  const inv = run.output as unknown as InvoiceData;
  const lines = inv.lineItems ?? [];
  await assertBudget(doc.shipmentId, ESTIMATE_USD.hsLine * lines.length);

  const rows = await mapLimit(lines, CONCURRENCY, async (li, lineIndex) => {
    const context = [
      li.unit && `unit: ${li.unit}`,
      li.unitPrice != null && `unit price: ${li.unitPrice} ${inv.currency ?? ""}`.trim(),
      inv.countryOfOrigin && `country of origin: ${inv.countryOfOrigin}`,
    ]
      .filter(Boolean)
      .join("; ");
    const base = {
      documentId,
      lineIndex,
      lineDescription: li.description,
      printedCode: li.hsCode ? li.hsCode.replace(/\D/g, "") || null : null,
    };
    try {
      const r = await classifyLine({ description: li.description, context });
      return {
        ...base,
        status: r.status,
        queries: { queries: r.queries, likelyChapters: r.likelyChapters, guardrailNotes: r.guardrailNotes } as Prisma.InputJsonValue,
        candidates: r.candidates.map((c) => ({ code: c.code, score: c.score })) as Prisma.InputJsonValue,
        suggestions: r.suggestions as unknown as Prisma.InputJsonValue,
        missingInfo: r.missingInfo,
        model: r.model,
        promptVersion: r.promptVersion,
        inputTokens: r.inputTokens,
        outputTokens: r.outputTokens,
        latencyMs: r.latencyMs,
        costUsd: costUsd(r.model, r.inputTokens, r.outputTokens),
      };
    } catch (err) {
      return {
        ...base,
        status: "FAILED" as const,
        queries: {} as Prisma.InputJsonValue,
        candidates: [] as Prisma.InputJsonValue,
        suggestions: [] as Prisma.InputJsonValue,
        error: err instanceof Error ? err.message : String(err),
        model: HS_MODEL,
        promptVersion: HS_PROMPT_VERSION,
        latencyMs: 0,
      };
    }
  });

  await db.hsSuggestion.createMany({ data: rows });
  return { shipmentId: doc.shipmentId, rows };
}

/**
 * Operator decision on a line: accept a suggested code, or override with any valid subheading.
 * Overrides are the labeled examples that show where the classifier is wrong.
 */
export async function decideHs(id: string, input: { code: string; note?: string }) {
  const s = await db.hsSuggestion.findUnique({ where: { id }, include: { document: true } });
  if (!s) throw new HttpError(404, "Suggestion not found");
  const line = await findSubheading(input.code);
  if (!line) throw new HttpError(400, `${input.code} is not a 6-digit HS 2022 subheading.`);

  const top = (s.suggestions as unknown as { code: string }[])[0]?.code;
  const updated = await db.hsSuggestion.update({
    where: { id },
    data: {
      chosenCode: line.code,
      status: line.code === top ? "ACCEPTED" : "OVERRIDDEN",
      decisionNote: input.note || null,
      decidedAt: new Date(),
    },
  });
  await validateShipment(s.document.shipmentId);
  return updated;
}

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
