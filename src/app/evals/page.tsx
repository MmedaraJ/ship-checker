import Link from "next/link";
import { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { DAILY_BUDGET_USD, spendSince, startOfUtcDay } from "@/lib/guardrails/budget";

export const dynamic = "force-dynamic";

/**
 * Evals dashboard: offline eval runs (ground truth) next to production signals (operator
 * decisions), so a prompt or model change can be judged on both.
 */

type Metrics = Record<string, unknown> & {
  fieldAccuracy?: number;
  hallucinationRate?: number;
  perfectDocRate?: number;
  costPerDocUsd?: number | null;
  p50LatencyMs?: number;
  plantedRecall?: number | null;
  plantedFalseAlarms?: number | null;
  planted?: { caught: number; expected: number; falseAlarms: number } | null;
  retrievalRecall?: number;
  top1?: number;
  top3?: number;
  headingTop1?: number;
  confidentAccuracy?: number | null;
  expertRate?: number;
  avgLatencyMs?: number;
  costPerLineUsd?: number | null;
};
type Slice = { dimension: string; value: string; docs: number; fields: number; accuracy: number; hallucinated: number };
type Field = { field: string; total: number; correct: number; wrong: number; missed: number; hallucinated: number; accuracy: number };
type Failure = { doc: string; path: string; field: string; outcome: string; expected: unknown; got: unknown };

const pct = (v: number | null | undefined, dp = 0) => (v == null ? "—" : `${(v * 100).toFixed(dp)}%`);
const usd = (v: number | null | undefined) => (v == null ? "—" : v < 0.01 ? `$${v.toFixed(4)}` : `$${v.toFixed(3)}`);
const secs = (ms: number | null | undefined) => (ms == null ? "—" : `${(ms / 1000).toFixed(1)}s`);
const date = (d: Date) => d.toISOString().slice(0, 16).replace("T", " ");
const show = (v: unknown) => (v == null ? "∅" : typeof v === "object" ? JSON.stringify(v) : String(v));

/** Magnitude bar: one hue, value labelled in text, tooltip on hover. */
function Bar({ value, label, title }: { value: number | null | undefined; label?: string; title?: string }) {
  if (value == null) return <span className="muted">—</span>;
  return (
    <span className="metric-bar" title={title ?? label ?? pct(value, 1)}>
      <span className="track">
        <span className="fill" style={{ width: `${Math.max(0, Math.min(1, value)) * 100}%` }} />
      </span>
      <span className="value">{label ?? pct(value, 1)}</span>
    </span>
  );
}

/** Latest run per (dataset, model, prompt version): the "current standing" of each configuration. */
function latestPerConfig<T extends { dataset: string; model: string; promptVersion: string }>(runs: T[]): T[] {
  const seen = new Set<string>();
  return runs.filter((r) => {
    const k = `${r.dataset}|${r.model}|${r.promptVersion}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

async function productionSignals() {
  // Extraction: share of documents whose current answer is an operator correction.
  const docs = await db.document.findMany({
    select: { type: true, extractions: { where: { status: "SUCCEEDED" }, orderBy: { createdAt: "desc" }, take: 1, select: { source: true } } },
  });
  const byType = new Map<string, { docs: number; corrected: number }>();
  for (const d of docs) {
    const latest = d.extractions[0];
    if (!latest) continue;
    const e = byType.get(d.type) ?? { docs: 0, corrected: 0 };
    e.docs++;
    if (latest.source === "HUMAN") e.corrected++;
    byType.set(d.type, e);
  }

  // HS: of the lines an operator decided, how often did they pick something other than the top suggestion?
  const hs = await db.hsSuggestion.groupBy({ by: ["status"], _count: { _all: true } });
  const hsCount = (s: string) => hs.find((h) => h.status === s)?._count._all ?? 0;
  const hsDecided = hsCount("ACCEPTED") + hsCount("OVERRIDDEN");

  // Rules: of decided findings (latest run per shipment), how many were false alarms?
  const latestRunIds = (
    await db.validationRun.findMany({ distinct: ["shipmentId"], orderBy: [{ shipmentId: "asc" }, { createdAt: "desc" }], select: { id: true } })
  ).map((r) => r.id);
  const findings = await db.finding.groupBy({
    by: ["status"],
    where: { validationRunId: { in: latestRunIds }, status: { in: ["CONFIRMED", "DISMISSED"] } },
    _count: { _all: true },
  });
  const confirmed = findings.find((f) => f.status === "CONFIRMED")?._count._all ?? 0;
  const dismissed = findings.find((f) => f.status === "DISMISSED")?._count._all ?? 0;

  // Spend and guardrails (weeks 9–10).
  const now = new Date();
  const [today, week] = await Promise.all([spendSince(startOfUtcDay(now)), spendSince(new Date(+now - 7 * 864e5))]);
  const shipmentCount = await db.shipment.count({ where: { documents: { some: { extractions: { some: { costUsd: { not: null } } } } } } });
  const allTime = await spendSince(new Date(0));
  const flaggedRuns = await db.extractionRun.findMany({
    where: { createdAt: { gte: new Date(+now - 30 * 864e5) }, NOT: { guardrailFlags: { equals: Prisma.DbNull } } },
    select: { guardrailFlags: true },
  });
  const flagCounts = new Map<string, number>();
  for (const r of flaggedRuns) for (const f of (r.guardrailFlags as { code: string }[] | null) ?? []) flagCounts.set(f.code, (flagCounts.get(f.code) ?? 0) + 1);

  return {
    spend: { today, week, perShipment: shipmentCount ? allTime / shipmentCount : null, dayLimit: DAILY_BUDGET_USD },
    guardrails: [...flagCounts.entries()].sort((a, b) => b[1] - a[1]),
    extraction: [...byType.entries()].map(([type, v]) => ({ type, ...v, rate: v.docs ? v.corrected / v.docs : 0 })),
    hs: { decided: hsDecided, overridden: hsCount("OVERRIDDEN"), expert: hsCount("NEEDS_EXPERT"), rate: hsDecided ? hsCount("OVERRIDDEN") / hsDecided : null },
    rules: { decided: confirmed + dismissed, dismissed, rate: confirmed + dismissed ? dismissed / (confirmed + dismissed) : null },
  };
}

export default async function EvalsPage({ searchParams }: { searchParams: Promise<{ run?: string }> }) {
  const { run: runId } = await searchParams;
  const runs = await db.evalRun.findMany({
    orderBy: { createdAt: "desc" },
    take: 200,
    select: {
      id: true, kind: true, dataset: true, model: true, promptVersion: true, rulesVersion: true, source: true,
      n: true, metrics: true, costUsd: true, gitCommit: true, note: true, createdAt: true,
    },
  });
  const extraction = latestPerConfig(runs.filter((r) => r.kind === "EXTRACTION"));
  const hs = latestPerConfig(runs.filter((r) => r.kind === "HS"));
  const signals = await productionSignals();
  const selected = runId ? await db.evalRun.findUnique({ where: { id: runId } }) : null;

  return (
    <>
      <h1>Evals</h1>
      <p className="muted" style={{ marginTop: -8 }}>
        Offline runs score the pipeline against ground truth (<code>npm run eval:extract</code>, <code>npm run eval:hs</code>).
        Production signals come from operator decisions in the app.
      </p>

      <div className="card">
        <h2>Extraction: latest run per model and prompt</h2>
        {extraction.length === 0 ? (
          <p className="muted">No runs yet. Try <code>npm run eval:extract -- --dataset bol-bench --from-dir out/bol-bench</code> (free: re-scores saved outputs).</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Dataset</th>
                  <th>Model · prompt</th>
                  <th>Docs</th>
                  <th>Field accuracy</th>
                  <th title="Fields where the document shows nothing but the model filled in a value">Hallucinated</th>
                  <th title="Planted problems the rules caught on the extracted documents">Planted caught</th>
                  <th>Cost / doc</th>
                  <th>p50</th>
                  <th>Run</th>
                </tr>
              </thead>
              <tbody>
                {extraction.map((r) => {
                  const m = r.metrics as Metrics;
                  return (
                    <tr key={r.id}>
                      <td>{r.dataset}</td>
                      <td className="nowrap">
                        {r.model}
                        <div className="muted">{r.promptVersion}{r.source !== "live" ? " · re-scored" : ""}</div>
                      </td>
                      <td>{r.n}</td>
                      <td><Bar value={m.fieldAccuracy} /></td>
                      <td>{pct(m.hallucinationRate, 1)}</td>
                      <td>
                        {m.planted ? `${m.planted.caught}/${m.planted.expected}` : "—"}
                        {m.planted && m.planted.falseAlarms > 0 && <div className="muted">{m.planted.falseAlarms} false alarm{m.planted.falseAlarms > 1 ? "s" : ""}</div>}
                      </td>
                      <td>{usd(m.costPerDocUsd)}</td>
                      <td>{secs(m.p50LatencyMs)}</td>
                      <td><Link href={`/evals?run=${r.id}`}>{date(r.createdAt)}</Link></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="card">
        <h2>HS classification: latest run per model and prompt</h2>
        {hs.length === 0 ? (
          <p className="muted">No runs yet. Run <code>npm run eval:hs</code>.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Dataset</th>
                  <th>Model · prompt</th>
                  <th>Lines</th>
                  <th title="Right code among the tariff lines shown to the model">Retrieval recall</th>
                  <th>Top-1</th>
                  <th>Top-3</th>
                  <th title="Accuracy on lines not sent to an expert">Confident acc.</th>
                  <th>Sent to expert</th>
                  <th>Cost / line</th>
                  <th>Run</th>
                </tr>
              </thead>
              <tbody>
                {hs.map((r) => {
                  const m = r.metrics as Metrics;
                  return (
                    <tr key={r.id}>
                      <td>{r.dataset}</td>
                      <td className="nowrap">
                        {r.model}
                        <div className="muted">{r.promptVersion}</div>
                      </td>
                      <td>{r.n}</td>
                      <td><Bar value={m.retrievalRecall} /></td>
                      <td><Bar value={m.top1} /></td>
                      <td>{pct(m.top3)}</td>
                      <td>{pct(m.confidentAccuracy)}</td>
                      <td>{pct(m.expertRate)}</td>
                      <td>{usd(m.costPerLineUsd)}</td>
                      <td><Link href={`/evals?run=${r.id}`}>{date(r.createdAt)}</Link></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <div className="card">
        <h2>Production signals</h2>
        <div className="grid3">
          <div>
            <h3>Extraction corrections</h3>
            {signals.extraction.length === 0 ? (
              <p className="muted">No extracted documents yet.</p>
            ) : (
              <table>
                <tbody>
                  {signals.extraction.map((e) => (
                    <tr key={e.type}>
                      <td>{e.type.replace(/_/g, " ").toLowerCase()}</td>
                      <td><Bar value={e.rate} label={`${e.corrected}/${e.docs}`} title={`${pct(e.rate)} of documents needed an operator correction`} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <p className="muted">Share of documents whose current data is an operator correction.</p>
          </div>
          <div>
            <h3>HS overrides</h3>
            <p className="stat">{pct(signals.hs.rate)}</p>
            <p className="muted">
              {signals.hs.overridden} of {signals.hs.decided} decided lines used a different code than the top suggestion ·{" "}
              {signals.hs.expert} waiting for an expert.
            </p>
          </div>
          <div>
            <h3>Rule false alarms</h3>
            <p className="stat">{pct(signals.rules.rate)}</p>
            <p className="muted">
              {signals.rules.dismissed} of {signals.rules.decided} decided findings were dismissed. Per rule: <Link href="/review">review queue</Link>.
            </p>
          </div>
        </div>
      </div>

      <div className="card">
        <h2>Spend and guardrails</h2>
        <div className="grid3">
          <div>
            <h3>Model spend</h3>
            <p className="stat">{usd(signals.spend.today)}</p>
            <p className="muted">
              today (UTC) of {usd(signals.spend.dayLimit)} daily budget · {usd(signals.spend.week)} last 7 days ·{" "}
              {usd(signals.spend.perShipment)} per shipment on average. Evals not included.
            </p>
          </div>
          <div className="span2">
            <h3>Guardrail flags, last 30 days</h3>
            {signals.guardrails.length === 0 ? (
              <p className="muted">None raised.</p>
            ) : (
              <table>
                <tbody>
                  {signals.guardrails.map(([code, n]) => (
                    <tr key={code}>
                      <td><code>{code}</code></td>
                      <td>{n}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>

      {selected && <RunDetail run={selected} />}

      <div className="card">
        <h2>All runs</h2>
        {runs.length === 0 ? (
          <p className="muted">No eval runs yet.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>When</th>
                  <th>Kind</th>
                  <th>Dataset</th>
                  <th>Model · prompt</th>
                  <th>n</th>
                  <th>Headline</th>
                  <th>Cost</th>
                  <th>Commit</th>
                  <th>Note</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((r) => {
                  const m = r.metrics as Metrics;
                  return (
                    <tr key={r.id} className={r.id === runId ? "selected-row" : ""}>
                      <td><Link href={`/evals?run=${r.id}`}>{date(r.createdAt)}</Link></td>
                      <td>{r.kind}</td>
                      <td>{r.dataset}</td>
                      <td className="nowrap">{r.model}<div className="muted">{r.promptVersion}</div></td>
                      <td>{r.n}</td>
                      <td>{r.kind === "HS" ? `top-1 ${pct(m.top1)}` : `fields ${pct(m.fieldAccuracy, 1)}`}</td>
                      <td>{usd(r.costUsd)}</td>
                      <td><code>{r.gitCommit ?? "—"}</code></td>
                      <td className="muted">{r.note ?? (r.source !== "live" ? r.source : "")}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}

function RunDetail({
  run,
}: {
  run: { id: string; kind: string; dataset: string; model: string; promptVersion: string; metrics: unknown; slices: unknown; fields: unknown; failures: unknown; n: number; costUsd: number | null; note: string | null; createdAt: Date };
}) {
  const m = run.metrics as Metrics;
  const slices = (run.slices as Slice[]) ?? [];
  const fields = (run.fields as Field[]) ?? [];
  const failures = (run.failures as Failure[]) ?? [];
  const dims = [...new Set(slices.map((s) => s.dimension))];
  const planted = m.planted as { perShipment?: { shipment: string; expected: string[]; caught: string[]; missed: string[]; falseAlarms: string[] }[] } | null;

  const tiles =
    run.kind === "HS"
      ? [
          ["Top-1", pct(m.top1)],
          ["Top-3", pct(m.top3)],
          ["Retrieval recall", pct(m.retrievalRecall)],
          ["Sent to expert", pct(m.expertRate)],
          ["Avg latency", secs(m.avgLatencyMs)],
          ["Cost", usd(run.costUsd)],
        ]
      : [
          ["Field accuracy", pct(m.fieldAccuracy, 1)],
          ["Perfect documents", pct(m.perfectDocRate)],
          ["Hallucinated", pct(m.hallucinationRate, 1)],
          ["Planted caught", m.planted ? `${m.planted.caught}/${m.planted.expected}` : "—"],
          ["p50 latency", secs(m.p50LatencyMs)],
          ["Cost", usd(run.costUsd)],
        ];

  return (
    <div className="card">
      <div className="row" style={{ justifyContent: "space-between" }}>
        <h2 style={{ margin: 0 }}>
          Run detail <span className="muted">{run.kind} · {run.dataset} · {run.model} · {run.promptVersion} · {date(run.createdAt)}</span>
        </h2>
        <Link href="/evals">Close</Link>
      </div>
      {run.note && <p className="muted">{run.note}</p>}

      <div className="tiles">
        {tiles.map(([label, value]) => (
          <div key={label} className="tile">
            <div className="muted">{label}</div>
            <div className="stat">{value}</div>
          </div>
        ))}
      </div>

      {dims.length > 0 && (
        <div className="grid3" style={{ marginTop: 16 }}>
          {dims.map((dim) => (
            <div key={dim}>
              <h3>By {dim === "docType" ? "document type" : dim}</h3>
              <table>
                <tbody>
                  {slices
                    .filter((s) => s.dimension === dim)
                    .sort((a, b) => a.accuracy - b.accuracy)
                    .map((s) => (
                      <tr key={s.value}>
                        <td>{s.value.replace(/_/g, " ").toLowerCase()} <span className="muted">({s.docs})</span></td>
                        <td><Bar value={s.accuracy} /></td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          ))}
        </div>
      )}

      {planted?.perShipment && (
        <>
          <h3 style={{ marginTop: 16 }}>Planted problems, end to end</h3>
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>Shipment</th><th>Planted</th><th>Caught</th><th>Missed</th><th>False alarms</th></tr>
              </thead>
              <tbody>
                {planted.perShipment.map((p) => (
                  <tr key={p.shipment}>
                    <td>{p.shipment}</td>
                    <td>{p.expected.join(", ") || "none (clean)"}</td>
                    <td>{p.caught.join(", ") || "—"}</td>
                    <td className={p.missed.length ? "error" : ""}>{p.missed.join(", ") || "—"}</td>
                    <td className={p.falseAlarms.length ? "warn-text" : ""}>{p.falseAlarms.join(", ") || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {fields.length > 0 && (
        <>
          <h3 style={{ marginTop: 16 }}>Fields, weakest first</h3>
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>Field</th><th>Accuracy</th><th>Wrong</th><th>Missed</th><th>Hallucinated</th><th>Scored</th></tr>
              </thead>
              <tbody>
                {fields.slice(0, 25).map((f) => (
                  <tr key={f.field}>
                    <td><code>{f.field}</code></td>
                    <td><Bar value={f.accuracy} /></td>
                    <td>{f.wrong || ""}</td>
                    <td>{f.missed || ""}</td>
                    <td className={f.hallucinated ? "error" : ""}>{f.hallucinated || ""}</td>
                    <td className="muted">{f.total}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}

      {failures.length > 0 && (
        <>
          <h3 style={{ marginTop: 16 }}>Failures {failures.length > 100 && <span className="muted">(first 100 of {failures.length})</span>}</h3>
          <div className="table-wrap">
            <table>
              <thead>
                <tr><th>Document</th><th>Field</th><th>Outcome</th><th>Expected</th><th>Got</th></tr>
              </thead>
              <tbody>
                {failures.slice(0, 100).map((f, i) => (
                  <tr key={i}>
                    <td>{f.doc}</td>
                    <td><code>{f.path}</code>{run.kind === "HS" && <div className="muted">{f.field}</div>}</td>
                    <td><span className={`badge outcome-${f.outcome}`}>{f.outcome}</span></td>
                    <td>{show(f.expected)}</td>
                    <td>{show(f.got)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
