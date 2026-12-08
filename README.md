# ShipCheck

AI document checks for cross-border shipments. Upload a shipment's purchase order, commercial invoice, packing list and bill of lading. ShipCheck then:

1. **Extracts** every field with Claude.
2. **Checks** the documents against each other with plain rules (prices vs the PO, quantities, weights, parties, totals).
3. **Suggests HS tariff codes.** It searches the HS 2022 tariff first, so Claude can only pick codes that exist.
4. **Sends anything flagged to a person** in a review queue.

It runs as a durable Temporal workflow, with guardrails, cost limits and evals.

**[Live demo](DEMO_URL)** (read-only, real results)

**Stack:** TypeScript · Next.js · Postgres + Prisma · Temporal · Claude API · Vitest

![Checks catching planted problems on a shipment](docs/screenshots/findings.png)

## Results

| | |
|---|---|
| Field extraction, 16 generated shipment documents | **100%** correct, 0 invented values |
| Field extraction, [bol-bench](https://huggingface.co/datasets/sleepyheeler/bol-bench) (25 bills of lading: digital, scanned, faxed) | **95.4%** correct, 0 invented values |
| Planted problems caught end to end | **6/6**, 0 false alarms |
| HS codes, 20 hand-labeled products | **20/20** correct |
| Cost | about **$0.02** per document |

The test documents are generated and the HS set is small, so these numbers show the pipeline works and how it's measured. They are not production accuracy.

| HS code suggestions | Evals dashboard |
|---|---|
| ![HS suggestions](docs/screenshots/hs-codes.png) | ![Evals](docs/screenshots/evals.png) |

## Run it yourself

You need Node 22+, Docker, Python 3 and an [Anthropic API key](https://console.anthropic.com).

```bash
git clone <this repo> && cd ShipCheck
cp .env.example .env                 # add your ANTHROPIC_API_KEY
npm install
npm run db:up                        # Postgres in Docker
npx prisma migrate dev && npx prisma generate
npm run tariff:load                  # HS 2022 tariff
npm run dev                          # http://localhost:3000
```

**Try it with sample documents:**

```bash
pip3 install reportlab
python3 scripts/make_test_docs.py data/test-docs
```

This makes 4 shipments (16 PDFs) in `data/test-docs`. Create a shipment in the app and upload one set:

- `SC-TEA-01` and `SC-ELEC-01` are clean.
- `SC-TEA-02` and `SC-ELEC-02` each have 3 planted problems for the checks to catch.

**Optional: run the pipeline on Temporal** (in place of running it inside the request):

```bash
brew install temporal
temporal server start-dev            # UI at http://localhost:8233
npm run worker                       # in a second terminal
PIPELINE_MODE=temporal npm run dev   # in a third
```

**Tests and evals:**

```bash
npm test                             # unit tests
npm run test:temporal                # workflow tests
npm run eval:extract -- --dataset test-docs   # extraction accuracy (results at /evals)
npm run eval:hs                      # HS code accuracy
```
