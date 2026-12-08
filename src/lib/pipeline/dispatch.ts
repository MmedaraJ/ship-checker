import type { Client } from "@temporalio/client";
import { REVIEWED_SIGNAL, reviewWorkflowId, TASK_QUEUE, type ReviewDecision, type Step } from "@/temporal/shared";
import { db } from "../db";
import { classifyStep, extractStep, validateStep } from "./steps";

/**
 * Entry point for the API routes. PIPELINE_MODE=temporal starts a durable workflow and returns
 * at once; anything else (the default) runs the same steps inline, so the app works without
 * a Temporal server.
 */
export type PipelineMode = "temporal" | "inline";

export const pipelineMode = (): PipelineMode => (process.env.PIPELINE_MODE === "temporal" ? "temporal" : "inline");
export const temporalAddress = () => process.env.TEMPORAL_ADDRESS ?? "localhost:7233";
const reviewSlaMs = () => Number(process.env.REVIEW_SLA_MINUTES ?? 240) * 60_000;

let clientPromise: Promise<Client> | null = null;

function temporalClient(): Promise<Client> {
  // Loaded only in Temporal mode, so inline mode works even without the Temporal packages.
  clientPromise ??= import("@temporalio/client")
    .then(async ({ Client, Connection }) => {
      const connection = await Connection.connect({ address: temporalAddress(), connectTimeout: "3 seconds" });
      return new Client({ connection, namespace: process.env.TEMPORAL_NAMESPACE ?? "default" });
    })
    .catch((err) => {
      clientPromise = null; // retry the connection next time
      throw new TemporalUnavailableError(`Can't reach Temporal at ${temporalAddress()} (${(err as Error).message}).`);
    });
  return clientPromise;
}

export class TemporalUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "TemporalUnavailableError";
  }
}

export type PipelineResult =
  | { mode: "temporal"; workflowId: string }
  | { mode: "inline"; validation?: Awaited<ReturnType<typeof validateStep>>; classifyError?: string };

export async function runPipeline(documentId: string, steps: Step[]): Promise<PipelineResult> {
  if (pipelineMode() === "temporal") {
    const client = await temporalClient();
    const workflowId = `doc-${documentId}-${Date.now()}`;
    await client.workflow.start("documentPipelineWorkflow", {
      taskQueue: TASK_QUEUE,
      workflowId,
      args: [{ documentId, steps, reviewSlaMs: reviewSlaMs() }],
    });
    await db.document.update({ where: { id: documentId }, data: { status: "QUEUED" } });
    return { mode: "temporal", workflowId };
  }

  // Inline: same steps, same guardrails, no retries and no review deadline.
  let shipmentId: string | undefined;
  let classifyError: string | undefined;
  if (steps.includes("extract")) shipmentId = (await extractStep(documentId)).shipmentId;
  if (steps.includes("classify")) {
    try {
      shipmentId = (await classifyStep(documentId)).shipmentId;
    } catch (err) {
      if (!steps.includes("extract")) throw err; // classify-only request: report the error
      classifyError = (err as Error).message;
    }
  }
  shipmentId ??= (await db.document.findUniqueOrThrow({ where: { id: documentId }, select: { shipmentId: true } })).shipmentId;
  const validation = steps.includes("validate") ? await validateStep(shipmentId) : undefined;
  return { mode: "inline", validation, classifyError };
}

/** Tells the shipment's review-deadline workflow the operator decided. No-op inline or if none is running. */
export async function notifyReviewed(shipmentId: string, decision: ReviewDecision["decision"]) {
  if (pipelineMode() !== "temporal") return;
  try {
    const client = await temporalClient();
    await client.workflow.getHandle(reviewWorkflowId(shipmentId)).signal(REVIEWED_SIGNAL, { decision });
  } catch (err) {
    if ((err as Error).name !== "WorkflowNotFoundError") console.warn("Review signal not delivered:", (err as Error).message);
  }
}

/** Maps pipeline errors to HTTP responses for the API routes. */
export function pipelineErrorResponse(err: unknown): { status: number; error: string } {
  const e = err as Error;
  switch (e?.name) {
    case "GuardrailError":
      return { status: 422, error: e.message };
    case "BudgetExceededError":
      return { status: 429, error: e.message };
    case "NotFoundError":
      return { status: 404, error: e.message };
    case "ExtractionFailedError":
      return { status: 502, error: `Extraction failed: ${e.message}` };
    case "TemporalUnavailableError":
      return { status: 503, error: `${e.message} Start it with \`temporal server start-dev\` and \`npm run worker\`, or set PIPELINE_MODE=inline.` };
    default:
      return { status: 500, error: e?.message ?? String(err) };
  }
}
