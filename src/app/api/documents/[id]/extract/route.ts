import { NextResponse } from "next/server";
import { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { extractDocument } from "@/lib/extract";
import { isAllowedMimeType, readUpload } from "@/lib/storage";
import { validateShipment } from "@/lib/validation/service";

// Extraction runs synchronously for now; it moves into a Temporal workflow in weeks 9-10.
export const maxDuration = 120;

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;

  const doc = await db.document.findUnique({ where: { id } });
  if (!doc) return NextResponse.json({ error: "Document not found" }, { status: 404 });
  if (!isAllowedMimeType(doc.mimeType)) {
    return NextResponse.json({ error: "Unsupported file type" }, { status: 415 });
  }
  if (doc.status === "EXTRACTING") {
    return NextResponse.json({ error: "Extraction already running" }, { status: 409 });
  }

  await db.document.update({ where: { id }, data: { status: "EXTRACTING" } });

  let bytes: Buffer;
  try {
    bytes = await readUpload(doc.filePath);
  } catch {
    await db.document.update({ where: { id }, data: { status: "FAILED" } });
    return NextResponse.json({ error: "Stored file could not be read" }, { status: 500 });
  }
  const result = await extractDocument({ bytes, mimeType: doc.mimeType, type: doc.type });

  const run = await db.extractionRun.create({
    data: {
      documentId: id,
      model: result.model,
      promptVersion: result.promptVersion,
      status: result.ok ? "SUCCEEDED" : "FAILED",
      output: result.ok
        ? (result.output as Prisma.InputJsonValue)
        : result.raw !== undefined
          ? (result.raw as Prisma.InputJsonValue)
          : Prisma.JsonNull,
      warnings: result.ok ? result.warnings : [],
      error: result.ok ? null : result.error,
      inputTokens: result.inputTokens ?? null,
      outputTokens: result.outputTokens ?? null,
      latencyMs: result.latencyMs,
    },
  });

  await db.document.update({
    where: { id },
    data: { status: result.ok ? "EXTRACTED" : "FAILED" },
  });

  // New data → re-run the cross-document checks for the whole shipment.
  if (result.ok) await validateShipment(doc.shipmentId);

  return NextResponse.json(run, { status: result.ok ? 200 : 502 });
}
