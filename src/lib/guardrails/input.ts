import { GuardrailError } from "./errors";

/**
 * Input guardrails: checked before any model call, so an oversized or unexpected file never
 * costs money. Limits are env-configurable.
 */
export const MAX_PAGES = Number(process.env.MAX_PAGES ?? 15);
export const MAX_BYTES = 20 * 1024 * 1024;

/**
 * Approximate PDF page count without a PDF library: counts page objects ("/Type /Page",
 * not "/Pages"), falling back to the page tree's /Count. Good enough for a limit check.
 */
export function countPdfPages(bytes: Buffer): number | null {
  const text = bytes.toString("latin1");
  const pages = text.match(/\/Type\s*\/Page(?![a-zA-Z])/g)?.length ?? 0;
  if (pages > 0) return pages;
  const counts = [...text.matchAll(/\/Count\s+(\d+)/g)].map((m) => Number(m[1]));
  return counts.length ? Math.max(...counts) : null;
}

export function checkInput(bytes: Buffer, mimeType: string): { pages: number | null } {
  if (bytes.length === 0) throw new GuardrailError("The file is empty.", "EMPTY_FILE");
  if (bytes.length > MAX_BYTES) throw new GuardrailError("The file is larger than 20 MB.", "FILE_TOO_LARGE");
  if (mimeType !== "application/pdf") return { pages: 1 };
  if (!bytes.subarray(0, 1024).toString("latin1").includes("%PDF")) {
    throw new GuardrailError("The file says it's a PDF but isn't one.", "NOT_A_PDF");
  }
  const pages = countPdfPages(bytes);
  if (pages != null && pages > MAX_PAGES) {
    throw new GuardrailError(
      `The PDF has ${pages} pages; the limit is ${MAX_PAGES}. Split it into one file per document.`,
      "TOO_MANY_PAGES",
    );
  }
  return { pages };
}
