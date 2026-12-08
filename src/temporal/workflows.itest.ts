/**
 * Workflow tests against Temporal's time-skipping test server, with the activities mocked.
 * Run with `npm run test:temporal` (downloads the test server on first run; no other setup).
 *
 * They check the behaviour that makes the pipeline durable: retries with backoff, no retries
 * on guardrail errors, HS failures not blocking validation, and the review deadline escalating
 * when nobody decides. Deadlines use real seconds rather than time skipping, so the tests behave
 * the same on any test-server version.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ExtractionFailedError, GuardrailError } from "../lib/guardrails/errors";
import type * as realActivities from "./activities";
import { REVIEWED_SIGNAL, reviewWorkflowId } from "./shared";

const workflowsPath = path.join(path.dirname(fileURLToPath(import.meta.url)), "workflows.ts");

let env: TestWorkflowEnvironment;

beforeAll(async () => {
  env = await TestWorkflowEnvironment.createTimeSkipping();
}, 120_000);

afterAll(async () => {
  await env?.teardown();
});

type Calls = Record<string, unknown[][]>;

/** Mock activities that record their calls. Override single activities per test. */
function mockActivities(overrides: Partial<Record<keyof typeof realActivities, (...args: never[]) => unknown>> = {}) {
  const calls: Calls = {};
  const record =
    <A extends unknown[], R>(name: string, fn: (...a: A) => R) =>
    (...a: A) => {
      (calls[name] ??= []).push(a);
      return fn(...a);
    };
  const base = {
    extract: async (_id: string) => ({ shipmentId: "shp_1", type: "COMMERCIAL_INVOICE", guardrailFlags: 0 }),
    classify: async (_id: string) => ({ shipmentId: "shp_1", lines: 3, failed: 0 }),
    validate: async (_s: string) => ({ status: "NEEDS_REVIEW", errors: 1, warnings: 0, open: 1 }),
    shipmentOf: async (_id: string) => "shp_1",
    markFailed: async (_id: string, _m: string) => undefined,
    setReviewDue: async (_s: string, _d: string) => undefined,
    escalate: async (_s: string) => ({ escalated: true }),
    clearReviewDue: async (_s: string) => undefined,
    ...overrides,
  };
  const activities = Object.fromEntries(Object.entries(base).map(([k, fn]) => [k, record(k, fn as (...a: unknown[]) => unknown)]));
  return { activities, calls };
}

const uid = () => Math.random().toString(36).slice(2, 10);

/**
 * Each test gets its own task queue, so a worker from one test can never pick up another
 * test's workflows or activities.
 */
let TASK_QUEUE = "";

async function withWorker<T>(activities: object, fn: () => Promise<T>): Promise<T> {
  TASK_QUEUE = `test-${uid()}`;
  const worker = await Worker.create({
    connection: env.nativeConnection,
    taskQueue: TASK_QUEUE,
    workflowsPath,
    activities,
  });
  return worker.runUntil(fn());
}

/** Polls (in real time) until the predicate holds: used to wait for an activity to have run. */
async function waitFor(pred: () => boolean, what: string, timeoutMs = 15_000) {
  const start = Date.now();
  while (!pred()) {
    if (Date.now() - start > timeoutMs) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

describe("documentPipelineWorkflow", () => {
  it("runs extract → classify → validate and starts the review deadline", async () => {
    const { activities, calls } = mockActivities();
    const shipmentId = `shp_${uid()}`;
    const result = await withWorker(
      { ...activities, validate: async () => ({ status: "NEEDS_REVIEW", errors: 1, warnings: 0, open: 1 }), extract: async () => ({ shipmentId, type: "COMMERCIAL_INVOICE", guardrailFlags: 0 }), classify: async () => ({ shipmentId, lines: 2, failed: 0 }) },
      async () => {
        const r = await env.client.workflow.execute("documentPipelineWorkflow", {
          taskQueue: TASK_QUEUE,
          workflowId: `doc-${uid()}`,
          args: [{ documentId: "doc_1", steps: ["extract", "classify", "validate"], reviewSlaMs: 3_600_000 }],
        });
        // The child review workflow keeps running after the pipeline finishes.
        const review = env.client.workflow.getHandle(reviewWorkflowId(shipmentId));
        expect((await review.describe()).status.name).toBe("RUNNING");
        await review.signal(REVIEWED_SIGNAL, { decision: "CLEARED" });
        expect(await review.result()).toMatchObject({ decidedInTime: true, escalated: false });
        return r;
      },
    );
    expect(result).toMatchObject({ steps: ["extract", "classify", "validate"], status: "NEEDS_REVIEW" });
    expect(calls.markFailed).toBeUndefined();
  }, 60_000);

  it("retries a failed model call with backoff, then succeeds", async () => {
    let attempts = 0;
    const { activities } = mockActivities({
      extract: async () => {
        attempts++;
        if (attempts < 3) throw new ExtractionFailedError("529 overloaded");
        return { shipmentId: "shp_1", type: "PACKING_LIST", guardrailFlags: 0 };
      },
      validate: async () => ({ status: "CLEARED", errors: 0, warnings: 0, open: 0 }),
    } as never);
    const result = await withWorker(activities, () =>
      env.client.workflow.execute("documentPipelineWorkflow", {
        taskQueue: TASK_QUEUE,
        workflowId: `doc-${uid()}`,
        args: [{ documentId: "doc_2", steps: ["extract", "validate"], reviewSlaMs: 1000 }],
      }),
    );
    expect(attempts).toBe(3);
    expect(result).toMatchObject({ steps: ["extract", "validate"] });
  }, 60_000);

  it("does not retry guardrail errors, and records the failure", async () => {
    let attempts = 0;
    const { activities, calls } = mockActivities({
      extract: async () => {
        attempts++;
        throw new GuardrailError("The PDF has 40 pages; the limit is 15.", "TOO_MANY_PAGES");
      },
    } as never);
    await withWorker(activities, async () => {
      await expect(
        env.client.workflow.execute("documentPipelineWorkflow", {
          taskQueue: TASK_QUEUE,
          workflowId: `doc-${uid()}`,
          args: [{ documentId: "doc_3", steps: ["extract", "validate"], reviewSlaMs: 1000 }],
        }),
      ).rejects.toThrow();
    });
    expect(attempts).toBe(1);
    expect(calls.markFailed?.[0]).toEqual(["doc_3", "The PDF has 40 pages; the limit is 15."]);
    expect(calls.validate).toBeUndefined();
  }, 60_000);

  it("still validates when HS classification fails", async () => {
    const { activities, calls } = mockActivities({
      classify: async () => {
        throw new GuardrailError("The tariff table is empty.", "NO_TARIFF");
      },
      validate: async () => ({ status: "CLEARED", errors: 0, warnings: 0, open: 0 }),
    } as never);
    const result = await withWorker(activities, () =>
      env.client.workflow.execute("documentPipelineWorkflow", {
        taskQueue: TASK_QUEUE,
        workflowId: `doc-${uid()}`,
        args: [{ documentId: "doc_4", steps: ["extract", "classify", "validate"], reviewSlaMs: 1000 }],
      }),
    );
    expect(result).toMatchObject({ steps: ["extract", "validate"], classifyError: "The tariff table is empty." });
    expect(calls.validate).toHaveLength(1);
  }, 60_000);
});

describe("reviewDeadlineWorkflow", () => {
  it("escalates when nobody decides before the deadline, then accepts the late decision", async () => {
    const { activities, calls } = mockActivities();
    const shipmentId = `shp_${uid()}`;
    const result = await withWorker(activities, async () => {
      // A real 2-second deadline: this test doesn't rely on the test server skipping time.
      const handle = await env.client.workflow.start("reviewDeadlineWorkflow", {
        taskQueue: TASK_QUEUE,
        workflowId: reviewWorkflowId(shipmentId),
        args: [{ shipmentId, slaMs: 2_000 }],
      });
      await waitFor(() => !!calls.escalate, "escalate after the deadline", 20_000);
      // The workflow is now waiting (up to 30 days) for the late decision.
      await handle.signal(REVIEWED_SIGNAL, { decision: "REJECTED" });
      return handle.result();
    });
    expect(result).toMatchObject({ decidedInTime: false, escalated: true, decision: { decision: "REJECTED" } });
    expect(calls.escalate).toEqual([[shipmentId]]);
    expect(calls.clearReviewDue).toHaveLength(1);
  }, 60_000);

  it("does not escalate when the operator decides in time", async () => {
    const { activities, calls } = mockActivities();
    const shipmentId = `shp_${uid()}`;
    await withWorker(activities, async () => {
      const handle = await env.client.workflow.start("reviewDeadlineWorkflow", {
        taskQueue: TASK_QUEUE,
        workflowId: reviewWorkflowId(shipmentId),
        args: [{ shipmentId, slaMs: 4 * 3_600_000 }],
      });
      await waitFor(() => !!calls.setReviewDue, "setReviewDue");
      await handle.signal(REVIEWED_SIGNAL, { decision: "CLEARED" });
      expect(await handle.result()).toMatchObject({ decidedInTime: true, escalated: false });
    });
    expect(calls.escalate).toBeUndefined();
  }, 60_000);
});
