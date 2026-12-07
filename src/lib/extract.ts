import Anthropic from "@anthropic-ai/sdk";
import { z } from "zod";
import { PROMPT_VERSION, SYSTEM_PROMPT, userPrompt } from "./prompts";
import { SCHEMAS, type DocTypeKey } from "./schemas";
import type { AllowedMimeType } from "./storage";

const anthropic = new Anthropic(); // reads ANTHROPIC_API_KEY

export const DEFAULT_MODEL = process.env.EXTRACTION_MODEL ?? "claude-sonnet-5-5";

export type ExtractResult =
  | {
      ok: true;
      output: Record<string, unknown>;
      warnings: string[];
      model: string;
      promptVersion: string;
      inputTokens: number;
      outputTokens: number;
      latencyMs: number;
    }
  | {
      ok: false;
      error: string;
      raw?: unknown;
      model: string;
      promptVersion: string;
      inputTokens?: number;
      outputTokens?: number;
      latencyMs: number;
    };

function toolSchema(type: DocTypeKey): Anthropic.Tool.InputSchema {
  const json = z.toJSONSchema(SCHEMAS[type]) as Record<string, unknown>;
  delete json.$schema;
  return json as Anthropic.Tool.InputSchema;
}

function fileBlock(bytes: Buffer, mimeType: AllowedMimeType): Anthropic.ContentBlockParam {
  const data = bytes.toString("base64");
  if (mimeType === "application/pdf") {
    return { type: "document", source: { type: "base64", media_type: "application/pdf", data } };
  }
  return { type: "image", source: { type: "base64", media_type: mimeType, data } };
}

/**
 * Sends one document to Claude and forces a structured answer via a tool call.
 * The answer is then validated with zod — a schema failure counts as a failed run
 * (this is the first guardrail; more come in week 9).
 */
export async function extractDocument(params: {
  bytes: Buffer;
  mimeType: AllowedMimeType;
  type: DocTypeKey;
  model?: string;
}): Promise<ExtractResult> {
  const model = params.model ?? DEFAULT_MODEL;
  const started = Date.now();
  const base = { model, promptVersion: PROMPT_VERSION };

  try {
    const res = await anthropic.messages.create({
      model,
      max_tokens: 8000,
      system: SYSTEM_PROMPT,
      tools: [
        {
          name: "record_extraction",
          description: "Record the fields extracted from the document.",
          input_schema: toolSchema(params.type),
        },
      ],
      tool_choice: { type: "auto" },
      messages: [
        {
          role: "user",
          content: [fileBlock(params.bytes, params.mimeType), { type: "text", text: userPrompt(params.type) }],
        },
      ],
    });

    const latencyMs = Date.now() - started;
    const usage = { inputTokens: res.usage.input_tokens, outputTokens: res.usage.output_tokens };
    const toolUse = res.content.find((b) => b.type === "tool_use");

    if (!toolUse || toolUse.type !== "tool_use") {
      return { ok: false, error: "Model did not call record_extraction", ...base, ...usage, latencyMs };
    }
    if (res.stop_reason === "max_tokens") {
      return { ok: false, error: "Output truncated (max_tokens)", raw: toolUse.input, ...base, ...usage, latencyMs };
    }

    const parsed = SCHEMAS[params.type].safeParse(toolUse.input);
    if (!parsed.success) {
      return {
        ok: false,
        error: "Schema validation failed: " + z.prettifyError(parsed.error),
        raw: toolUse.input,
        ...base,
        ...usage,
        latencyMs,
      };
    }

    const { warnings, ...output } = parsed.data;
    return { ok: true, output, warnings, ...base, ...usage, latencyMs };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : String(err),
      ...base,
      latencyMs: Date.now() - started,
    };
  }
}
