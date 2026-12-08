import { demoBlock } from "@/lib/demo";
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { isDocTypeKey } from "@/lib/schemas";
import { isAllowedMimeType, MAX_UPLOAD_BYTES, saveUpload } from "@/lib/storage";

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const blocked = demoBlock();
  if (blocked) return blocked;
  const { id: shipmentId } = await params;

  const shipment = await db.shipment.findUnique({ where: { id: shipmentId } });
  if (!shipment) return NextResponse.json({ error: "Shipment not found" }, { status: 404 });

  const form = await req.formData();
  const file = form.get("file");
  const type = String(form.get("type") ?? "");

  if (!(file instanceof File)) return NextResponse.json({ error: "No file uploaded" }, { status: 400 });
  if (!isDocTypeKey(type)) return NextResponse.json({ error: "Invalid document type" }, { status: 400 });
  if (!isAllowedMimeType(file.type)) {
    return NextResponse.json({ error: "Only PDF, JPG or PNG files are accepted" }, { status: 415 });
  }
  if (file.size > MAX_UPLOAD_BYTES) {
    return NextResponse.json({ error: "File is larger than 20 MB" }, { status: 413 });
  }

  const bytes = Buffer.from(await file.arrayBuffer());
  const { sha256, filePath } = await saveUpload(bytes, file.type);

  const document = await db.document.create({
    data: {
      shipmentId,
      type,
      fileName: file.name,
      filePath,
      mimeType: file.type,
      sizeBytes: file.size,
      sha256,
    },
  });

  return NextResponse.json(document, { status: 201 });
}
