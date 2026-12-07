import Link from "next/link";
import { notFound } from "next/navigation";
import { db } from "@/lib/db";
import { DOC_TYPE_LABELS } from "@/lib/schemas";
import { UploadForm } from "@/components/UploadForm";
import { ExtractButton } from "@/components/ExtractButton";
import { ExtractionView } from "@/components/ExtractionView";

export const dynamic = "force-dynamic";

export default async function ShipmentPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const shipment = await db.shipment.findUnique({
    where: { id },
    include: {
      documents: {
        orderBy: { createdAt: "asc" },
        include: { extractions: { orderBy: { createdAt: "desc" }, take: 1 } },
      },
    },
  });
  if (!shipment) notFound();

  return (
    <>
      <p className="muted">
        <Link href="/">← All shipments</Link>
      </p>
      <h1>
        {shipment.reference}{" "}
        <span className="muted">
          {shipment.origin ?? "?"} → {shipment.destination ?? "?"}
        </span>
      </h1>

      <div className="card">
        <h2>Upload a document</h2>
        <UploadForm shipmentId={shipment.id} />
      </div>

      {shipment.documents.length === 0 && (
        <p className="muted">No documents yet. Upload the invoice, packing list and bill of lading.</p>
      )}

      {shipment.documents.map((doc) => {
        const latest = doc.extractions[0];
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
              </div>
            </div>
            {latest && (
              <ExtractionView
                run={{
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
