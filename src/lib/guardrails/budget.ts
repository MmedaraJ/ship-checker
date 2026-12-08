import { db } from "../db";
import { BudgetExceededError } from "./errors";

/**
 * Cost guardrail: every model call is checked against a per-shipment and a daily budget first.
 * A runaway loop or a 300-line invoice then stops with a clear message instead of a surprise bill.
 * Spend is the sum of costUsd recorded on extraction runs and HS suggestions.
 */
export const SHIPMENT_BUDGET_USD = Number(process.env.SHIPMENT_BUDGET_USD ?? 1);
export const DAILY_BUDGET_USD = Number(process.env.DAILY_BUDGET_USD ?? 5);

export type BudgetState = { shipmentSpent: number; daySpent: number; shipmentLimit: number; dayLimit: number };

/** Pure decision, unit-tested: null if the call may go ahead, otherwise the reason it may not. */
export function budgetBlocker(s: BudgetState, estimate: number): string | null {
  if (s.shipmentSpent + estimate > s.shipmentLimit) {
    return `Shipment budget reached: $${s.shipmentSpent.toFixed(3)} spent of $${s.shipmentLimit.toFixed(2)}. Raise SHIPMENT_BUDGET_USD to continue.`;
  }
  if (s.daySpent + estimate > s.dayLimit) {
    return `Daily budget reached: $${s.daySpent.toFixed(3)} spent today of $${s.dayLimit.toFixed(2)}. Raise DAILY_BUDGET_USD or wait until tomorrow (UTC).`;
  }
  return null;
}

const sumCost = (rows: { _sum: { costUsd: number | null } }[]) => rows.reduce((a, r) => a + (r._sum.costUsd ?? 0), 0);

export async function shipmentSpend(shipmentId: string): Promise<number> {
  const [runs, hs] = await Promise.all([
    db.extractionRun.aggregate({ where: { document: { shipmentId } }, _sum: { costUsd: true } }),
    db.hsSuggestion.aggregate({ where: { document: { shipmentId } }, _sum: { costUsd: true } }),
  ]);
  return sumCost([runs, hs]);
}

export async function spendSince(since: Date): Promise<number> {
  const [runs, hs] = await Promise.all([
    db.extractionRun.aggregate({ where: { createdAt: { gte: since } }, _sum: { costUsd: true } }),
    db.hsSuggestion.aggregate({ where: { createdAt: { gte: since } }, _sum: { costUsd: true } }),
  ]);
  return sumCost([runs, hs]);
}

export function startOfUtcDay(d = new Date()): Date {
  return new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
}

export async function budgetState(shipmentId: string): Promise<BudgetState> {
  const [shipmentSpent, daySpent] = await Promise.all([shipmentSpend(shipmentId), spendSince(startOfUtcDay())]);
  return { shipmentSpent, daySpent, shipmentLimit: SHIPMENT_BUDGET_USD, dayLimit: DAILY_BUDGET_USD };
}

/** Throws BudgetExceededError (never retried) if the next call would go over budget. */
export async function assertBudget(shipmentId: string, estimateUsd: number): Promise<void> {
  const reason = budgetBlocker(await budgetState(shipmentId), estimateUsd);
  if (reason) throw new BudgetExceededError(reason);
}

/** Rough per-call estimates for the pre-check (measured in weeks 7–8: about $0.02/doc, $0.005/HS line on Sonnet). */
export const ESTIMATE_USD = { extraction: 0.03, hsLine: 0.01 };
