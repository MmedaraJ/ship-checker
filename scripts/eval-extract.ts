/**
 * Extraction eval: runs (or re-scores) extractions against ground truth and saves an EvalRun.
 *
 *   npm run eval:extract                                  # both datasets, live, default model
 *   npm run eval:extract -- --dataset bol-bench --model claude-haiku-5-5
 *   npm run eval:extract -- --dataset test-docs --limit 4
 *   npm run eval:extract -- --dataset bol-bench --from-dir out/bol-bench   # re-score saved outputs, no API calls
 *   npm run eval:extract -- --note "prompt v3: strip SCAC from carrier"   --no-save
 *
 * Datasets (see README "Test data"):
 *   bol-bench   data/bol-bench/data.jsonl + PDFs                (25 bills of lading, digital/scan/fax)
 *   test-docs   data/test-docs/ground-truth.json + PDFs          (4 shipments × PO, invoice, packing list, B/L)
 *
 * For test-docs it also runs the validation rules on the extracted documents and checks the
 * planted problems are caught: the end-to-end number that matters to an operator.
 */
import "dotenv/config";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { db } from "../src/lib/db";
import { costUsd } from "../src/lib/evals/pricing";
import { accuracy, bolBenchToGroundTruth, byField, scoreDocument, tally, type FieldScore } from "../src/lib/evals/score";
import { saveEvalRun } from "../src/lib/evals/store";
import { DEFAULT_MODEL, extractDocument, type ExtractResult } from "../src/lib/extract";
import { PROMPT_VERSION } from "../src/lib/prompts";
import type { DocTypeKey } from "../src/lib/schemas";
import { RULES_VERSION, runRules, type ShipmentDocs } from "../src/lib/validation/rules";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

type Item = {
  id: string;
  file: string;
  type: DocTypeKey;
  groundTruth: Record<string, unknown>;
  tags: Record<string, string>;
};

async function loadBolBench(): Promise<Item[]> {
  const dir = "data/bol-bench";
  const text = await readFile(path.join(dir, "data.jsonl"), "utf8");
  return text
    .trim()
    .split("\n")
    .map((l) => JSON.parse(l))
    .map((r) => ({
      id: r.id,
      file: path.join(dir, r.pdf),
      type: "BILL_OF_LADING" as const,
      groundTruth: bolBenchToGroundTruth(r),
      tags: { dataset: "bol-bench", docType: "BILL_OF_LADING", template: r.template, condition: r.condition },
    }));
}

const SUFFIX_TYPE: [string, DocTypeKey][] = [
  ["-purchase-order.pdf", "PURCHASE_ORDER"],
  ["-invoice.pdf", "COMMERCIAL_INVOICE"],
  ["-packing-list.pdf", "PACKING_LIST"],
  ["-bill-of-lading.pdf", "BILL_OF_LADING"],
];

async function loadTestDocs(): Promise<{ items: Item[]; expected: Record<string, string[]> }> {
  const dir = "data/test-docs";
  const gt = JSON.parse(await readFile(path.join(dir, "ground-truth.json"), "utf8")) as Record<
    string,
    { expectedFindings: string[]; documents: Record<string, Record<string, unknown>> }
  >;
  const items: Item[] = [];
  for (const [shipment, s] of Object.entries(gt)) {
    for (const [file, truth] of Object.entries(s.documents)) {
      const type = SUFFIX_TYPE.find(([suffix]) => file.endsWith(suffix))?.[1];
      if (!type) continue;
      items.push({ id: file.replace(/\.pdf$/, ""), file: path.join(dir, file), type, groundTruth: truth, tags: { dataset: "test-docs", docType: type, shipment } });
    }
  }
  return { items, expected: Object.fromEntries(Object.entries(gt).map(([k, v]) => [k, v.expectedFindings])) };
}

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

const DOC_KEY: Record<DocTypeKey, keyof ShipmentDocs> = {
  COMMERCIAL_INVOICE: "invoice",
  PACKING_LIST: "packingList",
  BILL_OF_LADING: "billOfLading",
  PURCHASE_ORDER: "purchaseOrder",
};
// Findings that aren't "planted problems": completeness notices and HS checks (scored by eval:hs).
const IGNORED = (code: string) => code.startsWith("HS_") || code === "DOC_MISSING" || code === "PO_MISSING";

async function main() {
  const dataset = arg("dataset") ?? "all";
  const model = arg("model") ?? DEFAULT_MODEL;
  const limit = Number(arg("limit") ?? Infinity);
  const concurrency = Number(arg("concurrency") ?? 3);
  const fromDir = arg("from-dir");
  const save = !process.argv.includes("--no-save");
  const note = arg("note");

  let items: Item[] = [];
  let expectedFindings: Record<string, string[]> = {};
  if (dataset === "bol-bench" || dataset === "all") items.push(...(await loadBolBench()));
  if (dataset === "test-docs" || dataset === "all") {
    const td = await loadTestDocs();
    items.push(...td.items);
    expectedFindings = td.expected;
  }
  if (!items.length) throw new Error(`No items. Use --dataset bol-bench | test-docs | all, and check data/ is set up (README "Test data").`);
  items = items.slice(0, limit);
  if (fromDir && dataset === "all") throw new Error("--from-dir needs a single --dataset.");

  const started = Date.now();
  console.log(`Evaluating ${items.length} documents · ${fromDir ? `saved outputs in ${fromDir}` : `live, ${model}`}\n`);

  const results = await mapLimit(items, fromDir ? 16 : concurrency, async (it, i) => {
    let res: ExtractResult;
    if (fromDir) {
      const saved = path.join(fromDir, path.basename(it.file) + ".json");
      if (!existsSync(saved)) throw new Error(`No saved output for ${it.id}: ${saved}`);
      res = JSON.parse(await readFile(saved, "utf8"));
    } else {
      res = await extractDocument({ bytes: await readFile(it.file), mimeType: "application/pdf", type: it.type, model });
    }
    const scores = scoreDocument(it.groundTruth, res.ok ? (res.output as Record<string, unknown>) : null);
    const t = tally(scores);
    console.log(
      `[${String(i + 1).padStart(2)}/${items.length}] ${(accuracy(t) * 100).toFixed(0).padStart(3)}%  ${it.id.padEnd(28)} ${res.ok ? "" : "EXTRACTION FAILED: " + res.error}`,
    );
    return { item: it, res, scores };
  });

  // ── field-level metrics ──
  const allScores: (FieldScore & { doc: string })[] = results.flatMap((r) => r.scores.map((s) => ({ ...s, doc: r.item.id })));
  const total = tally(allScores);
  const failedDocs = results.filter((r) => !r.res.ok).length;
  const perfectDocs = results.filter((r) => r.scores.every((s) => s.outcome === "correct")).length;

  // Slices: accuracy per docType / template / condition.
  const slices: { dimension: string; value: string; docs: number; fields: number; accuracy: number; hallucinated: number }[] = [];
  for (const dim of ["docType", "template", "condition"]) {
    const groups = new Map<string, typeof results>();
    for (const r of results) {
      const v = r.item.tags[dim];
      if (v) groups.set(v, [...(groups.get(v) ?? []), r]);
    }
    for (const [value, rs] of groups) {
      const t = tally(rs.flatMap((r) => r.scores));
      slices.push({ dimension: dim, value, docs: rs.length, fields: t.total, accuracy: accuracy(t), hallucinated: t.hallucinated });
    }
  }

  // ── end-to-end: are the planted problems caught? (test-docs only) ──
  let planted: Record<string, unknown> | null = null;
  const shipments = Object.keys(expectedFindings).filter((s) => results.some((r) => r.item.tags.shipment === s));
  if (shipments.length) {
    let caught = 0;
    let expectedTotal = 0;
    let falseAlarms = 0;
    const perShipment = shipments.map((s) => {
      const docs: ShipmentDocs = {};
      for (const r of results.filter((x) => x.item.tags.shipment === s && x.res.ok)) {
        (docs as Record<string, unknown>)[DOC_KEY[r.item.type]] = (r.res as Extract<ExtractResult, { ok: true }>).output;
      }
      const got = [...new Set(runRules(docs).filter((f) => f.severity !== "INFO" && !IGNORED(f.code)).map((f) => f.code))];
      const exp = expectedFindings[s];
      const c = exp.filter((e) => got.includes(e));
      const fa = got.filter((g) => !exp.includes(g));
      caught += c.length;
      expectedTotal += exp.length;
      falseAlarms += fa.length;
      return { shipment: s, expected: exp, caught: c, missed: exp.filter((e) => !got.includes(e)), falseAlarms: fa };
    });
    planted = {
      recall: expectedTotal ? caught / expectedTotal : null,
      caught,
      expected: expectedTotal,
      falseAlarms,
      perShipment,
    };
  }

  const inputTokens = results.reduce((a, r) => a + (r.res.inputTokens ?? 0), 0);
  const outputTokens = results.reduce((a, r) => a + (r.res.outputTokens ?? 0), 0);
  const runModel = fromDir ? (results.find((r) => r.res.model)?.res.model ?? model) : model;
  const promptVersion = fromDir ? (results.find((r) => r.res.promptVersion)?.res.promptVersion ?? "unknown") : PROMPT_VERSION;
  const cost = costUsd(runModel, inputTokens, outputTokens);
  const latencies = results.map((r) => r.res.latencyMs).sort((a, b) => a - b);

  const metrics = {
    fieldAccuracy: accuracy(total),
    hallucinationRate: total.total ? total.hallucinated / total.total : 0,
    missedRate: total.total ? total.missed / total.total : 0,
    wrongRate: total.total ? total.wrong / total.total : 0,
    perfectDocRate: perfectDocs / results.length,
    failedDocs,
    fields: total.total,
    p50LatencyMs: latencies[Math.floor(latencies.length / 2)] ?? 0,
    p95LatencyMs: latencies[Math.min(latencies.length - 1, Math.floor(latencies.length * 0.95))] ?? 0,
    costPerDocUsd: cost != null ? cost / results.length : null,
    plantedRecall: planted?.recall ?? null,
    plantedFalseAlarms: planted ? planted.falseAlarms : null,
  };

  console.log("\n──────── summary ────────");
  console.log(`Field accuracy     ${(metrics.fieldAccuracy * 100).toFixed(1)}%  (${total.correct}/${total.total} fields, ${perfectDocs}/${results.length} documents perfect)`);
  console.log(`Wrong ${total.wrong} · missed ${total.missed} · hallucinated ${total.hallucinated} · extraction failures ${failedDocs}`);
  for (const s of slices.filter((x) => x.dimension !== "docType" || slices.filter((y) => y.dimension === "docType").length > 1)) {
    console.log(`  ${s.dimension.padEnd(9)} ${s.value.padEnd(20)} ${(s.accuracy * 100).toFixed(0).padStart(3)}%  (${s.docs} docs)`);
  }
  console.log("Weakest fields:");
  for (const f of byField(allScores).slice(0, 6)) {
    console.log(`  ${f.field.padEnd(32)} ${(f.accuracy * 100).toFixed(0).padStart(3)}%  wrong ${f.wrong} · missed ${f.missed} · hallucinated ${f.hallucinated}`);
  }
  if (planted) {
    console.log(`Planted problems caught ${planted.caught}/${planted.expected} · false alarms ${planted.falseAlarms}`);
    for (const p of planted.perShipment as { shipment: string; missed: string[]; falseAlarms: string[] }[]) {
      if (p.missed.length || p.falseAlarms.length) console.log(`  ${p.shipment}: missed ${p.missed.join(", ") || "—"} · false alarms ${p.falseAlarms.join(", ") || "—"}`);
    }
  }
  console.log(
    `Latency p50 ${(metrics.p50LatencyMs / 1000).toFixed(1)}s · p95 ${(metrics.p95LatencyMs / 1000).toFixed(1)}s · tokens ${inputTokens} in / ${outputTokens} out · ${cost != null ? `$${cost.toFixed(4)} ($${(cost / results.length).toFixed(4)}/doc)` : "cost unknown"}`,
  );

  const failures = allScores
    .filter((s) => s.outcome !== "correct")
    .slice(0, 300)
    .map(({ doc, path: p, field, outcome, expected, got }) => ({ doc, path: p, field, outcome, expected, got }));
  const record = {
    kind: "EXTRACTION" as const,
    dataset,
    model: runModel,
    promptVersion,
    rulesVersion: planted ? RULES_VERSION : null,
    source: fromDir ? `saved:${fromDir}` : "live",
    n: results.length,
    metrics: { ...metrics, planted },
    slices,
    fields: byField(allScores),
    failures,
    inputTokens,
    outputTokens,
    costUsd: cost,
    durationMs: Date.now() - started,
    note: note ?? null,
  };

  const outDir = path.join("out", "evals");
  await mkdir(outDir, { recursive: true });
  const outFile = path.join(outDir, `${new Date().toISOString().replace(/[:.]/g, "-")}-extract-${dataset}.json`);
  await writeFile(outFile, JSON.stringify(record, null, 2));
  if (save) {
    const saved = await saveEvalRun(record);
    console.log(`\nSaved eval run ${saved.id} → open /evals. Details: ${outFile}`);
  } else console.log(`\nNot saved (--no-save). Details: ${outFile}`);
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
