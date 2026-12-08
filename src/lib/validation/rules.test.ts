import { describe, expect, it } from "vitest";
import type { BillOfLadingData, InvoiceData, PackingListData, PurchaseOrderData } from "../schemas";
import { compareParties, matchLines, normalizeCompanyName, toKg } from "./normalize";
import { runRules, type ShipmentDocs } from "./rules";

// A consistent tea shipment (matches scripts/make_test_docs.py SC-TEA-01).
const party = (name: string) => ({ name, address: null, country: null });

function cleanShipment(): Required<Pick<ShipmentDocs, "invoice" | "packingList" | "billOfLading" | "purchaseOrder">> {
  const invoice: InvoiceData = {
    invoiceNumber: "TNH-INV-2026-0417",
    invoiceDate: "2026-11-18",
    poNumber: "IFT-PO-0093",
    seller: party("Thai Nguyen Highland Tea JSC"),
    buyer: party("Ibom Fresh Trading Ltd"),
    currency: "USD",
    incoterm: "CIF",
    incotermPlace: "Onne Port, Nigeria",
    countryOfOrigin: "Vietnam",
    lineItems: [
      { description: "Thai Nguyen green tea, loose leaf, 500g bag", hsCode: "0902.10", quantity: 1200, unit: "BAG", unitPrice: 4.8, amount: 5760 },
      { description: "Oolong tea, vacuum packed, 250g", hsCode: "0902.30", quantity: 800, unit: "PCS", unitPrice: 6.25, amount: 5000 },
      { description: "Lotus-scented green tea gift box, 200g", hsCode: "0902.10", quantity: 300, unit: "BOX", unitPrice: 9.9, amount: 2970 },
    ],
    subtotal: 13730,
    freight: 1450,
    insurance: 85,
    total: 15265,
  };
  const packingList: PackingListData = {
    packingListNumber: "TNH-PL-2026-0417",
    date: "2026-11-18",
    invoiceNumber: "TNH-INV-2026-0417",
    shipper: party("Thai Nguyen Highland Tea JSC"),
    consignee: party("Ibom Fresh Trading Ltd"),
    items: [
      { description: "Thai Nguyen green tea, loose leaf, 500g bag", quantity: 1200, unit: "BAG", packages: 60, packageType: "CARTON", netWeight: { value: 600, unit: "KG" }, grossWeight: { value: 672, unit: "KG" } },
      { description: "Oolong tea, vacuum packed, 250g", quantity: 800, unit: "PCS", packages: 40, packageType: "CARTON", netWeight: { value: 200, unit: "KG" }, grossWeight: { value: 236, unit: "KG" } },
      { description: "Lotus-scented green tea gift box, 200g", quantity: 300, unit: "BOX", packages: 25, packageType: "CARTON", netWeight: { value: 60, unit: "KG" }, grossWeight: { value: 98.5, unit: "KG" } },
    ],
    totalPackages: 125,
    totalNetWeight: { value: 860, unit: "KG" },
    totalGrossWeight: { value: 1006.5, unit: "KG" },
    totalVolumeCbm: 6.8,
  };
  const billOfLading: BillOfLadingData = {
    blNumber: "HPHONN2611001",
    bookingNumber: null,
    shipper: party("THAI NGUYEN HIGHLAND TEA JSC"),
    consignee: party("IBOM FRESH TRADING LIMITED"),
    notifyParty: null,
    carrier: "Example Line",
    vesselName: "MV TEST",
    voyageNumber: "001W",
    portOfLoading: "Hai Phong, Vietnam",
    portOfDischarge: "Onne, Nigeria",
    placeOfDelivery: null,
    containerNumbers: ["TEST1234567"],
    sealNumbers: [],
    goodsDescription: "TEA",
    packages: 125,
    packageType: "CARTONS",
    grossWeight: { value: 1006.5, unit: "KG" },
    volumeCbm: 6.8,
    freightTerms: "PREPAID",
    onBoardDate: null,
    incoterm: null,
    dateOfIssue: null,
    placeOfIssue: null,
  };
  const purchaseOrder: PurchaseOrderData = {
    poNumber: "IFT-PO-0093",
    poDate: "2026-10-30",
    buyer: party("Ibom Fresh Trading Ltd"),
    seller: party("Thai Nguyen Highland Tea JSC"),
    currency: "USD",
    incoterm: "CIF",
    incotermPlace: "Onne",
    lineItems: [
      { description: "Thai Nguyen green tea loose leaf 500g bag", quantity: 1200, unit: "BAG", unitPrice: 4.8, amount: 5760 },
      { description: "Oolong tea vacuum packed 250g", quantity: 800, unit: "PCS", unitPrice: 6.25, amount: 5000 },
      { description: "Lotus scented green tea gift box 200g", quantity: 300, unit: "BOX", unitPrice: 9.9, amount: 2970 },
    ],
    total: 13730,
  };
  return { invoice, packingList, billOfLading, purchaseOrder };
}

const codes = (d: ShipmentDocs) => runRules(d).map((f) => f.code);

describe("normalize", () => {
  it("converts weights to kg", () => {
    expect(toKg({ value: 1000, unit: "LB" })).toBeCloseTo(453.592, 2);
    expect(toKg({ value: 1.5, unit: "MT" })).toBe(1500);
    expect(toKg(null)).toBeNull();
  });

  it("strips legal suffixes and punctuation from company names", () => {
    expect(normalizeCompanyName("SHENZHEN BRIGHTVOLT ELECTRONICS CO., LTD.")).toBe("shenzhen brightvolt electronics");
    expect(normalizeCompanyName("Ibom Fresh Trading Limited")).toBe("ibom fresh");
  });

  it("treats suffix-only differences as the same party", () => {
    expect(compareParties(party("Marina Gadgets Nigeria Ltd"), party("MARINA GADGETS NIG. LIMITED"))).toBe("same");
    expect(compareParties(party("Marina Gadgets Ltd"), party("Harbor Phones Ltd"))).toBe("different");
    expect(compareParties(party("Marina Gadgets Ltd"), { name: null, address: null, country: null })).toBe("unknown");
  });

  it("matches reordered line items by description", () => {
    const m = matchLines(
      [{ description: "USB-C charger 20W" }, { description: "Power bank 10000mAh" }],
      [{ description: "Power bank 10000 mAh Li-ion" }, { description: "USB-C fast charger 20W white" }],
    );
    expect(m.pairs).toEqual([
      expect.objectContaining({ l: 0, r: 1 }),
      expect.objectContaining({ l: 1, r: 0 }),
    ]);
    expect(m.unmatchedLeft).toEqual([]);
  });
});

describe("rules", () => {
  it("raises no errors or warnings on a consistent shipment", () => {
    const findings = runRules(cleanShipment());
    expect(findings.filter((f) => f.severity !== "INFO")).toEqual([]);
  });

  it("flags missing documents", () => {
    const { invoice } = cleanShipment();
    expect(codes({ invoice })).toEqual(expect.arrayContaining(["DOC_MISSING", "PO_MISSING"]));
  });

  it("catches invoice arithmetic errors", () => {
    const d = cleanShipment();
    d.invoice.lineItems[1].amount = 5500; // should be 5000
    d.invoice.total = 15000;
    expect(codes(d)).toEqual(expect.arrayContaining(["INV_LINE_MATH", "INV_SUBTOTAL", "INV_TOTAL"]));
  });

  it("tolerates rounded unit prices", () => {
    const d = cleanShipment();
    // 1000 × 4.80 = 4800 vs 4786 printed: a 0.3% gap from a rounded unit price is not flagged.
    d.invoice.lineItems[0] = { ...d.invoice.lineItems[0], quantity: 1000, unitPrice: 4.8, amount: 4786 };
    expect(codes(d)).not.toContain("INV_LINE_MATH");
  });

  it("catches quantity mismatches between invoice and packing list", () => {
    const d = cleanShipment();
    d.packingList.items[0].quantity = 1150;
    expect(codes(d)).toContain("INV_PL_QTY");
  });

  it("catches packing list ↔ bill of lading weight and package differences", () => {
    const d = cleanShipment();
    d.billOfLading.grossWeight = { value: 1100, unit: "KG" };
    d.billOfLading.packages = 120;
    expect(codes(d)).toEqual(expect.arrayContaining(["PL_BL_WEIGHT", "PL_BL_PACKAGES"]));
  });

  it("compares weights across units", () => {
    const d = cleanShipment();
    d.billOfLading.grossWeight = { value: 2219, unit: "LB" }; // ≈ 1006.5 kg
    expect(codes(d)).not.toContain("PL_BL_WEIGHT");
  });

  it("catches PO price changes, over-shipping and unordered items", () => {
    const d = cleanShipment();
    d.invoice.lineItems[0].unitPrice = 5.1;
    d.invoice.lineItems[0].amount = 6120;
    d.invoice.lineItems[1].quantity = 900;
    d.invoice.lineItems[1].amount = 5625;
    d.invoice.lineItems.push({ description: "Bamboo tea whisk set", hsCode: null, quantity: 10, unit: "SET", unitPrice: 12, amount: 120 });
    d.invoice.subtotal = null;
    d.invoice.total = null;
    expect(codes(d)).toEqual(expect.arrayContaining(["PO_PRICE", "PO_QTY_OVER", "PO_LINE_NOT_ORDERED"]));
  });

  it("treats a short shipment against the PO as info, not an error", () => {
    const d = cleanShipment();
    d.invoice.lineItems[2].quantity = 200;
    d.invoice.lineItems[2].amount = 1980;
    d.invoice.subtotal = 12740;
    d.invoice.total = 14275;
    d.packingList.items[2].quantity = 200;
    const f = runRules(d).find((x) => x.code === "PO_QTY_UNDER");
    expect(f?.severity).toBe("INFO");
  });

  it("catches a different consignee on the bill of lading", () => {
    const d = cleanShipment();
    d.billOfLading.consignee = party("Lagos Bulk Importers Ltd");
    expect(codes(d)).toContain("PARTY_CONSIGNEE");
  });

  it("ignores 'TO ORDER' consignees on the bill of lading", () => {
    const d = cleanShipment();
    d.billOfLading.consignee = party("TO ORDER OF ZENITH BANK PLC");
    expect(codes(d)).not.toContain("PARTY_CONSIGNEE");
  });

  it("flags freight charged under FOB", () => {
    const d = cleanShipment();
    d.invoice.incoterm = "FOB";
    d.purchaseOrder.incoterm = "FOB";
    expect(codes(d)).toContain("INV_INCOTERM_FREIGHT");
  });

  it("turns WRONG_TYPE model warnings into errors", () => {
    const d: ShipmentDocs = { ...cleanShipment(), extractionWarnings: { PACKING_LIST: ["WRONG_TYPE: this is an invoice"] } };
    expect(codes(d)).toContain("WRONG_TYPE");
  });
});
