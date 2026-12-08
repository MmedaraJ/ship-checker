# ShipCheck

Upload a shipment's purchase order, commercial invoice, packing list and bill of lading. Claude extracts each document into validated, structured fields. Deterministic rules then check the documents against each other, and an operator reviews what they flag.

**Stack:** Next.js 16 (App Router) · TypeScript · Prisma 7 + Postgres · Anthropic SDK · zod 4 · Vitest

## Setup

```bash
cp .env.example .env          # then put your real ANTHROPIC_API_KEY in .env
npm install                   # also runs `prisma generate`
npm run db:up                 # Postgres in Docker on :5432
npx prisma migrate dev        # applies all migrations
npm run dev                   # http://localhost:3000
npm test                      # validation rule unit tests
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
- **Runs are append-only.** Extraction runs and validation runs are both kept, versioned by `PROMPT_VERSION` and `RULES_VERSION`.

## Roadmap

- **Weeks 5–6:** HS-code suggestion with RAG over the ECOWAS Common External Tariff.
- **Weeks 7–8:** eval harness: extraction accuracy against ground truth, model comparison dashboard.
- **Weeks 9–10:** move the pipeline into Temporal workflows; guardrails and cost tracking.
