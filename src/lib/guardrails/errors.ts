/**
 * Errors that must NOT be retried. Temporal matches non-retryable errors by name, so each
 * class sets `name` explicitly (minifiers and bundlers can't rename it).
 */

/** The input or output broke a hard rule (too many pages, injected instructions…). Retrying won't help. */
export class GuardrailError extends Error {
  constructor(
    message: string,
    public code: string,
  ) {
    super(message);
    this.name = "GuardrailError";
  }
}

/** Spending another model call would exceed the shipment or daily budget. */
export class BudgetExceededError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "BudgetExceededError";
  }
}

/** The document or shipment no longer exists (deleted while queued). */
export class NotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotFoundError";
  }
}

/** The model call failed (API error, timeout, invalid output): worth retrying. */
export class ExtractionFailedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExtractionFailedError";
  }
}

export const NON_RETRYABLE = ["GuardrailError", "BudgetExceededError", "NotFoundError"];
