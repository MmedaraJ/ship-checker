import { describe, expect, it } from "vitest";
import { bolBenchToGroundTruth, byField, comparatorFor, scoreDocument, tally } from "./score";

const outcomes = (e: Record<string, unknown>, g: Record<string, unknown> | null) =>
  Object.fromEntries(scoreDocument(e, g).map((s) => [s.path, s.outcome]));

describe("scoreDocument", () => {
  it("normalises text, codes, enums, dates and weights", () => {
    expect(
      outcomes(
        {
          vesselName: "MV Pacific Larkspur",
          blNumber: "BWCL-1508 3340",
          freightTerms: "Third Party",
          dateOfIssue: "2026-04-15",
          grossWeight: { value: 1000, unit: "KG" },
          packages: 36,
        },
        {
          vesselName: "MV PACIFIC LARKSPUR.",
          blNumber: "bwcl15083340",
          freightTerms: "THIRD_PARTY",
          dateOfIssue: "2026-04-15",
          grossWeight: { value: 2204.62, unit: "LB" },
          packages: 36,
        },
      ),
    ).toEqual({
      vesselName: "correct",
      blNumber: "correct",
      freightTerms: "correct",
      dateOfIssue: "correct",
      grossWeight: "correct",
      packages: "correct",
    });
  });

  it("separates wrong, missed and hallucinated", () => {
    expect(outcomes({ a: "x", b: "y", c: null, d: null }, { a: "z", b: null, c: "made up", d: null })).toEqual({
      a: "wrong",
      b: "missed",
      c: "hallucinated",
      d: "correct",
    });
  });

  it("compares lists of codes as unordered sets", () => {
    expect(outcomes({ containerNumbers: ["A1", "B2"] }, { containerNumbers: ["b2", "a1"] })).toEqual({ containerNumbers: "correct" });
    expect(outcomes({ containerNumbers: ["A1", "B2"] }, { containerNumbers: ["A1"] })).toEqual({ containerNumbers: "wrong" });
  });

  it("pairs line items by description and scores each field", () => {
    const scores = scoreDocument(
      {
        lineItems: [
          { description: "USB-C fast charger 20W", quantity: 3000, unitPrice: 2.35 },
          { description: "Power bank 10000mAh", quantity: 1500, unitPrice: 6.8 },
        ],
      },
      {
        lineItems: [
          { description: "Power bank 10000 mAh Li-ion", quantity: 1500, unitPrice: 6.8 },
          { description: "USB-C fast charger 20W white", quantity: 300, unitPrice: 2.35 },
        ],
      },
    );
    const by = Object.fromEntries(scores.map((s) => [s.path, s.outcome]));
    expect(by["lineItems[0].quantity"]).toBe("wrong");
    expect(by["lineItems[1].quantity"]).toBe("correct");
    expect(byField(scores).find((f) => f.field === "lineItems[].quantity")?.accuracy).toBe(0.5);
  });

  it("counts every field as missed when extraction failed", () => {
    const t = tally(scoreDocument({ a: "x", b: { name: "y" } }, null));
    expect(t).toEqual({ total: 2, correct: 0, wrong: 0, missed: 2, hallucinated: 0 });
  });
});

describe("helpers", () => {
  it("chooses comparators from field names and values", () => {
    expect(comparatorFor("invoiceNumber", "INV-1")).toBe("code");
    expect(comparatorFor("currency", "USD")).toBe("enum");
    expect(comparatorFor("invoiceDate", "2026-01-01")).toBe("date");
    expect(comparatorFor("total", 12)).toBe("number");
    expect(comparatorFor("description", "tea")).toBe("text");
  });

  it("maps bol-bench rows to our schema", () => {
    const gt = bolBenchToGroundTruth({ bol_number: "X1", shipper_name: "A", total_weight_value: 10, total_weight_unit: "LB" });
    expect(gt.blNumber).toBe("X1");
    expect(gt.shipper).toEqual({ name: "A" });
    expect(gt.grossWeight).toEqual({ value: 10, unit: "LB" });
  });
});
