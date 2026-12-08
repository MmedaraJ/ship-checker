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
  const uploadedTypes = new Set(shipment.documents.map((d) => d.type));
  const missing = REQUIRED.filter((t) => !uploadedTypes.has(t));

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

      <ReviewBar
        shipmentId={shipment.id}
        status={shipment.status}
        reviewNote={shipment.reviewNote}
        clearBlocker={validation ? clearBlocker(validation.findings) : "Run the checks first."}
      />

      <FindingsPanel
        findings={findings}
        validatedAt={validation ? validation.createdAt.toISOString().replace("T", " ").slice(0, 16) + " UTC" : null}
        locked={signedOff}
      />

      <div className="card">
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
                <ExtractButton documentId={doc.id} hasRun={!!latest} disabled={doc.status === "EXTRACTING"} />
                {latestGood && !signedOff && <CorrectionEditor documentId={doc.id} output={latestGood.output} />}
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
                }}
              />
            )}
          </div>
        );
      })}
    </>
  );
}
