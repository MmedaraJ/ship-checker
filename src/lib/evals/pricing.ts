/**
 * Claude API list prices in USD per million tokens, used to put a cost on eval runs.
 * Source: https://platform.claude.com/docs/en/about-claude/pricing (checked 2026-12-08).
 * Base rates only: no batch discount or prompt caching. Haiku 5.5's rate is for prompts up
 * to 100K tokens, which covers every call in this project.
 *
 * Prices change: override without editing code via
 *   MODEL_PRICES_JSON='{"claude-sonnet-5-5":{"input":2,"output":10}}'
 */
const DEFAULT_PRICES: Record<string, { input: number; output: number }> = {
  "claude-fable-5-2": { input: 8, output: 40 },
  "claude-opus-5-5": { input: 4, output: 20 },
  "claude-sonnet-5-5": { input: 2, output: 10 },
  "claude-haiku-5-5": { input: 0.1, output: 0.5 },
};

function prices(): Record<string, { input: number; output: number }> {
  try {
    return { ...DEFAULT_PRICES, ...(process.env.MODEL_PRICES_JSON ? JSON.parse(process.env.MODEL_PRICES_JSON) : {}) };
  } catch {
    return DEFAULT_PRICES;
  }
}

/** Cost in USD, or null for a model with no known price (e.g. a dated snapshot id: add it above). */
export function costUsd(model: string, inputTokens: number, outputTokens: number): number | null {
  const table = prices();
  const key = Object.keys(table).find((k) => model === k || model.startsWith(k));
  if (!key) return null;
  const p = table[key];
  return (inputTokens * p.input + outputTokens * p.output) / 1_000_000;
}
