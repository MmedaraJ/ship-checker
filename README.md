# ShipCheck: weeks 1–2

Upload a shipment's commercial invoice, packing list and bill of lading. Claude reads each one and returns validated, structured fields.

**Stack:** Next.js 16 (App Router) · TypeScript · Prisma 7 + Postgres · Anthropic SDK · zod 4

## Setup

```bash
cp .env.example .env          # then put your real ANTHROPIC_API_KEY in .env
npm install                   # also runs `prisma generate`
npm run db:up                 # Postgres in Docker on :5432
npx prisma migrate dev --name init
npm run dev                   # http://localhost:3000
```

## Test data

Test documents live in `data/`, which is not committed. To set it up:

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

### Invoices and packing lists: generated

Fictional Vietnam/China → Nigeria shipments, each with an invoice and a packing list, plus `ground-truth.json`. Put them in `data/test-docs/`.

### Later: FATURA (10,000 synthetic invoice images, ~690 MB)

Download from Zenodo: https://zenodo.org/records/10371464

## How it works

1. **Create a shipment** on the home page. It's a container for one set of documents.
2. **Upload documents** on the shipment page (PDF/JPG/PNG, max 20 MB) and choose the type of each. Files are saved to `./uploads`, named by their SHA-256 hash.
3. **Extract.** `POST /api/documents/:id/extract` sends the file to Claude with a forced tool call (`record_extraction`). The tool's input schema is generated from the zod schema for that document type.
4. **Validate.** The model's output is parsed with zod. If it doesn't match the schema, the run counts as failed, and the raw output is still saved for debugging.
5. **Log every run** in `ExtractionRun` with model, prompt version, tokens, latency, warnings and any error. Re-running keeps the old runs. This table is what the evals in weeks 7–8 are built on.

## Where things live

| Path | What |
|---|---|
| `prisma/schema.prisma` | Shipment → Document → ExtractionRun |
| `src/lib/schemas.ts` | zod schemas for invoice, packing list, bill of lading |
| `src/lib/prompts.ts` | System prompt + `PROMPT_VERSION` (bump it whenever you change the prompt) |
| `src/lib/extract.ts` | The Claude call, structured output, zod validation |
| `src/app/api/...` | Create shipment, upload document, run extraction |
| `scripts/extract-folder.ts` | Batch-extract a dataset folder without the UI |

## Batch run on a dataset

```bash
npm run extract:folder -- ./data/bol-bench BILL_OF_LADING
npm run extract:folder -- ./data/fatura COMMERCIAL_INVOICE --limit 20
```

Results go to `./out/<folder>/`: one JSON per file, plus `summary.json`.

## Design decisions (good interview material)

- **Null, never guess.** Every field the document doesn't print is `null`, and the prompt forbids inferring values. A wrong value is worse than an empty one in customs work.
- **Units stay as printed.** Weights come back as `{ value, unit }`. Converting LB→KG is code's job (week 3), not the LLM's.
- **Warnings array.** The model reports anything illegible or contradictory instead of silently picking a value. It also flags `WRONG_TYPE:` when you upload the wrong kind of document.
- **Runs are append-only.** Comparing prompt and model versions later is a single SQL query.
- **Synchronous for now.** Extraction runs inside the request. Weeks 9–10 move it into a Temporal workflow with retries.

## Next (weeks 3–4)

Cross-document validation (invoice vs packing list vs bill of lading vs PO), unit normalisation, and the operator review queue.
