import type {
  BillOfLadingData,
  DocTypeKey,
  InvoiceData,
  PackingListData,
  PartyData,
  PurchaseOrderData,
} from "../schemas";
import { DOC_TYPE_LABELS } from "../schemas";
import type { GuardrailFlag } from "../guardrails/output";
import { approxEqual, compareParties, matchLines, normalizeRef, round, toKg } from "./normalize";

/**
 * Deterministic cross-document checks. No LLM here on purpose: these rules must be
 * explainable, repeatable and cheap, and they are what the operator signs off on.
 * Bump RULES_VERSION whenever a rule's logic or tolerance changes.
 */
// ───────────────────────────── HS codes (weeks 5–6) ─────────────────────────────

const hs6 = (code: string | null | undefined) => (code ?? "").replace(/\D/g, "").slice(0, 6);
const dotted = (code: string) => (code.length >= 6 ? `${code.slice(0, 4)}.${code.slice(4, 6)}` : code);

/**
 * Compares the HS code printed on each invoice line with the classifier's answer (or the
 * operator's decision). A wrong code on the declaration means wrong duty, so mismatches
 * are warnings for a human, not automatic corrections.
 */
const hsCodes: Rule = ({ invoice: inv, hsLines }) => {
  if (!inv || !inv.lineItems.length) return [];
  if (!hsLines) {
    return [
      {
        code: "HS_NOT_CHECKED",
        severity: "INFO",
        title: "HS codes not checked yet",
        message: "Run \"Suggest HS codes\" on the invoice to check its tariff classification.",
        refs: [{ doc: "COMMERCIAL_INVOICE", path: "lineItems", value: null }],
      },
    ];
  }
  const out: Finding[] = [];
  for (const l of hsLines) {
    const path = `lineItems[${l.lineIndex}].hsCode`;
    const printed = hs6(l.printedCode);
    const decided = l.status === "ACCEPTED" || l.status === "OVERRIDDEN" ? hs6(l.chosenCode) : "";

    if (decided) {
      if (printed && printed !== decided) {
        out.push({
          code: "HS_PRINTED_WRONG",
          severity: "ERROR",
          title: `Invoice HS code differs from the confirmed classification: "${l.description}"`,
          message: `The invoice shows ${dotted(printed)}, but the confirmed subheading is ${dotted(decided)}. Ask the supplier to correct the invoice before declaring.`,
          refs: [
            { doc: "COMMERCIAL_INVOICE", path, value: l.printedCode },
            { doc: "COMMERCIAL_INVOICE", path: `lineItems[${l.lineIndex}].hsClassification`, value: decided },
          ],
        });
      }
      continue;
    }

    if (l.status === "FAILED") {
      out.push({
        code: "HS_FAILED",
        severity: "INFO",
        title: `HS suggestion failed: "${l.description}"`,
        message: "The classifier errored on this line. Try again, or classify it manually.",
        refs: [{ doc: "COMMERCIAL_INVOICE", path, value: l.printedCode }],
      });
    } else if (l.status === "NEEDS_EXPERT") {
      out.push({
        code: "HS_NEEDS_EXPERT",
        severity: "WARNING",
        title: `HS code needs an expert: "${l.description}"`,
        message: `The classifier wasn't confident enough to suggest a code${l.missingInfo ? `. Missing: ${l.missingInfo}` : ""}.`,
        refs: [{ doc: "COMMERCIAL_INVOICE", path, value: l.printedCode }],
      });
    } else if (l.topCode && printed && printed !== hs6(l.topCode)) {
      out.push({
        code: "HS_MISMATCH",
        severity: "WARNING",
        title: `Printed HS code differs from suggestion: "${l.description}"`,
        message: `The invoice shows ${dotted(printed)}; the classifier suggests ${dotted(hs6(l.topCode))} (confidence ${Math.round((l.topConfidence ?? 0) * 100)}%). Accept one of them.`,
        refs: [
          { doc: "COMMERCIAL_INVOICE", path, value: l.printedCode },
          { doc: "COMMERCIAL_INVOICE", path: `lineItems[${l.lineIndex}].hsSuggestion`, value: hs6(l.topCode) },
        ],
      });
    } else if (!printed && l.topCode) {
      out.push({
        code: "HS_MISSING",
        severity: "INFO",
        title: `No HS code on the invoice: "${l.description}"`,
        message: `The classifier suggests ${dotted(hs6(l.topCode))}. Confirm it so it can be used in the declaration.`,
        refs: [{ doc: "COMMERCIAL_INVOICE", path, value: null }],
      });
    }
  }
  return out;
};

export const RULES_VERSION = "rules-v3";

export type Severity = "ERROR" | "WARNING" | "INFO";

export type FieldRef = { doc: DocTypeKey; path: string; value: unknown };

export type Finding = {
  code: string;
  severity: Severity;
  title: string;
  message: string;
  refs: FieldRef[];
};

export type ShipmentDocs = {
  invoice?: InvoiceData;
  packingList?: PackingListData;
  billOfLading?: BillOfLadingData;
  purchaseOrder?: PurchaseOrderData;
  /** Warnings the extraction model raised, per document. */
  extractionWarnings?: Partial<Record<DocTypeKey, string[]>>;
  /**
   * HS-code suggestions for the invoice's lines (weeks 5–6). Undefined = classifier never run;
   * an empty array = run, but the invoice has no lines.
   */
  hsLines?: HsLine[];
  /** Output guardrail flags on each document's current extraction (weeks 9–10). */
  guardrailFlags?: Partial<Record<DocTypeKey, GuardrailFlag[]>>;
};

export type HsLine = {
  lineIndex: number;
  description: string;
  printedCode: string | null;
  status: "SUGGESTED" | "NEEDS_EXPERT" | "ACCEPTED" | "OVERRIDDEN" | "FAILED";
  topCode: string | null;
  topConfidence: number | null;
  chosenCode: string | null;
  missingInfo: string | null;
};

type Rule = (d: ShipmentDocs) => Finding[];

const fmt = (n: number) => n.toLocaleString("en-US", { maximumFractionDigits: 3 });
const label = (t: DocTypeKey) => DOC_TYPE_LABELS[t];
const sum = (xs: (number | null | undefined)[]) => xs.reduce<number>((a, x) => a + (x ?? 0), 0);
const allPresent = (xs: (number | null | undefined)[]): xs is number[] => xs.every((x) => x != null);

// ───────────────────────────── completeness ─────────────────────────────

const documentsPresent: Rule = (d) => {
  const out: Finding[] = [];
  const required: [DocTypeKey, unknown][] = [
    ["COMMERCIAL_INVOICE", d.invoice],
    ["PACKING_LIST", d.packingList],
    ["BILL_OF_LADING", d.billOfLading],
  ];
  for (const [type, doc] of required) {
    if (!doc) {
      out.push({
        code: "DOC_MISSING",
        severity: "WARNING",
        title: `${label(type)} missing`,
        message: `No extracted ${label(type).toLowerCase()} for this shipment, so checks that need it were skipped.`,
        refs: [{ doc: type, path: "", value: null }],
      });
    }
  }
  if (!d.purchaseOrder) {
    out.push({
      code: "PO_MISSING",
      severity: "INFO",
      title: "No purchase order",
      message: "Upload the PO to check invoice prices and quantities against what was ordered.",
      refs: [{ doc: "PURCHASE_ORDER", path: "", value: null }],
    });
  }
  return out;
};

const wrongDocumentType: Rule = (d) => {
  const out: Finding[] = [];
  for (const [type, warnings] of Object.entries(d.extractionWarnings ?? {}) as [DocTypeKey, string[]][]) {
    const w = warnings.find((x) => x.startsWith("WRONG_TYPE"));
    if (w) {
      out.push({
        code: "WRONG_TYPE",
        severity: "ERROR",
        title: `Uploaded ${label(type).toLowerCase()} may be a different document`,
        message: w,
        refs: [{ doc: type, path: "", value: null }],
      });
    }
  }
  return out;
};

// ───────────────────────────── invoice internal ─────────────────────────────

const invoiceArithmetic: Rule = ({ invoice: inv }) => {
  if (!inv) return [];
  const out: Finding[] = [];

  inv.lineItems.forEach((li, i) => {
    if (li.quantity == null || li.unitPrice == null || li.amount == null) return;
    const expected = round(li.quantity * li.unitPrice, 2);
    // 0.5% tolerance: unit prices are often printed rounded to 2 decimals.
    if (!approxEqual(expected, li.amount, { abs: 0.01, rel: 0.005 })) {
      out.push({
        code: "INV_LINE_MATH",
        severity: "ERROR",
        title: `Invoice line ${i + 1}: quantity × price ≠ amount`,
        message: `${fmt(li.quantity)} × ${fmt(li.unitPrice)} = ${fmt(expected)}, but the line amount is ${fmt(li.amount)}.`,
        refs: [
          { doc: "COMMERCIAL_INVOICE", path: `lineItems[${i}].quantity`, value: li.quantity },
          { doc: "COMMERCIAL_INVOICE", path: `lineItems[${i}].unitPrice`, value: li.unitPrice },
          { doc: "COMMERCIAL_INVOICE", path: `lineItems[${i}].amount`, value: li.amount },
        ],
      });
    }
  });

  const amounts = inv.lineItems.map((l) => l.amount);
  const linesSum = allPresent(amounts) ? round(sum(amounts), 2) : null;

  if (linesSum != null && inv.subtotal != null && !approxEqual(linesSum, inv.subtotal, { abs: 0.01 })) {
    out.push({
      code: "INV_SUBTOTAL",
      severity: "ERROR",
      title: "Invoice subtotal doesn't match line items",
      message: `Line amounts add up to ${fmt(linesSum)}, but the subtotal says ${fmt(inv.subtotal)}.`,
      refs: [{ doc: "COMMERCIAL_INVOICE", path: "subtotal", value: inv.subtotal }],
    });
  }

  const base = inv.subtotal ?? linesSum;
  if (base != null && inv.total != null) {
    const expected = round(base + (inv.freight ?? 0) + (inv.insurance ?? 0), 2);
    if (!approxEqual(expected, inv.total, { abs: 0.01 })) {
      out.push({
        code: "INV_TOTAL",
        severity: "ERROR",
        title: "Invoice total doesn't add up",
        message: `Subtotal ${fmt(base)} + freight ${fmt(inv.freight ?? 0)} + insurance ${fmt(inv.insurance ?? 0)} = ${fmt(expected)}, but the total is ${fmt(inv.total)}.`,
        refs: [
          { doc: "COMMERCIAL_INVOICE", path: "total", value: inv.total },
          { doc: "COMMERCIAL_INVOICE", path: "freight", value: inv.freight },
          { doc: "COMMERCIAL_INVOICE", path: "insurance", value: inv.insurance },
        ],
      });
    }
  }
  return out;
};

/** Incoterms decide who pays freight/insurance; charges on the invoice should agree. */
const invoiceIncotermCosts: Rule = ({ invoice: inv }) => {
  if (!inv?.incoterm) return [];
  const out: Finding[] = [];
  const buyerPaysFreight = ["EXW", "FCA", "FAS", "FOB"].includes(inv.incoterm);
  if (buyerPaysFreight && (inv.freight ?? 0) > 0) {
    out.push({
      code: "INV_INCOTERM_FREIGHT",
      severity: "WARNING",
      title: `Freight charged under ${inv.incoterm}`,
      message: `Under ${inv.incoterm} the buyer arranges main freight, but the invoice charges ${fmt(inv.freight!)} freight. Check the terms or the charge.`,
      refs: [
        { doc: "COMMERCIAL_INVOICE", path: "incoterm", value: inv.incoterm },
        { doc: "COMMERCIAL_INVOICE", path: "freight", value: inv.freight },
      ],
    });
  }
  if (["CIF", "CIP"].includes(inv.incoterm) && inv.insurance == null) {
    out.push({
      code: "INV_INCOTERM_INSURANCE",
      severity: "INFO",
      title: `No insurance shown under ${inv.incoterm}`,
      message: `${inv.incoterm} includes insurance paid by the seller, but none is shown separately. Customs value may need it declared.`,
      refs: [{ doc: "COMMERCIAL_INVOICE", path: "insurance", value: null }],
    });
  }
  return out;
};

// ───────────────────────────── packing list internal ─────────────────────────────

const packingListTotals: Rule = ({ packingList: pl }) => {
  if (!pl) return [];
  const out: Finding[] = [];

  const pkgs = pl.items.map((i) => i.packages);
  if (allPresent(pkgs) && pl.totalPackages != null && sum(pkgs) !== pl.totalPackages) {
    out.push({
      code: "PL_TOTAL_PACKAGES",
      severity: "ERROR",
      title: "Packing list package total is wrong",
      message: `Items add up to ${fmt(sum(pkgs))} packages, but the total says ${fmt(pl.totalPackages)}.`,
      refs: [{ doc: "PACKING_LIST", path: "totalPackages", value: pl.totalPackages }],
    });
  }

  for (const kind of ["net", "gross"] as const) {
    const items = pl.items.map((i) => toKg(kind === "net" ? i.netWeight : i.grossWeight));
    const total = toKg(kind === "net" ? pl.totalNetWeight : pl.totalGrossWeight);
    if (allPresent(items) && total != null && !approxEqual(sum(items), total, { abs: 0.5, rel: 0.002 })) {
      out.push({
        code: kind === "net" ? "PL_TOTAL_NET" : "PL_TOTAL_GROSS",
        severity: "ERROR",
        title: `Packing list ${kind} weight total is wrong`,
        message: `Items add up to ${fmt(round(sum(items), 2))} kg ${kind}, but the total says ${fmt(total)} kg.`,
        refs: [
          {
            doc: "PACKING_LIST",
            path: kind === "net" ? "totalNetWeight" : "totalGrossWeight",
            value: kind === "net" ? pl.totalNetWeight : pl.totalGrossWeight,
          },
        ],
      });
    }
  }

  const tn = toKg(pl.totalNetWeight);
  const tg = toKg(pl.totalGrossWeight);
  if (tn != null && tg != null && tn > tg) {
    out.push({
      code: "PL_NET_OVER_GROSS",
      severity: "ERROR",
      title: "Net weight is greater than gross weight",
      message: `Net ${fmt(tn)} kg is more than gross ${fmt(tg)} kg. Gross includes packaging, so it can't be lower.`,
      refs: [
        { doc: "PACKING_LIST", path: "totalNetWeight", value: pl.totalNetWeight },
        { doc: "PACKING_LIST", path: "totalGrossWeight", value: pl.totalGrossWeight },
      ],
    });
  }
  return out;
};

// ───────────────────────────── cross-document ─────────────────────────────

function partyCheck(
  code: string,
  role: string,
  a: { doc: DocTypeKey; path: string; party: PartyData | null | undefined },
  b: { doc: DocTypeKey; path: string; party: PartyData | null | undefined },
): Finding[] {
  // Bills of lading are often consigned "TO ORDER" of a bank; that's normal, not a mismatch.
  if (/\bto order\b/i.test(b.party?.name ?? "") || /\bto order\b/i.test(a.party?.name ?? "")) return [];
  if (compareParties(a.party, b.party) !== "different") return [];
  return [
    {
      code,
      severity: "ERROR",
      title: `${role} differs between ${label(a.doc).toLowerCase()} and ${label(b.doc).toLowerCase()}`,
      message: `${label(a.doc)}: "${a.party?.name}". ${label(b.doc)}: "${b.party?.name}".`,
      refs: [
        { doc: a.doc, path: `${a.path}.name`, value: a.party?.name ?? null },
        { doc: b.doc, path: `${b.path}.name`, value: b.party?.name ?? null },
      ],
    },
  ];
}

const partiesConsistent: Rule = ({ invoice: inv, packingList: pl, billOfLading: bl }) => {
  const out: Finding[] = [];
  if (inv && pl) {
    out.push(...partyCheck("PARTY_SHIPPER", "Shipper", { doc: "COMMERCIAL_INVOICE", path: "seller", party: inv.seller }, { doc: "PACKING_LIST", path: "shipper", party: pl.shipper }));
    out.push(...partyCheck("PARTY_CONSIGNEE", "Consignee", { doc: "COMMERCIAL_INVOICE", path: "buyer", party: inv.buyer }, { doc: "PACKING_LIST", path: "consignee", party: pl.consignee }));
  }
  if (inv && bl) {
    out.push(...partyCheck("PARTY_SHIPPER", "Shipper", { doc: "COMMERCIAL_INVOICE", path: "seller", party: inv.seller }, { doc: "BILL_OF_LADING", path: "shipper", party: bl.shipper }));
    out.push(...partyCheck("PARTY_CONSIGNEE", "Consignee", { doc: "COMMERCIAL_INVOICE", path: "buyer", party: inv.buyer }, { doc: "BILL_OF_LADING", path: "consignee", party: bl.consignee }));
  }
  return out;
};

const invoiceVsPackingList: Rule = ({ invoice: inv, packingList: pl }) => {
  if (!inv || !pl) return [];
  const out: Finding[] = [];

  if (pl.invoiceNumber && inv.invoiceNumber && normalizeRef(pl.invoiceNumber) !== normalizeRef(inv.invoiceNumber)) {
    out.push({
      code: "INV_PL_REF",
      severity: "ERROR",
      title: "Packing list refers to a different invoice",
      message: `Packing list references invoice "${pl.invoiceNumber}", but the invoice number is "${inv.invoiceNumber}".`,
      refs: [
        { doc: "PACKING_LIST", path: "invoiceNumber", value: pl.invoiceNumber },
        { doc: "COMMERCIAL_INVOICE", path: "invoiceNumber", value: inv.invoiceNumber },
      ],
    });
  }

  const { pairs, unmatchedLeft, unmatchedRight } = matchLines(inv.lineItems, pl.items);
  for (const { l, r } of pairs) {
    const a = inv.lineItems[l];
    const b = pl.items[r];
    if (a.quantity != null && b.quantity != null && a.quantity !== b.quantity) {
      out.push({
        code: "INV_PL_QTY",
        severity: "ERROR",
        title: `Quantity differs for "${a.description}"`,
        message: `Invoice says ${fmt(a.quantity)} ${a.unit ?? ""}, packing list says ${fmt(b.quantity)} ${b.unit ?? ""}.`.replace(/ +\./g, "."),
        refs: [
          { doc: "COMMERCIAL_INVOICE", path: `lineItems[${l}].quantity`, value: a.quantity },
          { doc: "PACKING_LIST", path: `items[${r}].quantity`, value: b.quantity },
        ],
      });
    }
  }
  for (const l of unmatchedLeft) {
    out.push({
      code: "INV_LINE_NOT_PACKED",
      severity: "WARNING",
      title: "Invoice line not found on packing list",
      message: `"${inv.lineItems[l].description}" is invoiced but couldn't be matched to any packing list item.`,
      refs: [{ doc: "COMMERCIAL_INVOICE", path: `lineItems[${l}].description`, value: inv.lineItems[l].description }],
    });
  }
  for (const r of unmatchedRight) {
    out.push({
      code: "PL_ITEM_NOT_INVOICED",
      severity: "WARNING",
      title: "Packing list item not on invoice",
      message: `"${pl.items[r].description}" is packed but couldn't be matched to any invoice line.`,
      refs: [{ doc: "PACKING_LIST", path: `items[${r}].description`, value: pl.items[r].description }],
    });
  }
  return out;
};

const packingListVsBillOfLading: Rule = ({ packingList: pl, billOfLading: bl }) => {
  if (!pl || !bl) return [];
  const out: Finding[] = [];

  if (pl.totalPackages != null && bl.packages != null && pl.totalPackages !== bl.packages) {
    out.push({
      code: "PL_BL_PACKAGES",
      severity: "ERROR",
      title: "Package count differs from bill of lading",
      message: `Packing list: ${fmt(pl.totalPackages)} packages. Bill of lading: ${fmt(bl.packages)} ${bl.packageType ?? ""}.`.replace(/ +\./g, "."),
      refs: [
        { doc: "PACKING_LIST", path: "totalPackages", value: pl.totalPackages },
        { doc: "BILL_OF_LADING", path: "packages", value: bl.packages },
      ],
    });
  }

  const plKg = toKg(pl.totalGrossWeight);
  const blKg = toKg(bl.grossWeight);
  // 1% tolerance: carriers often re-weigh or round.
  if (plKg != null && blKg != null && !approxEqual(plKg, blKg, { abs: 1, rel: 0.01 })) {
    out.push({
      code: "PL_BL_WEIGHT",
      severity: "ERROR",
      title: "Gross weight differs from bill of lading",
      message: `Packing list: ${fmt(plKg)} kg. Bill of lading: ${fmt(blKg)} kg (difference ${fmt(round(Math.abs(plKg - blKg), 2))} kg).`,
      refs: [
        { doc: "PACKING_LIST", path: "totalGrossWeight", value: pl.totalGrossWeight },
        { doc: "BILL_OF_LADING", path: "grossWeight", value: bl.grossWeight },
      ],
    });
  }

  if (pl.totalVolumeCbm != null && bl.volumeCbm != null && !approxEqual(pl.totalVolumeCbm, bl.volumeCbm, { abs: 0.1, rel: 0.05 })) {
    out.push({
      code: "PL_BL_VOLUME",
      severity: "WARNING",
      title: "Volume differs from bill of lading",
      message: `Packing list: ${fmt(pl.totalVolumeCbm)} CBM. Bill of lading: ${fmt(bl.volumeCbm)} CBM.`,
      refs: [
        { doc: "PACKING_LIST", path: "totalVolumeCbm", value: pl.totalVolumeCbm },
        { doc: "BILL_OF_LADING", path: "volumeCbm", value: bl.volumeCbm },
      ],
    });
  }
  return out;
};

const invoiceVsBillOfLading: Rule = ({ invoice: inv, billOfLading: bl }) => {
  if (!inv?.incoterm || !bl?.incoterm || inv.incoterm === bl.incoterm) return [];
  return [
    {
      code: "INV_BL_INCOTERM",
      severity: "WARNING",
      title: "Incoterm differs from bill of lading",
      message: `Invoice: ${inv.incoterm}. Bill of lading: ${bl.incoterm}.`,
      refs: [
        { doc: "COMMERCIAL_INVOICE", path: "incoterm", value: inv.incoterm },
        { doc: "BILL_OF_LADING", path: "incoterm", value: bl.incoterm },
      ],
    },
  ];
};

const invoiceVsPurchaseOrder: Rule = ({ invoice: inv, purchaseOrder: po }) => {
  if (!inv || !po) return [];
  const out: Finding[] = [];

  if (!inv.poNumber) {
    out.push({
      code: "PO_REF_MISSING",
      severity: "WARNING",
      title: "Invoice doesn't reference the PO",
      message: `The PO number is ${po.poNumber ?? "unknown"}, but the invoice shows no PO number.`,
      refs: [{ doc: "COMMERCIAL_INVOICE", path: "poNumber", value: null }],
    });
  } else if (po.poNumber && normalizeRef(inv.poNumber) !== normalizeRef(po.poNumber)) {
    out.push({
      code: "PO_REF",
      severity: "ERROR",
      title: "Invoice references a different PO",
      message: `Invoice references PO "${inv.poNumber}", but this shipment's PO is "${po.poNumber}".`,
      refs: [
        { doc: "COMMERCIAL_INVOICE", path: "poNumber", value: inv.poNumber },
        { doc: "PURCHASE_ORDER", path: "poNumber", value: po.poNumber },
      ],
    });
  }

  if (inv.currency && po.currency && inv.currency.toUpperCase() !== po.currency.toUpperCase()) {
    out.push({
      code: "PO_CURRENCY",
      severity: "ERROR",
      title: "Currency differs from PO",
      message: `Invoice is in ${inv.currency}, the PO is in ${po.currency}.`,
      refs: [
        { doc: "COMMERCIAL_INVOICE", path: "currency", value: inv.currency },
        { doc: "PURCHASE_ORDER", path: "currency", value: po.currency },
      ],
    });
  }

  if (inv.incoterm && po.incoterm && inv.incoterm !== po.incoterm) {
    out.push({
      code: "PO_INCOTERM",
      severity: "WARNING",
      title: "Incoterm differs from PO",
      message: `Invoice: ${inv.incoterm}. PO: ${po.incoterm}. This changes who pays freight and insurance.`,
      refs: [
        { doc: "COMMERCIAL_INVOICE", path: "incoterm", value: inv.incoterm },
        { doc: "PURCHASE_ORDER", path: "incoterm", value: po.incoterm },
      ],
    });
  }

  out.push(
    ...partyCheck("PO_SELLER", "Supplier", { doc: "PURCHASE_ORDER", path: "seller", party: po.seller }, { doc: "COMMERCIAL_INVOICE", path: "seller", party: inv.seller }),
    ...partyCheck("PO_BUYER", "Buyer", { doc: "PURCHASE_ORDER", path: "buyer", party: po.buyer }, { doc: "COMMERCIAL_INVOICE", path: "buyer", party: inv.buyer }),
  );

  const { pairs, unmatchedLeft } = matchLines(inv.lineItems, po.lineItems);
  for (const { l, r } of pairs) {
    const a = inv.lineItems[l];
    const b = po.lineItems[r];
    if (a.unitPrice != null && b.unitPrice != null && !approxEqual(a.unitPrice, b.unitPrice, { abs: 0.001 })) {
      const pct = round(((a.unitPrice - b.unitPrice) / b.unitPrice) * 100, 1);
      out.push({
        code: "PO_PRICE",
        severity: "ERROR",
        title: `Price differs from PO for "${a.description}"`,
        message: `Invoiced at ${fmt(a.unitPrice)}, ordered at ${fmt(b.unitPrice)} (${pct > 0 ? "+" : ""}${pct}%).`,
        refs: [
          { doc: "COMMERCIAL_INVOICE", path: `lineItems[${l}].unitPrice`, value: a.unitPrice },
          { doc: "PURCHASE_ORDER", path: `lineItems[${r}].unitPrice`, value: b.unitPrice },
        ],
      });
    }
    if (a.quantity != null && b.quantity != null && a.quantity !== b.quantity) {
      const over = a.quantity > b.quantity;
      out.push({
        code: over ? "PO_QTY_OVER" : "PO_QTY_UNDER",
        // Shipping less than ordered is common (partial shipment); more than ordered is not.
        severity: over ? "ERROR" : "INFO",
        title: over ? `More invoiced than ordered: "${a.description}"` : `Partial shipment: "${a.description}"`,
        message: `Invoiced ${fmt(a.quantity)}, ordered ${fmt(b.quantity)}.`,
        refs: [
          { doc: "COMMERCIAL_INVOICE", path: `lineItems[${l}].quantity`, value: a.quantity },
          { doc: "PURCHASE_ORDER", path: `lineItems[${r}].quantity`, value: b.quantity },
        ],
      });
    }
  }
  for (const l of unmatchedLeft) {
    out.push({
      code: "PO_LINE_NOT_ORDERED",
      severity: "ERROR",
      title: "Invoiced item not on the PO",
      message: `"${inv.lineItems[l].description}" doesn't match anything on PO ${po.poNumber ?? ""}.`.replace(/ +"/g, '"').replace(/ +\./g, "."),
      refs: [{ doc: "COMMERCIAL_INVOICE", path: `lineItems[${l}].description`, value: inv.lineItems[l].description }],
    });
  }
  return out;
};

// ───────────────────────────── extraction guardrails (weeks 9–10) ─────────────────────────────

/** Surfaces output-guardrail flags (check digits, implausible values, injected text) as findings. */
const extractionGuardrails: Rule = ({ guardrailFlags }) => {
  const out: Finding[] = [];
  for (const [doc, flags] of Object.entries(guardrailFlags ?? {}) as [DocTypeKey, GuardrailFlag[]][]) {
    for (const f of flags) {
      out.push({
        code: `GUARDRAIL_${f.code}`,
        severity: f.severity,
        title: `${label(doc)}: ${f.code.replace(/_/g, " ").toLowerCase()}`,
        message: f.message,
        refs: [{ doc, path: f.path, value: f.code }],
      });
    }
  }
  return out;
};

export const RULES: { name: string; run: Rule }[] = [
  { name: "documentsPresent", run: documentsPresent },
  { name: "wrongDocumentType", run: wrongDocumentType },
  { name: "invoiceArithmetic", run: invoiceArithmetic },
  { name: "invoiceIncotermCosts", run: invoiceIncotermCosts },
  { name: "packingListTotals", run: packingListTotals },
  { name: "partiesConsistent", run: partiesConsistent },
  { name: "invoiceVsPackingList", run: invoiceVsPackingList },
  { name: "packingListVsBillOfLading", run: packingListVsBillOfLading },
  { name: "invoiceVsBillOfLading", run: invoiceVsBillOfLading },
  { name: "invoiceVsPurchaseOrder", run: invoiceVsPurchaseOrder },
  { name: "hsCodes", run: hsCodes },
  { name: "extractionGuardrails", run: extractionGuardrails },
];

const SEVERITY_ORDER: Record<Severity, number> = { ERROR: 0, WARNING: 1, INFO: 2 };

/** Runs every rule. A rule that throws becomes an ERROR finding instead of crashing validation. */
export function runRules(docs: ShipmentDocs): Finding[] {
  const findings: Finding[] = [];
  for (const rule of RULES) {
    try {
      findings.push(...rule.run(docs));
    } catch (err) {
      findings.push({
        code: "RULE_CRASHED",
        severity: "ERROR",
        title: `Check "${rule.name}" failed to run`,
        message: err instanceof Error ? err.message : String(err),
        refs: [],
      });
    }
  }
  return findings.sort((a, b) => SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity]);
}
