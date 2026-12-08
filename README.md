# ShipCheck

Upload a shipment's purchase order, commercial invoice, packing list and bill of lading. Claude extracts each document into validated, structured fields. Deterministic rules check the documents against each other, a retrieval-augmented agent suggests HS tariff codes for every invoice line, and an operator reviews what they flag.

**Stack:** Next.js 16 (App Router) · TypeScript · Prisma 7 + Postgres · Anthropic SDK · zod 4 · Vitest

## Setup

```bash
cp .env.example .env          # then put your real ANTHROPIC_API_KEY in .env
npm install                   # also runs `prisma generate`
npm run db:up                 # Postgres in Docker on :5432
npx prisma migrate dev        # applies all migrations
npx prisma generate           # Prisma 7: run after every migrate
npm run tariff:load           # loads the HS 2022 nomenclature (5,612 subheadings)
npm run dev                   # http://localhost:3000
npm test                      # unit tests
```

## Test data

Test documents live in `data/`, which is not committed. To set it up:

### Full shipment sets: generated (PO, invoice, packing list, bill of lading)

```bash
pip3 install reportlab
python3 scripts/make_test_docs.py data/test-docs
```

Writes 4 fictional Vietnam/China → Nigeria shipments (16 PDFs) and `ground-truth.json`:

| Shipment | Planted problems the checks should catch |
|---|---|
| SC-TEA-01 | none (clean) |
| SC-ELEC-01 | none (clean, European number format: `1.234,56`) |
| SC-TEA-02 | packing list short by 20 units · invoice price above PO · carrier weight 100 kg over packing list |
| SC-ELEC-02 | invoiced item never ordered · invoice total off by 1,000 · different consignee on the bill of lading |

### Bills of lading: bol-bench (25 synthetic PDFs, Apache-2.0)

```bash
mkdir -p data/bol-bench && cd data/bol-bench
for i in $(seq -w 1 25); do
  curl -sLO "https://huggingface.co/datasets/sleepyheeler/bol-bench/resolve/main/bol-0$i.pdf"
done
curl -sLO "https://huggingface.co/datasets/sleepyheeler/bol-bench/resolve/main/data.jsonl"
cd ../..
```

`data.jsonl` holds the correct field values for each PDF.

### Later: FATURA (10,000 synthetic invoice images, ~690 MB)

Download from Zenodo: https://zenodo.org/records/10371464

## How it works

1. **Create a shipment** and **upload its documents** (PDF/JPG/PNG, max 20 MB), choosing the type of each.
2. **Extract.** Claude reads the file and answers through a `record_extraction` tool whose schema comes from zod. The answer is validated with zod; a mismatch counts as a failed run.
3. **Check.** After every successful extraction, the shipment's latest extractions go through the validation rules (`src/lib/validation/rules.ts`). Each problem becomes a **finding** with a severity, a plain-English message and references to the exact fields involved.
4. **Review.** The operator sees findings on the shipment page and in the **review queue** (`/review`). Each error or warning is marked **Confirm problem** or **False alarm**. A shipment can be **cleared** only when nothing is open and no error is confirmed; **rejecting** requires a note.
5. **Correct.** If the model misread a field, the operator fixes the JSON with **Correct**. The fix is stored as a new `ExtractionRun` with `source = HUMAN`, the model's original answer is kept, and the checks re-run.

6. **Classify.** On an extracted invoice, **Suggest HS codes** runs the HS agent on every line (below). The operator uses a suggestion or sets another code; the checks then compare it with the code printed on the invoice.

### HS-code suggestions (RAG)

```
product line ─► PLAN (Claude) ─► RETRIEVE (Postgres full-text) ─► CHOOSE (Claude) ─► GUARDRAILS (code) ─► operator
               tariff-language     HS 2022, 5,612 subheadings,       up to 3 codes,      only retrieved codes,
               queries + likely    searched by full path,            confidence +        low confidence →
               chapters            fused across queries (RRF)        reasoning           NEEDS_EXPERT
```

- **Why a planning step:** product words aren't tariff words. "Power bank" never appears in the HS; "lithium-ion electric accumulators" does. On the starter set, searching raw descriptions puts the right code in the top 25 for 13 of 20 products; tariff-language queries with chapter hints get 20 of 20, all in the top 5 (`npm run eval:hs -- --retrieval-only` gives the raw baseline).
- **Search over the full path:** each subheading is indexed as "Section > Chapter > Heading > Subheading", so a subheading that only says "Other" is still findable.
- **The model can't invent codes:** any code not in the retrieved list is dropped in code, however confident the model is.
- **Unsure → human:** top confidence under 0.6, or nothing retrieved, routes the line to `NEEDS_EXPERT` with what information is missing.
- **Full trace stored:** queries, retrieved candidates, suggestions, tokens and latency per line (`HsSuggestion`), so every answer can be debugged and re-evaluated.
- **Overrides are labeled data:** when the operator picks a different code, that line becomes an eval example.

**Duty rates.** The ECOWAS CET isn't published as open data, so the repo has no duty rates. To show them, export the rates for the codes you care about (e.g. from the Nigeria Customs tariff) into a CSV with `code,rate` columns and run `npm run tariff:rates -- rates.csv`. Codes are stored per HS6 subheading as a min–max range, since national 10-digit lines can differ.

**Evaluate:**

```bash
npm run eval:hs                          # full pipeline on tariff/hs-eval-starter.csv (20 labeled products)
npm run eval:hs -- --model claude-haiku-5-5
npm run eval:hs -- --file my-labels.csv  # columns: description, expected_hs6
```

Reports retrieval recall, top-1 / top-3 accuracy, heading (4-digit) accuracy, accuracy on confident answers, expert rate, latency and tokens; details go to `out/hs-eval/`. The starter labels are hand-made: grow the set with real CBP CROSS rulings (rulings.cbp.gov) at the 6-digit level, and with operator overrides.

### The checks

| Area | Rules |
|---|---|
| Completeness | missing documents, `WRONG_TYPE` warnings from the model |
| Invoice arithmetic | qty × price = amount (0.5% tolerance for rounded prices), subtotal, total |
| Incoterms | freight charged under EXW/FCA/FAS/FOB, no insurance shown under CIF/CIP |
| Packing list | item packages and weights add up to totals, net ≤ gross |
| Invoice ↔ packing list | invoice reference, per-line quantities (lines matched by description), unmatched lines |
| Packing list ↔ bill of lading | package count, gross weight (1% tolerance, any unit), volume |
| Parties | shipper and consignee agree across documents (legal suffixes ignored; "TO ORDER" consignees allowed) |
| Invoice ↔ PO | PO reference, currency, Incoterm, supplier and buyer, unit prices, over-shipping (error) vs partial shipment (info), items never ordered |
| HS codes | printed code vs suggestion (warning), printed code vs operator's confirmed code (error), lines needing an expert, missing codes |

## Evals

Two eval scripts score the pipeline against ground truth and save each run to the database; `/evals` compares them.

```bash
npm run eval:extract                                            # both datasets, live
npm run eval:extract -- --dataset bol-bench --model claude-haiku-5-5
npm run eval:extract -- --dataset bol-bench --from-dir out/bol-bench   # re-score saved outputs: free
npm run eval:extract -- --dataset test-docs --note "prompt v3"         # --no-save to skip the DB
npm run eval:hs                                                 # HS classifier (see above)
```

**Extraction scoring** (`src/lib/evals/score.ts`) compares every ground-truth field after normalisation (case and punctuation for reference numbers, `Third Party` = `THIRD_PARTY`, weights in any unit, container numbers as unordered sets, line items paired by description). Each field is **correct**, **wrong**, **missed** (left empty) or **hallucinated** (filled in when the document has nothing). Hallucinations are tracked separately because they're the most dangerous error in customs work.

Results are broken down **by document type, layout template and scan condition** (digital / scan / fax), with the weakest fields and every failure (expected vs extracted) on the run page.

**End to end, test-docs:** after extracting a shipment's four documents, the validation rules run on the *extracted* data and the result is compared with the planted problems. That gives the number an operator cares about: problems caught, problems missed, and false alarms caused by extraction mistakes.

**Production signals** on `/evals` come from real use: share of documents an operator had to correct, HS override rate, and rule false-alarm rate.

Every run stores model, prompt version, rules version, tokens, **cost** (list prices in `src/lib/evals/pricing.ts`), latency and the **git commit**, so any number can be traced back to the code that produced it.

**First results** (re-scoring week 1's bol-bench outputs, Sonnet 5.5, `extract-v2`): 95.4% of fields correct, 0 hallucinated, 14/25 documents perfect, $0.02 per document. Faxed copies were weakest (87%) with digit misreads in seal and reference numbers; dates were missed on US trucking layouts, where the prompt's "ambiguous date → null" rule fired; and the carrier name sometimes included its SCAC code.

## Where things live

| Path | What |
|---|---|
| `prisma/schema.prisma` | Shipment → Document → ExtractionRun; Shipment → ValidationRun → Finding |
| `src/lib/schemas.ts` | zod schemas for PO, invoice, packing list, bill of lading |
| `src/lib/prompts.ts` | System prompt + `PROMPT_VERSION` |
| `src/lib/extract.ts` | The Claude call, structured output, zod validation |
| `src/lib/validation/normalize.ts` | Unit conversion, company-name normalisation, line matching |
| `src/lib/validation/rules.ts` | The checks + `RULES_VERSION` |
| `src/lib/validation/service.ts` | Loads extractions, runs rules, stores findings, carries decisions forward |
| `src/app/review/page.tsx` | Review queue + rule precision |
| `src/lib/hs/classify.ts` | HS agent: plan → retrieve → choose |
| `src/lib/hs/retrieve.ts` | Full-text retrieval over the tariff + rank fusion |
| `src/lib/hs/guardrails.ts` | Code-level checks on the model's answer |
| `src/components/HsPanel.tsx` | HS suggestions, accept/override, search trace |
| `tariff/` | HS 2022 nomenclature (public domain, UN Comtrade via datasets/harmonized-system) + starter eval set |
| `scripts/load-tariff.ts` | Loads the nomenclature and optional duty rates |
| `scripts/eval-hs.ts` | HS classifier eval |
| `scripts/eval-extract.ts` | Extraction eval + planted-problem check |
| `src/lib/evals/score.ts` | Field-level scoring against ground truth |
| `src/lib/evals/pricing.ts` | Model list prices for cost tracking |
| `src/app/evals/page.tsx` | Evals dashboard |
| `scripts/extract-folder.ts` | Batch-extract a dataset folder without the UI |
| `scripts/make_test_docs.py` | Generates test shipments with planted errors |

## Batch run on a dataset

```bash
npm run extract:folder -- ./data/bol-bench BILL_OF_LADING
npm run extract:folder -- ./data/test-docs COMMERCIAL_INVOICE --limit 4
```

Results go to `./out/<folder>/`: one JSON per file, plus `summary.json`.

## Design decisions (good interview material)

- **Null, never guess.** Every field the document doesn't print is `null`. A wrong value is worse than an empty one in customs work.
- **The LLM reads; code checks.** Extraction is the only LLM step. Cross-document checks are deterministic rules: explainable, repeatable, free to run, and easy for an operator to trust.
- **Units stay as printed.** Weights come back as `{ value, unit }`; `normalize.ts` converts to kg before comparing.
- **Tolerances are explicit.** Each rule states its tolerance and why (rounded unit prices, carrier re-weighing).
- **Every finding points at fields.** `refs` lists the document, path and value behind each finding, so the operator can verify it in seconds.
- **Decisions survive re-runs.** A finding's fingerprint (rule + field values) carries the operator's decision forward when checks re-run, so the same problem is never asked about twice. New evidence resets the shipment's sign-off.
- **Corrections are labeled data.** Human fixes are stored next to the model's answer, never over it. That's the dataset for the extraction evals.
- **Rule precision is measured.** Confirmed vs false-alarm counts per rule show which rules are too noisy.
- **Retrieval before generation, with a measured gain.** The HS agent only chooses among tariff lines search found, and the eval shows how much the planning step improves recall.
- **No new infrastructure.** Retrieval is Postgres full-text search, not a vector database. Swapping in embeddings (pgvector) only changes `retrieve.ts`, and the eval shows whether it helps.
- **Evals measure what operators feel.** Field accuracy alone isn't enough: the test-docs eval re-runs the rules on extracted data, so an extraction mistake shows up as the false alarm it causes.
- **Runs are append-only.** Extraction runs and validation runs are both kept, versioned by `PROMPT_VERSION` and `RULES_VERSION`.

## Roadmap

- **Weeks 9–10:** move the pipeline into Temporal workflows; guardrails and cost tracking.
