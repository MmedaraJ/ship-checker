"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

type Status = "NEW" | "NEEDS_REVIEW" | "READY" | "CLEARED" | "REJECTED";

const STATUS_TEXT: Record<Status, string> = {
  NEW: "Not validated yet. Extract the documents to run the checks.",
  NEEDS_REVIEW: "Open findings need a decision before this shipment can be cleared.",
  READY: "All findings decided. Ready for sign-off.",
  CLEARED: "Cleared by operator.",
  REJECTED: "Rejected by operator.",
};

export function ReviewBar({
  shipmentId,
  status,
  reviewNote,
  clearBlocker,
  readOnly = false,
}: {
  shipmentId: string;
  status: Status;
  reviewNote: string | null;
  clearBlocker: string | null;
  readOnly?: boolean;
}) {
  const router = useRouter();
  const [note, setNote] = useState("");
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function post(url: string, body?: unknown, label = "working") {
    setPending(label);
    setError(null);
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: body ? JSON.stringify(body) : undefined,
    });
    setPending(null);
    if (!res.ok) setError((await res.json().catch(() => ({}))).error ?? "Request failed");
    else setNote("");
    router.refresh();
  }

  const signedOff = status === "CLEARED" || status === "REJECTED";

  return (
    <div className={`card review-bar status-${status}`}>
      <div className="row" style={{ justifyContent: "space-between" }}>
        <div>
          <span className={`badge st-${status}`}>{status.replace("_", " ")}</span>{" "}
          <span>{STATUS_TEXT[status]}</span>
          {signedOff && reviewNote && <p className="muted" style={{ margin: "4px 0 0" }}>Note: {reviewNote}</p>}
        </div>
        <button
          hidden={readOnly}
          className="secondary"
          onClick={() => post(`/api/shipments/${shipmentId}/validate`, undefined, "validate")}
          disabled={!!pending}
          title="Re-run the checks on the latest extractions"
        >
          {pending === "validate" ? "Checking…" : "Re-run checks"}
        </button>
      </div>

      {!readOnly && !signedOff && status !== "NEW" && (
        <div className="row" style={{ marginTop: 12 }}>
          <input
            style={{ flex: 1, minWidth: "min(220px, 100%)" }}
            placeholder="Review note (required to reject)"
            value={note}
            onChange={(e) => setNote(e.target.value)}
          />
          <button
            onClick={() => post(`/api/shipments/${shipmentId}/review`, { decision: "CLEARED", note }, "clear")}
            disabled={!!pending || !!clearBlocker}
            title={clearBlocker ?? "Approve this shipment"}
          >
            {pending === "clear" ? "Clearing…" : "Clear shipment"}
          </button>
          <button
            className="danger"
            onClick={() => post(`/api/shipments/${shipmentId}/review`, { decision: "REJECTED", note }, "reject")}
            disabled={!!pending}
          >
            {pending === "reject" ? "Rejecting…" : "Reject"}
          </button>
        </div>
      )}
      {!signedOff && clearBlocker && status !== "NEW" && <p className="muted" style={{ margin: "6px 0 0" }}>{clearBlocker}</p>}
      {error && <p className="error">{error}</p>}
    </div>
  );
}
