import { demoBlock } from "@/lib/demo";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { pipelineErrorResponse, runPipeline } from "@/lib/pipeline/dispatch";
import type { Step } from "@/temporal/shared";

// Inline mode runs the model call inside this request; Temporal mode returns at once.
export const maxDuration = 300;

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const blocked = demoBlock();
  if (blocked) return blocked;
  const { id } = await params;

  const doc = await db.document.findUnique({ where: { id } });
  if (!doc) return NextResponse.json({ error: "Document not found" }, { status: 404 });
  if (["QUEUED", "EXTRACTING", "CLASSIFYING"].includes(doc.status)) {
    return NextResponse.json({ error: "This document is already being processed." }, { status: 409 });
  }

  // Optionally suggest HS codes straight after extracting an invoice.
  const autoClassify = process.env.AUTO_CLASSIFY_HS === "true" && doc.type === "COMMERCIAL_INVOICE";
  const steps: Step[] = ["extract", ...(autoClassify ? (["classify"] as Step[]) : []), "validate"];

  try {
    const result = await runPipeline(id, steps);
    return NextResponse.json(result, { status: result.mode === "temporal" ? 202 : 200 });
  } catch (err) {
    const { status, error } = pipelineErrorResponse(err);
    return NextResponse.json({ error }, { status });
  }
}
