import type { DocTypeKey } from "./schemas";
import { DOC_TYPE_LABELS } from "./schemas";

/**
 * Bump this whenever you change the prompt text. Every ExtractionRun stores it,
 * so the evals in weeks 7-8 can compare versions side by side.
 */
export const PROMPT_VERSION = "extract-v2";

export const SYSTEM_PROMPT = `You are a trade-document extraction engine for an import/export operations team.
You read shipping documents (commercial invoices, packing lists, bills of lading) and record their contents exactly.

Rules:
- Copy values as printed. Do not correct, translate, or "fix" numbers, names or codes.
- If a field is not printed on the document, return null. Never infer or guess a value.
- Numbers: return plain numbers without thousands separators or currency symbols (e.g. "1.234,50" in European format is 1234.5).
- Dates: convert to YYYY-MM-DD only when the date is unambiguous; otherwise return null and add a warning.
- Keep weights in the unit printed on the document.
- Put anything illegible, contradictory or ambiguous into "warnings".
- Always answer by calling the record_extraction tool.`;

export function userPrompt(type: DocTypeKey) {
  return `This document has been uploaded as a ${DOC_TYPE_LABELS[type]}. Extract its fields.
If it is clearly NOT a ${DOC_TYPE_LABELS[type].toLowerCase()}, still fill what you can and add a warning starting with "WRONG_TYPE:".`;
}
