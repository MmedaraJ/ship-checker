import { createHash } from "node:crypto";
import type { Prisma } from "@/generated/prisma/client";
import { db } from "../db";
import type { DocTypeKey } from "../schemas";
import { currentHsSuggestions } from "../hs/current";
import type { GuardrailFlag } from "../guardrails/output";
import { RULES_VERSION, runRules, type Finding, type HsLine, type ShipmentDocs } from "./rules";

const DOC_KEY: Record<DocTypeKey, keyof Omit<ShipmentDocs, "extractionWarnings">> = {
  COMMERCIAL_INVOICE: "invoice",
  PACKING_LIST: "packingList",
  BILL_OF_LADING: "billOfLading",
  PURCHASE_ORDER: "purchaseOrder",
};

/**
 * Collects the latest successful extraction (model or human correction) of each document type.
 * If several documents of one type were uploaded, the most recently uploaded one wins.
 */
export async function loadShipmentDocs(shipmentId: string): Promise<ShipmentDocs> {
  const documents = await db.document.findMany({
    where: { shipmentId },
    orderBy: { createdAt: "desc" },
    include: {
      extractions: { where: { status: "SUCCEEDED" }, orderBy: { createdAt: "desc" }, take: 1 },
    },
  });

  const docs: ShipmentDocs = { extractionWarnings: {} };
  let invoiceDocId: string | null = null;
  for (const d of documents) {
    const run = d.extractions[0];
    const key = DOC_KEY[d.type];
    if (!run || docs[key]) continue; // keep the newest document of each type
    (docs as Record<string, unknown>)[key] = run.output;
    if (run.warnings.length) docs.extractionWarnings![d.type] = run.warnings;
    const flags = run.guardrailFlags as GuardrailFlag[] | null;
    if (flags?.length) (docs.guardrailFlags ??= {})[d.type] = flags;
    if (d.type === "COMMERCIAL_INVOICE") invoiceDocId = d.id;
  }

  if (invoiceDocId) {
    const rows = await currentHsSuggestions(invoiceDocId);
    if (rows.length) {
      docs.hsLines = rows.map((r): HsLine => {
        const top = (r.suggestions as unknown as { code: string; confidence: number }[])[0];
        return {
          lineIndex: r.lineIndex,
          description: r.lineDescription,
          printedCode: r.printedCode,
          status: r.status,
          topCode: top?.code ?? null,
          topConfidence: top?.confidence ?? null,
          chosenCode: r.chosenCode,
          missingInfo: r.missingInfo,
        };
      });
    }
  }
  return docs;
}

export function fingerprint(f: Finding): string {
  const refs = f.refs.map((r) => `${r.doc}:${r.path}=${JSON.stringify(r.value)}`).sort();
  return createHash("sha1").update(`${f.code}|${refs.join("|")}`).digest("hex").slice(0, 16);
}

/**
 * Runs the rules, stores a new ValidationRun, and carries forward operator decisions:
 * if the same problem (same fingerprint) was already confirmed or dismissed, it stays that way.
 */
export async function validateShipment(shipmentId: string) {
  const docs = await loadShipmentDocs(shipmentId);
  const findings = runRules(docs);

  const previous = await db.validationRun.findFirst({
    where: { shipmentId },
    orderBy: { createdAt: "desc" },
    include: { findings: true },
  });
  const decided = new Map(
    (previous?.findings ?? []).filter((f) => f.status !== "OPEN").map((f) => [f.fingerprint, f]),
  );

  const rows = findings.map((f) => {
    const fp = fingerprint(f);
    const prior = decided.get(fp);
    return {
      shipmentId,
      code: f.code,
      severity: f.severity,
      title: f.title,
      message: f.message,
      refs: f.refs as unknown as Prisma.InputJsonValue,
      fingerprint: fp,
      status: prior?.status ?? "OPEN",
      resolutionNote: prior?.resolutionNote ?? null,
      resolvedAt: prior?.resolvedAt ?? null,
    } as const;
  });

  const count = (s: Finding["severity"]) => findings.filter((f) => f.severity === s).length;

  const run = await db.$transaction(async (tx) => {
    const created = await tx.validationRun.create({
      data: {
        shipmentId,
        rulesVersion: RULES_VERSION,
        errorCount: count("ERROR"),
        warningCount: count("WARNING"),
        infoCount: count("INFO"),
        findings: { create: rows.map(({ shipmentId: _s, ...r }) => ({ ...r, shipment: { connect: { id: shipmentId } } })) },
      },
      include: { findings: true },
    });
    // New evidence invalidates an earlier sign-off: the operator must review again.
    await tx.shipment.update({
      where: { id: shipmentId },
      data: { status: computeStatus(created.findings), reviewNote: null, reviewedAt: null },
    });
    return created;
  });

  return run;
}

type FindingLike = { severity: string; status: string };

export function computeStatus(findings: FindingLike[]): "NEEDS_REVIEW" | "READY" {
  const open = findings.some((f) => f.status === "OPEN" && f.severity !== "INFO");
  return open ? "NEEDS_REVIEW" : "READY";
}

/** Why a shipment can't be cleared yet, or null if it can. */
export function clearBlocker(findings: FindingLike[]): string | null {
  const openCount = findings.filter((f) => f.status === "OPEN" && f.severity !== "INFO").length;
  if (openCount) return `${openCount} open error${openCount > 1 ? "s or warnings" : " or warning"} still need a decision.`;
  if (findings.some((f) => f.status === "CONFIRMED" && f.severity === "ERROR")) {
    return "There are confirmed errors. Fix the documents and re-validate, or reject the shipment.";
  }
  return null;
}

/** The findings of the latest validation run. */
export async function currentFindings(shipmentId: string) {
  const run = await db.validationRun.findFirst({
    where: { shipmentId },
    orderBy: { createdAt: "desc" },
    include: { findings: { orderBy: [{ severity: "asc" }, { createdAt: "asc" }] } },
  });
  return run;
}
