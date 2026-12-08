import { demoBlock } from "@/lib/demo";
import { NextResponse } from "next/server";
import { z } from "zod";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { checkExtraction } from "@/lib/guardrails/output";
import { CORRECTION_SCHEMAS } from "@/lib/schemas";
import { validateShipment } from "@/lib/validation/service";

const Body = z.object({
  output: z.unknown(),
  note: z.string().trim().max(1000).optional(),
});

/**
 * Operator correction of an extraction. Stored as a new ExtractionRun with source HUMAN,
 * so the model's original answer and the corrected answer both stay in the database:
 * every correction is a labeled example for the evals.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const blocked = demoBlock();
  if (blocked) return blocked;
  const { id } = await params;
  const body = Body.safeParse(await req.json().catch(() => null));
  if (!body.success) return NextResponse.json({ error: z.prettifyError(body.error) }, { status: 400 });

  const doc = await db.document.findUnique({ where: { id } });
  if (!doc) return NextResponse.json({ error: "Document not found" }, { status: 404 });

  const parsed = CORRECTION_SCHEMAS[doc.type].safeParse(body.data.output);
  if (!parsed.success) {
    return NextResponse.json({ error: "Correction doesn't match the schema:\n" + z.prettifyError(parsed.error) }, { status: 400 });
  }

  // Human corrections go through the same output guardrails: a typo in a container number is caught too.
  const flags = checkExtraction(doc.type, parsed.data as Record<string, unknown>);
  const run = await db.extractionRun.create({
    data: {
      documentId: id,
      source: "HUMAN",
      guardrailFlags: flags.length ? (flags as unknown as Prisma.InputJsonValue) : undefined,
      model: "human",
      promptVersion: "manual-correction",
      status: "SUCCEEDED",
      output: parsed.data as Prisma.InputJsonValue,
      warnings: body.data.note ? [`Operator note: ${body.data.note}`] : [],
      latencyMs: 0,
    },
  });
  await db.document.update({ where: { id }, data: { status: "EXTRACTED" } });
  await validateShipment(doc.shipmentId);

  return NextResponse.json(run, { status: 201 });
}
