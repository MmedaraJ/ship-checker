import { execSync } from "node:child_process";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "../db";

/** Short commit hash, with "-dirty" if there are uncommitted changes, so every eval is reproducible. */
export function gitCommit(): string | null {
  try {
    const hash = execSync("git rev-parse --short HEAD", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
    const dirty = execSync("git status --porcelain", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
    return dirty ? `${hash}-dirty` : hash;
  } catch {
    return null;
  }
}

export type EvalRunInput = {
  kind: "EXTRACTION" | "HS";
  dataset: string;
  model: string;
  promptVersion: string;
  rulesVersion?: string | null;
  source: string;
  n: number;
  metrics: Record<string, unknown>;
  slices: unknown;
  fields: unknown;
  failures: unknown;
  inputTokens: number;
  outputTokens: number;
  costUsd: number | null;
  durationMs: number;
  note?: string | null;
};

export async function saveEvalRun(run: EvalRunInput) {
  const json = (v: unknown) => v as Prisma.InputJsonValue;
  return db.evalRun.create({
    data: {
      ...run,
      rulesVersion: run.rulesVersion ?? null,
      note: run.note ?? null,
      metrics: json(run.metrics),
      slices: json(run.slices),
      fields: json(run.fields),
      failures: json(run.failures),
      gitCommit: gitCommit(),
    },
  });
}
