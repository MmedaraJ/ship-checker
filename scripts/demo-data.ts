/**
 * Moves real results from your local database into the hosted demo.
 *
 *   npm run demo:export                                    # all shipments + eval runs → demo/seed.json
 *   npm run demo:export -- --shipments SC-TEA-02,SC-ELEC-02
 *   DATABASE_URL="<neon url>" npm run demo:seed -- --confirm   # REPLACES all shipment and eval data
 *
 * The seed file holds extractions, findings, HS suggestions, operator decisions and eval runs,
 * not the PDFs themselves (the demo doesn't serve files). Local file paths are stripped.
 * The tariff table is loaded separately with `npm run tariff:load`.
 */
import "dotenv/config";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { Prisma } from "../src/generated/prisma/client";
import { db } from "../src/lib/db";

const SEED_FILE = path.join("demo", "seed.json");

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
}

type Seed = {
  exportedAt: string;
  shipments: Record<string, unknown>[];
  documents: Record<string, unknown>[];
  extractionRuns: Record<string, unknown>[];
  hsSuggestions: Record<string, unknown>[];
  validationRuns: Record<string, unknown>[];
  findings: Record<string, unknown>[];
  evalRuns: Record<string, unknown>[];
};

async function exportSeed() {
  const refs = arg("shipments")?.split(",").map((s) => s.trim()).filter(Boolean);
  const shipments = await db.shipment.findMany({ where: refs ? { reference: { in: refs } } : {}, orderBy: { createdAt: "asc" } });
  if (!shipments.length) throw new Error("No shipments found to export.");
  const shipmentIds = shipments.map((s) => s.id);

  const documents = await db.document.findMany({ where: { shipmentId: { in: shipmentIds } } });
  const documentIds = documents.map((d) => d.id);
  const [extractionRuns, hsSuggestions, validationRuns, findings, evalRuns] = await Promise.all([
    db.extractionRun.findMany({ where: { documentId: { in: documentIds } } }),
    db.hsSuggestion.findMany({ where: { documentId: { in: documentIds } } }),
    db.validationRun.findMany({ where: { shipmentId: { in: shipmentIds } } }),
    db.finding.findMany({ where: { shipmentId: { in: shipmentIds } } }),
    db.evalRun.findMany({ where: process.argv.includes("--no-evals") ? { id: "-" } : {} }),
  ]);

  const seed: Seed = {
    exportedAt: new Date().toISOString(),
    shipments,
    // The demo never reads files: keep the name, drop the path on your machine.
    documents: documents.map((d) => ({ ...d, filePath: `demo/${d.sha256}` })),
    extractionRuns,
    hsSuggestions,
    validationRuns,
    findings,
    evalRuns,
  };
  await mkdir(path.dirname(SEED_FILE), { recursive: true });
  await writeFile(SEED_FILE, JSON.stringify(seed, null, 2));
  console.log(
    `Exported ${shipments.length} shipments, ${documents.length} documents, ${extractionRuns.length} extraction runs, ` +
      `${hsSuggestions.length} HS suggestions, ${findings.length} findings, ${evalRuns.length} eval runs → ${SEED_FILE}`,
  );
}

/** JSON → Prisma input: ISO strings back to Dates; null JSON columns to DbNull. */
function revive(rows: Record<string, unknown>[], jsonNullable: string[] = []) {
  return rows.map((r) =>
    Object.fromEntries(
      Object.entries(r).map(([k, v]) => {
        if (v === null && jsonNullable.includes(k)) return [k, Prisma.DbNull];
        if (typeof v === "string" && /At$/.test(k)) return [k, new Date(v)];
        return [k, v];
      }),
    ),
  );
}

async function seed() {
  if (!process.argv.includes("--confirm")) {
    throw new Error(
      `This deletes ALL shipments, documents, findings and eval runs in the database at DATABASE_URL, then loads ${SEED_FILE}.\n` +
        "Re-run with --confirm if that's what you want.",
    );
  }
  const data = JSON.parse(await readFile(SEED_FILE, "utf8")) as Seed;
  const host = (() => {
    try {
      return new URL(process.env.DATABASE_URL ?? "").host;
    } catch {
      return "(unknown)";
    }
  })();
  console.log(`Seeding ${host} from ${SEED_FILE} (exported ${data.exportedAt})…`);

  await db.$transaction(
    async (tx) => {
      // Children first, then parents.
      await tx.finding.deleteMany({});
      await tx.validationRun.deleteMany({});
      await tx.hsSuggestion.deleteMany({});
      await tx.extractionRun.deleteMany({});
      await tx.document.deleteMany({});
      await tx.shipment.deleteMany({});
      await tx.evalRun.deleteMany({});

      type Many = (args: { data: never[] }) => Promise<unknown>;
      const insert = (model: { createMany: Many }, rows: Record<string, unknown>[]) =>
        rows.length ? model.createMany({ data: rows as never[] }) : Promise.resolve();
      await insert(tx.shipment as never, revive(data.shipments));
      await insert(tx.document as never, revive(data.documents));
      await insert(tx.extractionRun as never, revive(data.extractionRuns, ["output", "guardrailFlags"]));
      await insert(tx.hsSuggestion as never, revive(data.hsSuggestions));
      await insert(tx.validationRun as never, revive(data.validationRuns));
      await insert(tx.finding as never, revive(data.findings));
      await insert(tx.evalRun as never, revive(data.evalRuns));
    },
    { timeout: 120_000 },
  );
  console.log(
    `Loaded ${data.shipments.length} shipments, ${data.documents.length} documents, ${data.findings.length} findings, ${data.evalRuns.length} eval runs.`,
  );
}

const cmd = process.argv[2];
(cmd === "seed" ? seed() : cmd === "export" ? exportSeed() : Promise.reject(new Error("Use: export | seed")))
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
