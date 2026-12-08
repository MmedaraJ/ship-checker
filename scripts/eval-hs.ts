/**
 * Evaluates the HS classifier against a labeled CSV (description, expected_hs6).
 *
 *   npm run eval:hs                                   # full pipeline on tariff/hs-eval-starter.csv
 *   npm run eval:hs -- --retrieval-only               # free baseline: raw description → search only
 *   npm run eval:hs -- --file my-set.csv --limit 10 --model claude-haiku-5-5
 *   npm run eval:hs -- --note "hs-v2: chapter notes in prompt" --no-save
 *
 * Metrics:
 *   retrieval recall  expected code is among the tariff lines shown to the model
 *   top-1 / top-3     expected 6-digit code is the first / in the first three suggestions
 *   heading top-1     first 4 digits right (right heading, wrong subheading)
 *   confident acc.    accuracy on lines the pipeline did NOT send to an expert
 *   expert rate       share of lines routed to NEEDS_EXPERT
 *
 * Writes the full per-line results to out/hs-eval/<timestamp>.json and saves an EvalRun
 * (shown on /evals) unless --no-save or --retrieval-only.
 */
import "dotenv/config";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { db } from "../src/lib/db";
import { classifyLine, HS_MODEL, HS_PROMPT_VERSION } from "../src/lib/hs/classify";
import { parseCsv } from "../src/lib/hs/csv";
import { retrieveCandidates } from "../src/lib/hs/retrieve";
import { costUsd } from "../src/lib/evals/pricing";
import { saveEvalRun } from "../src/lib/evals/store";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

type Result = {
  description: string;
  expected: string;
  retrievalRank: number | null;
  top: string[];
  confidence: number | null;
  status: string;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  error?: string;
};

const pct = (n: number, d: number) => (d ? `${((n / d) * 100).toFixed(0)}%` : "—");

async function main() {
  const file = arg("file") ?? "tariff/hs-eval-starter.csv";
  const limit = Number(arg("limit") ?? Infinity);
  const model = arg("model") ?? HS_MODEL;
  const retrievalOnly = process.argv.includes("--retrieval-only");
  const save = !process.argv.includes("--no-save") && !retrievalOnly;
  const note = arg("note");
  const started = Date.now();

  const tariffLines = await db.tariffLine.count({ where: { level: 6 } });
  if (!tariffLines) throw new Error("The tariff table is empty. Run `npm run tariff:load` first.");

  const [header, ...rows] = parseCsv(await readFile(file, "utf8"));
  const dIdx = header.indexOf("description");
  const eIdx = header.indexOf("expected_hs6");
  if (dIdx < 0 || eIdx < 0) throw new Error("CSV needs 'description' and 'expected_hs6' columns.");
  const items = rows.slice(0, limit).map((r) => ({ description: r[dIdx], expected: r[eIdx].replace(/\D/g, "").slice(0, 6) }));

  const results: Result[] = [];
  for (const [i, it] of items.entries()) {
    let r: Result;
    if (retrievalOnly) {
      const cands = await retrieveCandidates([it.description]);
      const rank = cands.findIndex((c) => c.code === it.expected);
      r = { ...it, retrievalRank: rank >= 0 ? rank + 1 : null, top: cands.slice(0, 3).map((c) => c.code), confidence: null, status: "RETRIEVAL_ONLY", latencyMs: 0, inputTokens: 0, outputTokens: 0 };
    } else {
      try {
        const out = await classifyLine({ description: it.description }, model);
        const rank = out.candidates.findIndex((c) => c.code === it.expected);
        r = {
          ...it,
          retrievalRank: rank >= 0 ? rank + 1 : null,
          top: out.suggestions.map((s) => s.code),
          confidence: out.suggestions[0]?.confidence ?? null,
          status: out.status,
          latencyMs: out.latencyMs,
          inputTokens: out.inputTokens,
          outputTokens: out.outputTokens,
        };
      } catch (err) {
        r = { ...it, retrievalRank: null, top: [], confidence: null, status: "FAILED", latencyMs: 0, inputTokens: 0, outputTokens: 0, error: String(err) };
      }
    }
    results.push(r);
    const mark = r.top[0] === r.expected ? "✓" : r.top.includes(r.expected) ? "~" : "✗";
    console.log(
      `[${i + 1}/${items.length}] ${retrievalOnly ? "" : mark + " "}${r.expected} → ${r.top.join(", ") || "—"}  (retrieved at #${r.retrievalRank ?? "–"}, ${r.status})  ${it.description}`,
    );
  }

  const n = results.length;
  const recall = results.filter((r) => r.retrievalRank != null).length;
  const top1 = results.filter((r) => r.top[0] === r.expected).length;
  const top3 = results.filter((r) => r.top.includes(r.expected)).length;
  const heading = results.filter((r) => r.top[0]?.slice(0, 4) === r.expected.slice(0, 4)).length;
  const confident = results.filter((r) => r.status === "SUGGESTED");
  const confidentRight = confident.filter((r) => r.top[0] === r.expected).length;
  const expert = results.filter((r) => r.status === "NEEDS_EXPERT").length;
  const tokensIn = results.reduce((a, r) => a + r.inputTokens, 0);
  const tokensOut = results.reduce((a, r) => a + r.outputTokens, 0);
  const avgLatency = n ? Math.round(results.reduce((a, r) => a + r.latencyMs, 0) / n) : 0;

  const summary = retrievalOnly
    ? { mode: "retrieval-only", file, n, retrievalRecall: recall / n }
    : {
        mode: "full",
        file,
        model,
        promptVersion: HS_PROMPT_VERSION,
        n,
        retrievalRecall: recall / n,
        top1: top1 / n,
        top3: top3 / n,
        headingTop1: heading / n,
        confidentAccuracy: confident.length ? confidentRight / confident.length : null,
        expertRate: expert / n,
        avgLatencyMs: avgLatency,
        inputTokens: tokensIn,
        outputTokens: tokensOut,
      };

  console.log("\n──────── summary ────────");
  console.log(`Retrieval recall@25 ${pct(recall, n)} (${recall}/${n})`);
  if (!retrievalOnly) {
    console.log(`Top-1 accuracy      ${pct(top1, n)}   Top-3 ${pct(top3, n)}   Heading (4-digit) ${pct(heading, n)}`);
    console.log(`Confident accuracy  ${pct(confidentRight, confident.length)} on ${confident.length} lines · sent to expert ${pct(expert, n)}`);
    console.log(`Avg latency ${avgLatency} ms · tokens ${tokensIn} in / ${tokensOut} out · ${model} · ${HS_PROMPT_VERSION}`);
  }

  const outDir = path.join("out", "hs-eval");
  await mkdir(outDir, { recursive: true });
  const outFile = path.join(outDir, `${new Date().toISOString().replace(/[:.]/g, "-")}${retrievalOnly ? "-retrieval" : ""}.json`);
  await writeFile(outFile, JSON.stringify({ summary, results }, null, 2));
  console.log(`\nDetails: ${outFile}`);

  if (save) {
    const cost = costUsd(model, tokensIn, tokensOut);
    // Slices by HS chapter of the expected code: shows which product families are hard.
    const chapters = new Map<string, Result[]>();
    for (const r of results) chapters.set(r.expected.slice(0, 2), [...(chapters.get(r.expected.slice(0, 2)) ?? []), r]);
    const run = await saveEvalRun({
      kind: "HS",
      dataset: path.basename(file),
      model,
      promptVersion: HS_PROMPT_VERSION,
      source: "live",
      n,
      metrics: { ...summary, costPerLineUsd: cost != null ? cost / n : null },
      slices: [...chapters.entries()].map(([ch, rs]) => ({
        dimension: "chapter",
        value: ch,
        docs: rs.length,
        fields: rs.length,
        accuracy: rs.filter((r) => r.top[0] === r.expected).length / rs.length,
        hallucinated: 0,
      })),
      fields: [],
      failures: results
        .filter((r) => r.top[0] !== r.expected)
        .map((r) => ({
          doc: r.description,
          path: "hs6",
          field: r.retrievalRank == null ? "not retrieved" : "wrong choice",
          outcome: r.top.length ? "wrong" : "missed",
          expected: r.expected,
          got: r.top.join(", ") || null,
        })),
      inputTokens: tokensIn,
      outputTokens: tokensOut,
      costUsd: cost,
      durationMs: Date.now() - started,
      note,
    });
    console.log(`Saved eval run ${run.id} → open /evals`);
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
