import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { validateShipment } from "@/lib/validation/service";

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const shipment = await db.shipment.findUnique({ where: { id } });
  if (!shipment) return NextResponse.json({ error: "Shipment not found" }, { status: 404 });
  const run = await validateShipment(id);
  return NextResponse.json(run);
}
