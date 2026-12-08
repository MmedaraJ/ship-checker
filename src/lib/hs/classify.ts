import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { applyGuardrails, type HsOutcome } from "./guardrails";
import { retrieveCandidates, type Candidate } from "./retrieve";

/**
 * HS-code suggestion for one product line, in three steps:
 *
 *  1. PLAN      Claude rewrites the product description into tariff language and guesses
 *               likely chapters. (Raw product words like "power bank" don't appear in the
 *               tariff; "lithium-ion accumulators" does.)
 *  2. RETRIEVE  Postgres full-text search over the HS 2022 nomenclature (retrieve.ts).
 *  3. CHOOSE    Claude ranks up to 3 codes, choosing ONLY from the retrieved lines, with
 *               reasoning and a confidence score.
 *
 * Guardrails in code (applyGuardrails): any code not in the retrieved list is dropped,
 * confidence is clamped, and low confidence or no valid answer routes the line to an expert
 * instead of guessing.
 */

export const HS_PROMPT_VERSION = "hs-v1";
export const HS_MODEL = process.env.HS_MODEL ?? process.env.EXTRACTION_MODEL ?? "claude-sonnet-5-5";
const CANDIDATES_SHOWN = 25;

let client: Anthropic | null = null;
const anthropic = () => (client ??= new Anthropic()); // created on first use, reads ANTHROPIC_API_KEY

// ───────────────────────────── tool schemas ─────────────────────────────

const PlanSchema = z.object({
  queries: z
    .array(z.string())
    .min(1)
    .max(5)
    .describe("2-5 short search queries in the wording of the Harmonized System tariff (materials, function, processing state)."),
  likelyChapters: z
    .array(z.string())
    .max(4)
    .describe("Up to 4 likely 2-digit HS chapters, e.g. '85' or '09'."),
});

const ChoiceSchema = z.object({
  suggestions: z
    .array(
      z.object({
        code: z.string().describe("A 6-digit code copied exactly from the candidate list."),
        confidence: z.number().describe("0 to 1. How sure you are this is the correct subheading."),
        reasoning: z
          .string()
          .describe("One or two sentences: which heading and subheading text applies and why, citing the candidate wording."),
      }),
    )
    .max(3)
    .describe("Best first. Empty if no candidate fits."),
  missingInfo: z
    .string()
    .nullable()
    .describe("Information that would settle the classification (e.g. material, use, packing size), or null."),
});

function tool(name: string, description: string, schema: z.ZodType): Anthropic.Tool {
  const json = z.toJSONSchema(schema) as Record<string, unknown>;
  delete json.$schema;
  return { name, description, input_schema: json as Anthropic.Tool.InputSchema };
}

const PLAN_SYSTEM = `You are a customs classification specialist preparing a search of the Harmonized System (HS 2022) nomenclature.
Rewrite the product into the vocabulary the tariff itself uses: material, function, processing state, form of packing.
Examples: "power bank" → "lithium-ion electric accumulators"; "earbuds" → "earphones"; "laptop" → "portable automatic data processing machines".
Always answer by calling the plan_search tool.`;

const CHOOSE_SYSTEM = `You are a customs classification specialist. Classify the product into a 6-digit HS 2022 subheading.
Rules:
- Choose ONLY codes from the candidate list you are given. Never invent or modify a code.
- Apply the General Interpretative Rules: the heading text decides first, then subheading text; prefer specific over general descriptions.
- If no candidate fits, or the description lacks information needed to decide, return low confidence and say what is missing.
- Confidence 0.9+ only when the subheading wording clearly covers the product.
Always answer by calling the choose_codes tool.`;

// ───────────────────────────── LLM calls ─────────────────────────────

async function callTool<T>(
  system: string,
  user: string,
  t: Anthropic.Tool,
  schema: z.ZodType<T>,
  model: string,
): Promise<{ data: T; inputTokens: number; outputTokens: number }> {
  const res = await anthropic().messages.create({
    model,
    max_tokens: 2000,
    system,
    tools: [t],
    tool_choice: { type: "auto" },
    messages: [{ role: "user", content: user }],
  });
  const use = res.content.find((b) => b.type === "tool_use");
  if (!use || use.type !== "tool_use") throw new Error(`Model did not call ${t.name}`);
  const parsed = schema.safeParse(use.input);
  if (!parsed.success) throw new Error(`${t.name} output invalid: ${z.prettifyError(parsed.error)}`);
  return { data: parsed.data, inputTokens: res.usage.input_tokens, outputTokens: res.usage.output_tokens };
}

export type LineInput = {
  description: string;
  /** Extra context that can change the classification: unit, unit price, country of origin. */
  context?: string;
};

export type ClassifyResult = HsOutcome & {
  queries: string[];
  likelyChapters: string[];
  candidates: Candidate[];
  model: string;
  promptVersion: string;
  inputTokens: number;
  outputTokens: number;
  latencyMs: number;
};

export async function classifyLine(line: LineInput, model = HS_MODEL): Promise<ClassifyResult> {
  const started = Date.now();
  const product = `Product: ${line.description}${line.context ? `\nContext: ${line.context}` : ""}`;

  // 1. PLAN
  const plan = await callTool(
    PLAN_SYSTEM,
    product,
    tool("plan_search", "Search plan for the tariff nomenclature.", PlanSchema),
    PlanSchema,
    model,
  );

  // 2. RETRIEVE: the original description is always searched too, in case the rewrite drifts.
  const queries = [line.description, ...plan.data.queries];
  const candidates = await retrieveCandidates(queries, { chapters: plan.data.likelyChapters, limit: CANDIDATES_SHOWN });

  let outcome: HsOutcome;
  let choiceTokens = { inputTokens: 0, outputTokens: 0 };
  if (!candidates.length) {
    outcome = { status: "NEEDS_EXPERT", suggestions: [], missingInfo: null, guardrailNotes: ["Retrieval found no tariff lines."] };
  } else {
    // 3. CHOOSE
    const list = candidates.map((c) => `${c.code} | ${c.path}`).join("\n");
    const choice = await callTool(
      CHOOSE_SYSTEM,
      `${product}\n\nCandidate HS 2022 subheadings (code | section > chapter > heading > subheading):\n${list}`,
      tool("choose_codes", "Ranked HS subheadings for the product.", ChoiceSchema),
      ChoiceSchema,
      model,
    );
    outcome = applyGuardrails(choice.data, candidates);
    choiceTokens = { inputTokens: choice.inputTokens, outputTokens: choice.outputTokens };
  }

  return {
    ...outcome,
    queries,
    likelyChapters: plan.data.likelyChapters,
    candidates,
    model,
    promptVersion: HS_PROMPT_VERSION,
    inputTokens: plan.inputTokens + choiceTokens.inputTokens,
    outputTokens: plan.outputTokens + choiceTokens.outputTokens,
    latencyMs: Date.now() - started,
  };
}
