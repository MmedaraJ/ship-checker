import { Context } from "@temporalio/activity";
import { db } from "@/lib/db";
import { NotFoundError } from "@/lib/guardrails/errors";
import {
  classifyStep,
  clearReviewDueStep,
  escalateStep,
  extractStep,
  markFailedStep,
  setReviewDueStep,
  validateStep,
} from "@/lib/pipeline/steps";

/**
 * Temporal activities: thin wrappers around the pipeline steps. Activities do the side effects
 * (model calls, database writes); workflows only decide what runs next. Each activity must be
 * safe to retry, which is why every run is appended rather than updated in place.
 */

export async function extract(documentId: string) {
  // Attempt number is recorded on failed runs, so retries are visible in the app.
  return extractStep(documentId, Context.current().info.attempt);
}

export async function classify(documentId: string) {
  return classifyStep(documentId);
}

export async function validate(shipmentId: string) {
  return validateStep(shipmentId);
}

export async function shipmentOf(documentId: string) {
  const doc = await db.document.findUnique({ where: { id: documentId }, select: { shipmentId: true } });
  if (!doc) throw new NotFoundError(`Document ${documentId} not found`);
  return doc.shipmentId;
}

export async function markFailed(documentId: string, message: string) {
  return markFailedStep(documentId, message);
}

export async function setReviewDue(shipmentId: string, dueAtIso: string) {
  return setReviewDueStep(shipmentId, dueAtIso);
}

export async function escalate(shipmentId: string) {
  return escalateStep(shipmentId);
}

export async function clearReviewDue(shipmentId: string) {
  return clearReviewDueStep(shipmentId);
}
