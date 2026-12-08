import { Prisma } from "@/generated/prisma/client";
import { db } from "../db";
import { costUsd } from "../evals/pricing";
import { extractDocument } from "../extract";
import { assertBudget, ESTIMATE_USD } from "../guardrails/budget";
import { ExtractionFailedError, GuardrailError, NotFoundError } from "../guardrails/errors";
import { checkInput } from "../guardrails/input";
import { checkExtraction } from "../guardrails/output";
import { classifyInvoice } from "../hs/service";
import { isAllowedMimeType, readUpload } from "../storage";
import { validateShipment } from "../validation/service";

/**
 * The pipeline's steps. The same functions run inline (from an API route) or as Temporal
 * activities, so both paths behave identically. Each step:
 *   - checks budget and input guardrails before spending money
 *   - records cost, tokens and guardrail flags
 *   - throws typed errors: GuardrailError / BudgetExceededError / NotFoundError are final,
 *     ExtractionFailedError is worth retrying
 */

export type StepName = "extract" | "classify" | "validate";

export async function extractStep(documentId: string, attempt = 1) {
  const doc = await db.document.findUnique({ where: { id: documentId } });
  if (!doc) throw new NotFoundError(`Document ${documentId} not found`);

  const fail = async (error: string, flags?: unknown) => {
    await db.extractionRun.create({
      data: {
        documentId,
        model: "-",
        promptVersion: "-",
        status: "FAILED",
        error,
        warnings: [],
        latencyMs: 0,
        guardrailFlags: flags ? (flags as Prisma.InputJsonValue) : Prisma.JsonNull,
      },
    });
    await db.document.update({ where: { id: documentId }, data: { status: "FAILED" } });
  };

  try {
    if (!isAllowedMimeType(doc.mimeType)) throw new GuardrailError("Unsupported file type.", "BAD_MIME");
    await assertBudget(doc.shipmentId, ESTIMATE_USD.extraction);
    const bytes = await readUpload(doc.filePath).catch(() => {
      throw new NotFoundError("The stored file could not be read.");
    });
    checkInput(bytes, doc.mimeType);

    await db.document.update({ where: { id: documentId }, data: { status: "EXTRACTING" } });
    const result = await extractDocument({ bytes, mimeType: doc.mimeType, type: doc.type });
    const flags = result.ok ? checkExtraction(doc.type, result.output) : [];

    await db.extractionRun.create({
      data: {
        documentId,
        model: result.model,
        promptVersion: result.promptVersion,
        status: result.ok ? "SUCCEEDED" : "FAILED",
        output: result.ok ? (result.output as Prisma.InputJsonValue) : result.raw !== undefined ? (result.raw as Prisma.InputJsonValue) : Prisma.JsonNull,
        warnings: result.ok ? result.warnings : [],
        error: result.ok ? null : attempt > 1 ? `Attempt ${attempt}: ${result.error}` : result.error,
        inputTokens: result.inputTokens ?? null,
        outputTokens: result.outputTokens ?? null,
        latencyMs: result.latencyMs,
        costUsd: costUsd(result.model, result.inputTokens ?? 0, result.outputTokens ?? 0),
        guardrailFlags: flags.length ? (flags as unknown as Prisma.InputJsonValue) : Prisma.JsonNull,
      },
    });

    if (!result.ok) {
      await db.document.update({ where: { id: documentId }, data: { status: "FAILED" } });
      throw new ExtractionFailedError(result.error);
    }
    await db.document.update({ where: { id: documentId }, data: { status: "EXTRACTED" } });
    return { shipmentId: doc.shipmentId, type: doc.type, guardrailFlags: flags.length };
  } catch (err) {
    // Guardrail, budget and missing-file errors are recorded once as a failed run, then re-thrown.
    if (err instanceof GuardrailError || err instanceof NotFoundError || (err as Error).name === "BudgetExceededError") {
      await fail((err as Error).message);
    }
    throw err;
  }
}

export async function classifyStep(documentId: string) {
  await db.document.update({ where: { id: documentId }, data: { status: "CLASSIFYING" } });
  try {
    const { shipmentId, rows } = await classifyInvoice(documentId);
    return { shipmentId, lines: rows.length, failed: rows.filter((r) => r.status === "FAILED").length };
  } finally {
    await db.document.update({ where: { id: documentId }, data: { status: "EXTRACTED" } }).catch(() => {});
  }
}

export async function validateStep(shipmentId: string) {
  const run = await validateShipment(shipmentId);
  const shipment = await db.shipment.findUniqueOrThrow({ where: { id: shipmentId }, select: { status: true } });
  return {
    status: shipment.status,
    errors: run.errorCount,
    warnings: run.warningCount,
    open: run.findings.filter((f) => f.status === "OPEN" && f.severity !== "INFO").length,
  };
}

/** Marks a document failed after the workflow gave up (retries exhausted). */
export async function markFailedStep(documentId: string, message: string) {
  const doc = await db.document.findUnique({ where: { id: documentId } });
  if (!doc) return;
  if (doc.status !== "FAILED") {
    await db.document.update({ where: { id: documentId }, data: { status: "FAILED" } });
  }
  await db.extractionRun.create({
    data: { documentId, model: "-", promptVersion: "-", status: "FAILED", error: `Gave up: ${message}`, warnings: [], latencyMs: 0 },
  });
}

export async function setReviewDueStep(shipmentId: string, dueAtIso: string) {
  await db.shipment.update({ where: { id: shipmentId }, data: { reviewDueAt: new Date(dueAtIso), escalatedAt: null } });
}

/** Called by the review-deadline workflow when nobody decided in time. */
export async function escalateStep(shipmentId: string) {
  const s = await db.shipment.findUnique({ where: { id: shipmentId } });
  if (!s || s.status === "CLEARED" || s.status === "REJECTED") return { escalated: false };
  await db.shipment.update({ where: { id: shipmentId }, data: { escalatedAt: new Date() } });
  // A real deployment would notify a supervisor here (email, Slack). Logged for now.
  console.log(`[escalation] Shipment ${s.reference} missed its review deadline.`);
  return { escalated: true };
}

export async function clearReviewDueStep(shipmentId: string) {
  await db.shipment.update({ where: { id: shipmentId }, data: { reviewDueAt: null } }).catch(() => {});
}
