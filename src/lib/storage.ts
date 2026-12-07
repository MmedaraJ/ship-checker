import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";

export const ALLOWED_MIME_TYPES = ["application/pdf", "image/jpeg", "image/png"] as const;
export type AllowedMimeType = (typeof ALLOWED_MIME_TYPES)[number];
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024; // 20 MB

const EXT: Record<AllowedMimeType, string> = {
  "application/pdf": ".pdf",
  "image/jpeg": ".jpg",
  "image/png": ".png",
};

export function isAllowedMimeType(t: string): t is AllowedMimeType {
  return (ALLOWED_MIME_TYPES as readonly string[]).includes(t);
}

function uploadDir() {
  return path.resolve(/*turbopackIgnore: true*/ process.env.UPLOAD_DIR ?? "./uploads");
}

/** Saves a file under its content hash, so the same file uploaded twice is stored once. */
export async function saveUpload(bytes: Buffer, mimeType: AllowedMimeType) {
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  const dir = uploadDir();
  await mkdir(dir, { recursive: true });
  const filePath = path.join(dir, sha256 + EXT[mimeType]);
  await writeFile(filePath, bytes);
  return { sha256, filePath };
}

export async function readUpload(filePath: string) {
  return readFile(filePath);
}
