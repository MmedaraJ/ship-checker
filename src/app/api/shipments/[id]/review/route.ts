import { demoBlock } from "@/lib/demo";
import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";
import { notifyReviewed } from "@/lib/pipeline/dispatch";
import { clearBlocker, currentFindings } from "@/lib/validation/service";

const Review = z.object({
  decision: z.enum(["CLEARED", "REJECTED"]),
  note: z.string().trim().max(2000).optional(),
});

/** Final operator sign-off on a shipment. */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const blocked = demoBlock();
  if (blocked) return blocked;
  const { id } = await params;
  const parsed = Review.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: z.prettifyError(parsed.error) }, { status: 400 });
  const { decision, note } = parsed.data;

  const run = await currentFindings(id);
  if (!run) return NextResponse.json({ error: "Validate the shipment before reviewing it." }, { status: 409 });

  if (decision === "CLEARED") {
    const blocker = clearBlocker(run.findings);
    if (blocker) return NextResponse.json({ error: blocker }, { status: 409 });
  }
  if (decision === "REJECTED" && !note) {
    return NextResponse.json({ error: "Add a note explaining why the shipment is rejected." }, { status: 400 });
  }

  const shipment = await db.shipment.update({
    where: { id },
    data: { status: decision, reviewNote: note || null, reviewedAt: new Date(), reviewDueAt: null },
  });
  // Stops the review-deadline workflow (Temporal mode) so it doesn't escalate.
  await notifyReviewed(id, decision);
  return NextResponse.json(shipment);
}
