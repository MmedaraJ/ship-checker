/**
 * Loads the HS 2022 nomenclature into the TariffLine table, and optionally ECOWAS CET duty rates.
 *
 *   npm run tariff:load                         # HS 2022 chapters, headings, subheadings
 *   npm run tariff:rates -- path/to/rates.csv   # optional: CET duty rates
 *
 * Rates CSV format (header required): code,rate
 *   code: 6–10 digit national tariff code (dots/spaces allowed), e.g. 8507.60.00.00
 *   rate: duty percentage, e.g. 20
 * Several national lines can share one HS6 subheading with different rates, so each
 * subheading stores the min and max rate of its lines.
 */
import "dotenv/config";
import { readFileSync } from "node:fs";
import path from "node:path";
import { db } from "../src/lib/db";
import { parseCsv } from "../src/lib/hs/csv";

function toObjects(rows: string[][]): Record<string, string>[] {
  const [header, ...rest] = rows;
  const keys = header.map((h) => h.trim().toLowerCase());
  return rest.map((r) => Object.fromEntries(keys.map((k, i) => [k, (r[i] ?? "").trim()])));
}

async function loadNomenclature() {
  const dir = path.resolve("tariff");
  const lines = toObjects(parseCsv(readFileSync(path.join(dir, "hs-2022.csv"), "utf8")));
  const sections = new Map(
    toObjects(parseCsv(readFileSync(path.join(dir, "hs-sections.csv"), "utf8"))).map((s) => [s.section, s.name]),
  );

  const byCode = new Map(lines.map((l) => [l.hscode, l]));
  const rows = lines
    .filter((l) => ["2", "4", "6"].includes(l.level))
    // Chapter 99 in the UN data is a statistical placeholder ("commodities not specified"), not HS.
    .filter((l) => !l.hscode.startsWith("99"))
    .map((l) => {
      // Build "section > chapter > heading > subheading" so a subheading like
      // "Other" still carries the meaning of its parents for search.
      const chain: string[] = [];
      let cur: Record<string, string> | undefined = l;
      while (cur) {
        chain.unshift(cur.description);
        cur = cur.parent && cur.parent !== "TOTAL" ? byCode.get(cur.parent) : undefined;
      }
      const sectionName = sections.get(l.section);
      return {
        code: l.hscode,
        level: Number(l.level),
        parentCode: l.parent && l.parent !== "TOTAL" ? l.parent : null,
        section: l.section || null,
        description: l.description,
        searchText: [sectionName, ...chain].filter(Boolean).join(" > "),
      };
    });

  // Keep any duty rates already imported.
  const existingRates = await db.tariffLine.findMany({
    where: { dutySource: { not: null } },
    select: { code: true, dutyRateMin: true, dutyRateMax: true, dutySource: true },
  });
  const rateByCode = new Map(existingRates.map((r) => [r.code, r]));

  await db.$transaction(async (tx) => {
    await tx.tariffLine.deleteMany({});
    for (let i = 0; i < rows.length; i += 1000) {
      await tx.tariffLine.createMany({
        data: rows.slice(i, i + 1000).map((r) => {
          const rate = rateByCode.get(r.code);
          return { ...r, dutyRateMin: rate?.dutyRateMin ?? null, dutyRateMax: rate?.dutyRateMax ?? null, dutySource: rate?.dutySource ?? null };
        }),
      });
    }
  }, { timeout: 120_000 });

  const counts = rows.reduce<Record<number, number>>((a, r) => ((a[r.level] = (a[r.level] ?? 0) + 1), a), {});
  console.log(`Loaded ${rows.length} tariff lines: ${counts[2]} chapters, ${counts[4]} headings, ${counts[6]} subheadings.`);
}

async function loadRates(file: string) {
  const rows = toObjects(parseCsv(readFileSync(file, "utf8")));
  if (!rows.length || !("code" in rows[0]) || !("rate" in rows[0])) {
    throw new Error("Rates CSV needs a header with 'code' and 'rate' columns.");
  }
  const byHs6 = new Map<string, number[]>();
  let skipped = 0;
  for (const r of rows) {
    const digits = r.code.replace(/\D/g, "");
    const rate = Number(r.rate.replace("%", ""));
    if (digits.length < 6 || !Number.isFinite(rate)) {
      skipped++;
      continue;
    }
    const hs6 = digits.slice(0, 6);
    byHs6.set(hs6, [...(byHs6.get(hs6) ?? []), rate]);
  }
  const source = `${path.basename(file)} (imported ${new Date().toISOString().slice(0, 10)})`;
  let updated = 0;
  for (const [code, rates] of byHs6) {
    const res = await db.tariffLine.updateMany({
      where: { code, level: 6 },
      data: { dutyRateMin: Math.min(...rates), dutyRateMax: Math.max(...rates), dutySource: source },
    });
    updated += res.count;
  }
  console.log(`Updated duty rates on ${updated} subheadings (${byHs6.size - updated} codes not found, ${skipped} rows skipped).`);
}

async function main() {
  const [cmd, file] = process.argv.slice(2);
  if (cmd === "rates") {
    if (!file) throw new Error("Usage: npm run tariff:rates -- path/to/rates.csv");
    await loadRates(file);
  } else {
    await loadNomenclature();
  }
}

main()
  .catch((err) => {
    console.error(err);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());
