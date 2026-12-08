/**
 * Names shared by the Next.js app (client side of Temporal), the worker and the workflows.
 * Must stay free of Node/DB imports: it's bundled into the deterministic workflow sandbox.
 */
export const TASK_QUEUE = "shipcheck";

export type Step = "extract" | "classify" | "validate";

export type DocumentPipelineInput = {
  documentId: string;
  steps: Step[];
  /** How long an operator has to decide before the shipment is escalated. */
  reviewSlaMs: number;
};

export type ReviewDecision = { decision: "CLEARED" | "REJECTED" };

export const REVIEWED_SIGNAL = "reviewed";

/** One review-deadline workflow per shipment at a time. */
export const reviewWorkflowId = (shipmentId: string) => `review-${shipmentId}`;
