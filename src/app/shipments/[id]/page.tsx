import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { DOC_TYPE_LABELS, type DocTypeKey } from "@/lib/schemas";
import { clearBlocker, currentFindings } from "@/lib/validation/service";
import { UploadForm } from "@/components/UploadForm";
import { ExtractButton } from "@/components/ExtractButton";
import { ExtractionView } from "@/components/ExtractionView";
import { CorrectionEditor } from "@/components/CorrectionEditor";
import { FindingsPanel, type FindingView } from "@/components/FindingsPanel";
import { ReviewBar } from "@/components/ReviewBar";
import { HsPanel, type HsLineView, type TariffInfo } from "@/components/HsPanel";
import { currentHsSuggestions } from "@/lib/hs/current";
import { AutoRefresh } from "@/components/AutoRefresh";
import { shipmentSpend, SHIPMENT_BUDGET_USD } from "@/lib/guardrails/budget";
import { pipelineMode } from "@/lib/pipeline/dispatch";
import { isDemo } from "@/lib/demo";

export const dynamic = "force-dynamic";

const REQUIRED: DocTypeKey[] = ["COMMERCIAL_INVOICE", "PACKING_LIST", "BILL_OF_LADING", "PURCHASE_ORDER"];

export default async function ShipmentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const shipment = await db.shipment.findUnique({
    where: { id },
    include: {
      documents: {
        orderBy: { createdAt: "asc" },
        include: { extractions: { orderBy: { createdAt: "desc" }, take: 10 } },
      },
    },
  });
  if (!shipment) notFound();

  const validation = await currentFindings(id);
  const findings = (validation?.findings ?? []) as unknown as FindingView[];
  const signedOff = shipment.status === "CLEARED" || shipment.status === "REJECTED";
  const readOnly = isDemo();
  const locked = signedOff || readOnly;
  const uploadedTypes = new Set(shipment.documents.map((d) => d.type));
  const missing = REQUIRED.filter((t) => !uploadedTypes.has(t));

  // HS suggestions for each invoice, plus tariff text and duty for every code shown.
  const hsByDoc = new Map<string, HsLineView[]>();
  for (const d of shipment.documents.filter((x) => x.type === "COMMERCIAL_INVOICE")) {
    const rows = await currentHsSuggestions(d.id);
    hsByDoc.set(
      d.id,
      rows.map((r) => {
        const q = (r.queries ?? {}) as { queries?: string[]; guardrailNotes?: string[] };
        return {
          id: r.id,
          lineIndex: r.lineIndex,
          lineDescription: r.lineDescription,
          printedCode: r.printedCode,
          status: r.status,
          suggestions: r.suggestions as unknown as HsLineView["suggestions"],
          queries: q.queries ?? [],
          candidateCount: Array.isArray(r.candidates) ? r.candidates.length : 0,
          guardrailNotes: q.guardrailNotes ?? [],
          missingInfo: r.missingInfo,
          error: r.error,
          chosenCode: r.chosenCode,
          decisionNote: r.decisionNote,
        };
      }),
    );
  }
  const codes = [...hsByDoc.values()].flatMap((ls) =>
    ls.flatMap((l) => [...l.suggestions.map((s) => s.code), l.chosenCode ?? "", (l.printedCode ?? "").slice(0, 6)]),
  );
  const tariffRows = codes.length
    ? await db.tariffLine.findMany({ where: { code: { in: [...new Set(codes.filter(Boolean))] } } })
    : [];
  const tariff: TariffInfo = Object.fromEntries(
    tariffRows.map((t) => [
      t.code,
      {
        description: t.description,
        duty:
          t.dutyRateMin == null
            ? null
            : t.dutyRateMin === t.dutyRateMax
              ? `${t.dutyRateMin}%`
              : `${t.dutyRateMin}–${t.dutyRateMax}%`,
      },
    ]),
  );
  const tariffLoaded = (await db.tariffLine.count({ where: { level: 6 } })) > 0;
  const spent = await shipmentSpend(id);
  const processing = shipment.documents.some((d) => ["QUEUED", "EXTRACTING", "CLASSIFYING"].includes(d.status));
  const mode = pipelineMode();

  return (
    <>
      <p className="muted">
        <Link href="/">← All shipments</Link> · <Link href="/review">Review queue</Link>
      </p>
      <h1>
        {shipment.reference}{" "}
        <span className="muted">
          {shipment.origin ?? "?"} → {shipment.destination ?? "?"}
        </span>
      </h1>
      <p className="muted shipment-meta">
        Model spend ${spent.toFixed(3)}{readOnly ? "" : ` of $${SHIPMENT_BUDGET_USD.toFixed(2)} budget · pipeline: ${mode}`}
        {shipment.reviewDueAt && !shipment.escalatedAt && <> · review due {shipment.reviewDueAt.toISOString().slice(0, 16).replace("T", " ")} UTC</>}
        {shipment.escalatedAt && <span className="badge escalated"> Escalated: review deadline missed</span>}{" "}
        <AutoRefresh active={processing} />
      </p>

      <ReviewBar
        shipmentId={shipment.id}
        status={shipment.status}
        reviewNote={shipment.reviewNote}
        clearBlocker={validation ? clearBlocker(validation.findings) : "Run the checks first."}
        readOnly={readOnly}
      />

      <FindingsPanel
        findings={findings}
        validatedAt={validation ? validation.createdAt.toISOString().replace("T", " ").slice(0, 16) + " UTC" : null}
        locked={locked}
      />

      <div className="card" hidden={readOnly}>
        <h2>Upload a document</h2>
        <UploadForm shipmentId={shipment.id} />
        {missing.length > 0 && (
          <p className="muted" style={{ marginBottom: 0 }}>
            Still missing: {missing.map((t) => DOC_TYPE_LABELS[t]).join(", ")}
          </p>
        )}
      </div>

      {shipment.documents.map((doc) => {
        const latest = doc.extractions[0];
        const latestGood = doc.extractions.find((r) => r.status === "SUCCEEDED");
        return (
          <div className="card" key={doc.id}>
            <div className="row" style={{ justifyContent: "space-between" }}>
              <div>
                <h2 style={{ marginBottom: 2 }}>{DOC_TYPE_LABELS[doc.type]}</h2>
                <span className="muted">
                  {doc.fileName} · {(doc.sizeBytes / 1024).toFixed(0)} KB
                </span>
              </div>
              <div className="row">
                <span className={`badge ${doc.status}`}>{doc.status}</span>
                {!readOnly && <ExtractButton documentId={doc.id} hasRun={!!latest} disabled={["QUEUED", "EXTRACTING", "CLASSIFYING"].includes(doc.status)} />}
                {latestGood && !locked && <CorrectionEditor documentId={doc.id} output={latestGood.output} />}
              </div>
            </div>
            {latest && (
              <ExtractionView
                run={{
                  source: latest.source,
                  status: latest.status,
                  model: latest.model,
                  promptVersion: latest.promptVersion,
                  output: latest.output,
                  warnings: latest.warnings,
                  error: latest.error,
                  latencyMs: latest.latencyMs,
                  inputTokens: latest.inputTokens,
                  outputTokens: latest.outputTokens,
                  costUsd: latest.costUsd,
                  guardrailFlags: latest.guardrailFlags as never,
                }}
              />
            )}
            {doc.type === "COMMERCIAL_INVOICE" && latestGood && (
              <HsPanel
                documentId={doc.id}
                lines={hsByDoc.get(doc.id) ?? []}
                tariff={tariff}
                locked={locked}
                tariffLoaded={tariffLoaded}
              />
            )}
          </div>
        );
      })}
    </>
  );
}
