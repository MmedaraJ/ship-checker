import { demoBlock } from "@/lib/demo";
import { NextResponse } from "next/server";
import { z } from "zod";
import { decideHs, HttpError } from "@/lib/hs/service";

const Decision = z.object({
  code: z.string().trim().min(6, "Enter a 6-digit HS code"),
  note: z.string().trim().max(1000).optional(),
});

/** Operator accepts a suggested code or overrides it with another valid HS 2022 subheading. */
export async function PATCH(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const blocked = demoBlock();
  if (blocked) return blocked;
  const { id } = await params;
  const parsed = Decision.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return NextResponse.json({ error: z.prettifyError(parsed.error) }, { status: 400 });
  try {
    return NextResponse.json(await decideHs(id, parsed.data));
  } catch (err) {
    if (err instanceof HttpError) return NextResponse.json({ error: err.message }, { status: err.status });
    throw err;
  }
}
