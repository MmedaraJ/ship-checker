import type { Candidate } from "./retrieve";

/** Below this top confidence the line goes to NEEDS_EXPERT instead of being suggested. */
export const MIN_CONFIDENCE = 0.6;

export type RawChoice = {
  suggestions: { code: string; confidence: number; reasoning: string }[];
  missingInfo: string | null;
};

export type Suggestion = { code: string; confidence: number; reasoning: string };

export type HsOutcome = {
  status: "SUGGESTED" | "NEEDS_EXPERT";
  suggestions: Suggestion[];
  missingInfo: string | null;
  guardrailNotes: string[];
};

/**
 * Code-level guardrails on the model's answer. The model can only choose from what retrieval
 * found: any other code is dropped, however confident the model is. Low confidence or no valid
 * answer routes the line to a human expert instead of guessing.
 */
export function applyGuardrails(raw: RawChoice, candidates: Pick<Candidate, "code">[]): HsOutcome {
  const allowed = new Set(candidates.map((c) => c.code));
  const notes: string[] = [];
  const seen = new Set<string>();
  const suggestions: Suggestion[] = [];

  for (const s of raw.suggestions) {
    const code = s.code.replace(/\D/g, "").slice(0, 6);
    if (!allowed.has(code)) {
      notes.push(`Dropped ${s.code}: not in the retrieved candidates.`);
      continue;
    }
    if (seen.has(code)) continue;
    seen.add(code);
    suggestions.push({ code, confidence: Math.min(1, Math.max(0, s.confidence)), reasoning: s.reasoning.trim() });
  }
  suggestions.sort((a, b) => b.confidence - a.confidence);

  const top = suggestions[0]?.confidence ?? 0;
  if (!suggestions.length) notes.push("No valid suggestion: needs an expert.");
  else if (top < MIN_CONFIDENCE) notes.push(`Top confidence ${top.toFixed(2)} is below ${MIN_CONFIDENCE}: needs an expert.`);

  return {
    status: suggestions.length && top >= MIN_CONFIDENCE ? "SUGGESTED" : "NEEDS_EXPERT",
    suggestions,
    missingInfo: raw.missingInfo?.trim() || null,
    guardrailNotes: notes,
  };
}
