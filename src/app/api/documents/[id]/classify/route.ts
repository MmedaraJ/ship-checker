import { NextResponse } from "next/server";
import { classifyInvoice } from "@/lib/hs/service";

// Two model calls per line, three lines at a time.
export const maxDuration = 300;

export async function POST(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  try {
    const rows = await classifyInvoice(id);
    return NextResponse.json({ lines: rows.length, failed: rows.filter((r) => r.status === "FAILED").length });
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : String(err) }, { status: 400 });
  }
}
