import { demoBlock } from "@/lib/demo";
import { NextResponse } from "next/server";
import { z } from "zod";
import { db } from "@/lib/db";

const CreateShipment = z.object({
  reference: z.string().trim().min(1, "Reference is required"),
  origin: z.string().trim().optional(),
  destination: z.string().trim().optional(),
});

export async function GET() {
  const shipments = await db.shipment.findMany({
    orderBy: { createdAt: "desc" },
    include: { _count: { select: { documents: true } } },
  });
  return NextResponse.json(shipments);
}

export async function POST(req: Request) {
  const blocked = demoBlock();
  if (blocked) return blocked;
  const parsed = CreateShipment.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return NextResponse.json({ error: z.prettifyError(parsed.error) }, { status: 400 });
  }
  const { reference, origin, destination } = parsed.data;
  const shipment = await db.shipment.create({
    data: { reference, origin: origin || null, destination: destination || null },
  });
  return NextResponse.json(shipment, { status: 201 });
}
