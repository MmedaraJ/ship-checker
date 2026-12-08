/**
 * Batch-extract a folder of documents without the UI or database.
 * Use it on FATURA invoices or bol-bench PDFs to get a first look at accuracy
 * before the proper eval harness in weeks 7-8.
 *
 *   npm run extract:folder -- ./data/bol-bench BILL_OF_LADING
 *   npm run extract:folder -- ./data/fatura COMMERCIAL_INVOICE --limit 20
 *
 * Writes one JSON per input file into ./out/<folder-name>/ plus a summary.json.
 */
import "dotenv/config";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { extractDocument } from "../src/lib/extract";
import { isDocTypeKey } from "../src/lib/schemas";
import type { AllowedMimeType } from "../src/lib/storage";

const MIME: Record<string, AllowedMimeType> = {
  ".pdf": "application/pdf",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".png": "image/png",
};

async function main() {
  const [folder, type, ...rest] = process.argv.slice(2);
  const limitIdx = rest.indexOf("--limit");
  const limit = limitIdx >= 0 ? Number(rest[limitIdx + 1]) : Infinity;

  if (!folder || !type || !isDocTypeKey(type)) {
    console.error("Usage: npm run extract:folder -- <folder> <COMMERCIAL_INVOICE|PACKING_LIST|BILL_OF_LADING|PURCHASE_ORDER> [--limit N]");
    process.exit(1);
  }

  const files = (await readdir(folder))
    .filter((f) => MIME[path.extname(f).toLowerCase()])
    .sort()
    .slice(0, limit);

  const outDir = path.join("out", path.basename(path.resolve(folder)));
  await mkdir(outDir, { recursive: true });

  const summary: { file: string; ok: boolean; latencyMs: number; error?: string; warnings?: number }[] = [];

  for (const [i, file] of files.entries()) {
    const bytes = await readFile(path.join(folder, file));
    const result = await extractDocument({ bytes, mimeType: MIME[path.extname(file).toLowerCase()], type });
    await writeFile(path.join(outDir, file + ".json"), JSON.stringify(result, null, 2));
    summary.push({
      file,
      ok: result.ok,
      latencyMs: result.latencyMs,
      ...(result.ok ? { warnings: result.warnings.length } : { error: result.error }),
    });
    console.log(`[${i + 1}/${files.length}] ${result.ok ? "OK  " : "FAIL"} ${file} (${result.latencyMs} ms)`);
  }

  const ok = summary.filter((s) => s.ok).length;
  await writeFile(path.join(outDir, "summary.json"), JSON.stringify({ total: files.length, ok, runs: summary }, null, 2));
  console.log(`\n${ok}/${files.length} succeeded. Results in ${outDir}/`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
