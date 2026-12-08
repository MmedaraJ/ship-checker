import { demoBlock } from "@/lib/demo";
import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { computeStatus } from "@/lib/validation/service";

const Decision = z.object({
  status: z.enum(["OPEN", "CONFIRMED", "DISMISSED"]),
  note: z.string().trim().max(1000).optional(),
});

/** Operator confirms a finding (real problem), dismisses it (false alarm), or reopens it. */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const blocked = demoBlock();
  if (blocked) return blocked;
  const { id } = await params;
  const parsed = Decision.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: z.prettifyError(parsed.error) }, { status: 400 });
  const { status, note } = parsed.data;

  const finding = await db.finding.findUnique({ where: { id } });
  if (!finding) return NextResponse.json({ error: "Finding not found" }, { status: 404 });

  // Only the latest run's findings can be decided; older runs are history.
  const latest = await db.validationRun.findFirst({
    where: { shipmentId: finding.shipmentId },
    orderBy: { createdAt: "desc" },
    select: { id: true },
  });
  if (latest?.id !== finding.validationRunId) {
    return NextResponse.json({ error: "This finding is from an older validation run. Reload the page." }, { status: 409 });
  }

  const updated = await db.finding.update({
    where: { id },
    data: {
      status,
      resolutionNote: status === "OPEN" ? null : note || null,
      resolvedAt: status === "OPEN" ? null : new Date(),
    },
  });

  // Keep the shipment status in step with the open findings, unless it's already been signed off.
  const shipment = await db.shipment.findUniqueOrThrow({ where: { id: finding.shipmentId } });
  if (shipment.status === "NEEDS_REVIEW" || shipment.status === "READY") {
    const all = await db.finding.findMany({ where: { validationRunId: finding.validationRunId } });
    await db.shipment.update({ where: { id: shipment.id }, data: { status: computeStatus(all) } });
  }

  return NextResponse.json(updated);
}
