/**
 * Temporal worker: polls the "shipcheck" task queue and runs workflows and activities.
 *
 *   temporal server start-dev     # terminal 1 (Temporal dev server + UI on http://localhost:8233)
 *   npm run worker                # terminal 2
 *   PIPELINE_MODE=temporal npm run dev   # terminal 3, or set it in .env
 */
import "dotenv/config";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { NativeConnection, Worker } from "@temporalio/worker";
import * as activities from "./activities";
import { TASK_QUEUE } from "./shared";

const here = path.dirname(fileURLToPath(import.meta.url));

async function run() {
  const address = process.env.TEMPORAL_ADDRESS ?? "localhost:7233";
  const connection = await NativeConnection.connect({ address });
  const worker = await Worker.create({
    connection,
    namespace: process.env.TEMPORAL_NAMESPACE ?? "default",
    taskQueue: TASK_QUEUE,
    workflowsPath: path.join(here, "workflows.ts"),
    activities,
    // Model calls are slow and rate-limited: keep a handful in flight, not hundreds.
    maxConcurrentActivityTaskExecutions: Number(process.env.WORKER_CONCURRENCY ?? 4),
  });
  console.log(`ShipCheck worker connected to ${address}, polling task queue "${TASK_QUEUE}". Ctrl+C to stop.`);
  await worker.run();
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
