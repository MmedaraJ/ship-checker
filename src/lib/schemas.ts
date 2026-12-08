import { z } from "zod";

/**
 * Structured output schemas, one per document type.
 * Rule for the model: anything not printed on the document is null — never guessed.
 * Units are kept as printed (KG vs LB); src/lib/validation/normalize.ts converts them,
 * because unit conversion is something code should do, not the LLM.
 */

const nullableString = z.string().nullable();
const nullableNumber = z.number().nullable();

export const Party = z.object({
  name: nullableString,
  address: nullableString,
  country: nullableString.describe("Country as printed, e.g. 'Vietnam', 'Nigeria'"),
});

export const Weight = z
  .object({
    value: z.number(),
    unit: z.enum(["KG", "LB", "MT"]),
  })
  .nullable();

const Common = {
  warnings: z
    .array(z.string())
    .describe(
      "Anything unclear, illegible, contradictory or ambiguous on the document. Empty array if none.",
    ),
};

export const CommercialInvoice = z.object({
  invoiceNumber: nullableString,
  invoiceDate: nullableString.describe("ISO date YYYY-MM-DD"),
  poNumber: nullableString.describe("Buyer's purchase order number, if printed"),
  seller: Party,
  buyer: Party,
  currency: nullableString.describe("ISO 4217 code, e.g. USD, VND, NGN"),
  incoterm: z
    .enum(["EXW", "FCA", "FAS", "FOB", "CFR", "CIF", "CPT", "CIP", "DAP", "DPU", "DDP"])
    .nullable(),
  incotermPlace: nullableString,
  countryOfOrigin: nullableString,
  lineItems: z.array(
    z.object({
      description: z.string(),
      hsCode: nullableString.describe("Only if printed on the invoice"),
      quantity: nullableNumber,
      unit: nullableString.describe("e.g. PCS, CTN, KG, SET"),
      unitPrice: nullableNumber,
      amount: nullableNumber,
    }),
  ),
  subtotal: nullableNumber,
  freight: nullableNumber,
  insurance: nullableNumber,
  total: nullableNumber,
  ...Common,
});

export const PackingList = z.object({
  packingListNumber: nullableString,
  date: nullableString.describe("ISO date YYYY-MM-DD"),
  invoiceNumber: nullableString.describe("Invoice number this packing list refers to"),
  shipper: Party,
  consignee: Party,
  items: z.array(
    z.object({
      description: z.string(),
      quantity: nullableNumber,
      unit: nullableString,
      packages: nullableNumber.describe("Number of cartons/pallets/packages"),
      packageType: nullableString.describe("e.g. CARTON, PALLET, BAG"),
      netWeight: Weight,
      grossWeight: Weight,
    }),
  ),
  totalPackages: nullableNumber,
  totalNetWeight: Weight,
  totalGrossWeight: Weight,
  totalVolumeCbm: nullableNumber,
  ...Common,
});

export const BillOfLading = z.object({
  blNumber: nullableString,
  bookingNumber: nullableString,
  shipper: Party,
  consignee: Party,
  notifyParty: Party.nullable(),
  carrier: nullableString,
  vesselName: nullableString,
  voyageNumber: nullableString,
  portOfLoading: nullableString,
  portOfDischarge: nullableString,
  placeOfDelivery: nullableString,
  containerNumbers: z.array(z.string()),
  sealNumbers: z.array(z.string()),
  packages: nullableNumber,
  packageType: nullableString,
  grossWeight: Weight,
  volumeCbm: nullableNumber,
  freightTerms: z.enum(["PREPAID", "COLLECT", "THIRD_PARTY"]).nullable(),
  onBoardDate: nullableString.describe("ISO date YYYY-MM-DD"),
  incoterm: z
    .enum(["EXW", "FCA", "FAS", "FOB", "CFR", "CIF", "CPT", "CIP", "DAP", "DPU", "DDP"])
    .nullable(),
  dateOfIssue: nullableString.describe("ISO date YYYY-MM-DD"),
  placeOfIssue: nullableString,
  goodsDescription: nullableString.describe(
    "The goods only. Leave out standard clauses like 'SAID TO CONTAIN' or 'SHIPPER'S LOAD, STOW AND COUNT'",
  ),
  ...Common,
});

/** The buyer's purchase order: what was actually agreed. The invoice is checked against it. */
export const PurchaseOrder = z.object({
  poNumber: nullableString,
  poDate: nullableString.describe("ISO date YYYY-MM-DD"),
  buyer: Party,
  seller: Party.describe("The supplier the PO is addressed to"),
  currency: nullableString.describe("ISO 4217 code, e.g. USD, VND, NGN"),
  incoterm: z
    .enum(["EXW", "FCA", "FAS", "FOB", "CFR", "CIF", "CPT", "CIP", "DAP", "DPU", "DDP"])
    .nullable(),
  incotermPlace: nullableString,
  lineItems: z.array(
    z.object({
      description: z.string(),
      quantity: nullableNumber,
      unit: nullableString,
      unitPrice: nullableNumber,
      amount: nullableNumber,
    }),
  ),
  total: nullableNumber,
  ...Common,
});

export type DocTypeKey = "COMMERCIAL_INVOICE" | "PACKING_LIST" | "BILL_OF_LADING" | "PURCHASE_ORDER";

export const SCHEMAS = {
  COMMERCIAL_INVOICE: CommercialInvoice,
  PACKING_LIST: PackingList,
  BILL_OF_LADING: BillOfLading,
  PURCHASE_ORDER: PurchaseOrder,
} as const satisfies Record<DocTypeKey, z.ZodType>;

export type ExtractionOutput<T extends DocTypeKey> = Omit<z.infer<(typeof SCHEMAS)[T]>, "warnings">;
export type InvoiceData = ExtractionOutput<"COMMERCIAL_INVOICE">;
export type PackingListData = ExtractionOutput<"PACKING_LIST">;
export type BillOfLadingData = ExtractionOutput<"BILL_OF_LADING">;
export type PurchaseOrderData = ExtractionOutput<"PURCHASE_ORDER">;
export type PartyData = z.infer<typeof Party>;
export type WeightData = z.infer<typeof Weight>;

export const DOC_TYPE_LABELS: Record<DocTypeKey, string> = {
  COMMERCIAL_INVOICE: "Commercial invoice",
  PACKING_LIST: "Packing list",
  BILL_OF_LADING: "Bill of lading",
  PURCHASE_ORDER: "Purchase order",
};

/** Output schema without the model-only `warnings` field: used to validate human corrections. */
export const CORRECTION_SCHEMAS = {
  COMMERCIAL_INVOICE: CommercialInvoice.omit({ warnings: true }),
  PACKING_LIST: PackingList.omit({ warnings: true }),
  BILL_OF_LADING: BillOfLading.omit({ warnings: true }),
  PURCHASE_ORDER: PurchaseOrder.omit({ warnings: true }),
} as const satisfies Record<DocTypeKey, z.ZodType>;

export function isDocTypeKey(v: string): v is DocTypeKey {
  return v in SCHEMAS;
}
