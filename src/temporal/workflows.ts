/**
 * Temporal workflows. This file runs inside Temporal's deterministic sandbox: no database,
 * no network, no Date randomness, no imports except @temporalio/workflow, types and pure
 * constants. All side effects happen in activities (activities.ts).
 *
 * Durability is the point: if the worker or the machine restarts mid-pipeline, the workflow
 * resumes where it stopped, without re-running finished steps or paying for model calls twice.
 */
import { condition, defineSignal, log, ParentClosePolicy, proxyActivities, setHandler, startChild } from "@temporalio/workflow";
import { NON_RETRYABLE } from "../lib/guardrails/errors";
import type * as activities from "./activities";
import { REVIEWED_SIGNAL, reviewWorkflowId, type DocumentPipelineInput, type ReviewDecision, type Step } from "./shared";

// Model calls: retried with backoff for transient API errors (overloaded, timeouts, invalid
// output); guardrail, budget and not-found errors fail at once, since retrying can't fix them.
const { extract } = proxyActivities<typeof activities>({
  startToCloseTimeout: "3 minutes",
  retry: { maximumAttempts: 3, initialInterval: "10 seconds", backoffCoefficient: 2, nonRetryableErrorTypes: NON_RETRYABLE },
});

const { classify } = proxyActivities<typeof activities>({
  startToCloseTimeout: "15 minutes",
  retry: { maximumAttempts: 2, initialInterval: "30 seconds", nonRetryableErrorTypes: NON_RETRYABLE },
});

// Database-only steps: cheap and idempotent, so retry more.
const { validate, shipmentOf, markFailed, setReviewDue, escalate, clearReviewDue } = proxyActivities<typeof activities>({
  startToCloseTimeout: "1 minute",
  retry: { maximumAttempts: 5, initialInterval: "2 seconds", backoffCoefficient: 2 },
});

export const reviewedSignal = defineSignal<[ReviewDecision]>(REVIEWED_SIGNAL);

function rootMessage(err: unknown): string {
  let e = err as { message?: string; cause?: unknown } | undefined;
  while (e?.cause) e = e.cause as typeof e;
  return e?.message ?? String(err);
}

/**
 * One document through the pipeline: extract → (classify HS codes) → validate the shipment.
 * If the shipment then needs a human, starts (or joins) the shipment's review-deadline workflow.
 */
export async function documentPipelineWorkflow(input: DocumentPipelineInput) {
  const done: Step[] = [];
  let shipmentId: string | undefined;
  let classifyError: string | null = null;

  if (input.steps.includes("extract")) {
    try {
      shipmentId = (await extract(input.documentId)).shipmentId;
      done.push("extract");
    } catch (err) {
      // Retries are exhausted or the error was final: record it and stop. Nothing changed, so no re-validation.
      await markFailed(input.documentId, rootMessage(err));
      throw err;
    }
  }

  if (input.steps.includes("classify")) {
    try {
      shipmentId = (await classify(input.documentId)).shipmentId;
      done.push("classify");
    } catch (err) {
      // HS suggestions are optional: the extraction is still good, so carry on and validate.
      classifyError = rootMessage(err);
      log.warn("HS classification failed", { documentId: input.documentId, error: classifyError });
    }
  }

  shipmentId ??= await shipmentOf(input.documentId);

  if (!input.steps.includes("validate")) return { steps: done, shipmentId, classifyError };

  const result = await validate(shipmentId);
  done.push("validate");

  if (result.status === "NEEDS_REVIEW" || result.status === "READY") {
    try {
      await startChild(reviewDeadlineWorkflow, {
        workflowId: reviewWorkflowId(shipmentId),
        args: [{ shipmentId, slaMs: input.reviewSlaMs }],
        // The deadline outlives this short pipeline run.
        parentClosePolicy: ParentClosePolicy.ABANDON,
      });
    } catch (err) {
      // Already waiting on this shipment: keep the original deadline.
      if ((err as Error).name !== "WorkflowExecutionAlreadyStartedError") throw err;
    }
  }

  return { steps: done, shipmentId, classifyError, ...result };
}

/**
 * Human-in-the-loop with a deadline: waits for the operator's decision (sent as a signal by the
 * review API). If none arrives within the SLA, escalates, then keeps waiting. Waiting costs
 * nothing: the workflow sleeps durably on the Temporal server, not in a running process.
 */
export async function reviewDeadlineWorkflow({ shipmentId, slaMs }: { shipmentId: string; slaMs: number }) {
  let decision: ReviewDecision | null = null;
  setHandler(reviewedSignal, (d) => {
    decision = d;
  });

  // Date.now() is safe here: Temporal makes workflow time deterministic.
  await setReviewDue(shipmentId, new Date(Date.now() + slaMs).toISOString());

  const decidedInTime = await condition(() => decision !== null, slaMs);
  let escalated = false;
  if (!decidedInTime) {
    escalated = (await escalate(shipmentId)).escalated;
    if (escalated) await condition(() => decision !== null, "30 days");
  }
  await clearReviewDue(shipmentId);
  return { decision, decidedInTime, escalated };
}
