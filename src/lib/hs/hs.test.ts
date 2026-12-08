import { describe, expect, it } from "vitest";
import { runRules, type HsLine } from "../validation/rules";
import type { InvoiceData } from "../schemas";
import { parseCsv } from "./csv";
import { applyGuardrails, MIN_CONFIDENCE } from "./guardrails";
import { formatHs, toTsQuery } from "./text";

const candidates = [{ code: "850760" }, { code: "850440" }, { code: "851830" }];

describe("applyGuardrails", () => {
  it("keeps codes from the retrieved candidates, best first", () => {
    const out = applyGuardrails(
      {
        suggestions: [
          { code: "8504.40", confidence: 0.3, reasoning: "charger" },
          { code: "850760", confidence: 0.92, reasoning: "lithium-ion accumulator" },
        ],
        missingInfo: null,
      },
      candidates,
    );
    expect(out.status).toBe("SUGGESTED");
    expect(out.suggestions.map((s) => s.code)).toEqual(["850760", "850440"]);
  });

  it("drops invented codes even when the model is confident", () => {
    const out = applyGuardrails(
      { suggestions: [{ code: "999999", confidence: 0.99, reasoning: "made up" }], missingInfo: null },
      candidates,
    );
    expect(out.suggestions).toEqual([]);
    expect(out.status).toBe("NEEDS_EXPERT");
    expect(out.guardrailNotes[0]).toContain("not in the retrieved candidates");
  });

  it("routes low confidence to an expert and keeps what's missing", () => {
    const out = applyGuardrails(
      {
        suggestions: [{ code: "851830", confidence: MIN_CONFIDENCE - 0.1, reasoning: "maybe" }],
        missingInfo: "Is it a headset with microphone?",
      },
      candidates,
    );
    expect(out.status).toBe("NEEDS_EXPERT");
    expect(out.missingInfo).toBe("Is it a headset with microphone?");
  });

  it("clamps confidence and removes duplicates", () => {
    const out = applyGuardrails(
      {
        suggestions: [
          { code: "850760", confidence: 1.7, reasoning: "a" },
          { code: "8507.60", confidence: 0.8, reasoning: "b" },
        ],
        missingInfo: "  ",
      },
      candidates,
    );
    expect(out.suggestions).toHaveLength(1);
    expect(out.suggestions[0].confidence).toBe(1);
    expect(out.missingInfo).toBeNull();
  });
});

describe("text helpers", () => {
  it("builds an OR full-text query, splitting numbers from units", () => {
    expect(toTsQuery("Power bank 10000mAh, Li-ion")).toBe("power | bank | mah | li | ion");
    expect(toTsQuery("!!")).toBeNull();
  });

  it("formats HS codes", () => {
    expect(formatHs("850760")).toBe("8507.60");
    expect(formatHs("8507600000")).toBe("8507.60.0000");
    expect(formatHs(null)).toBe("");
  });

  it("parses quoted CSV with commas and a BOM", () => {
    expect(parseCsv('﻿a,b\n"x, y","he said ""hi"""\n')).toEqual([
      ["a", "b"],
      ["x, y", 'he said "hi"'],
    ]);
  });
});

describe("HS rule", () => {
  const invoice = {
    lineItems: [{ description: "Power bank 10000mAh", hsCode: "8504.40", quantity: 1, unit: "PCS", unitPrice: 1, amount: 1 }],
  } as unknown as InvoiceData;
  const line = (over: Partial<HsLine>): HsLine => ({
    lineIndex: 0,
    description: "Power bank 10000mAh",
    printedCode: "850440",
    status: "SUGGESTED",
    topCode: "850760",
    topConfidence: 0.9,
    chosenCode: null,
    missingInfo: null,
    ...over,
  });
  const codes = (hsLines?: HsLine[]) => runRules({ invoice, hsLines }).map((f) => f.code);

  it("notes when the classifier hasn't run", () => {
    expect(codes(undefined)).toContain("HS_NOT_CHECKED");
  });

  it("warns when the printed code differs from the suggestion", () => {
    expect(codes([line({})])).toContain("HS_MISMATCH");
  });

  it("says nothing when they agree", () => {
    const c = codes([line({ topCode: "850440" })]);
    expect(c.filter((x) => x.startsWith("HS_"))).toEqual([]);
  });

  it("raises an error once an operator confirms a different code than printed", () => {
    expect(codes([line({ status: "OVERRIDDEN", chosenCode: "850760" })])).toContain("HS_PRINTED_WRONG");
  });

  it("warns on lines that need an expert", () => {
    expect(codes([line({ status: "NEEDS_EXPERT", topCode: null })])).toContain("HS_NEEDS_EXPERT");
  });
});
