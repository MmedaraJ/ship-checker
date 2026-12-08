"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { DOC_TYPE_LABELS, type DocTypeKey } from "@/lib/schemas";

export type FindingView = {
  id: string;
  code: string;
  severity: "ERROR" | "WARNING" | "INFO";
  title: string;
  message: string;
  refs: { doc: DocTypeKey; path: string; value: unknown }[];
  status: "OPEN" | "CONFIRMED" | "DISMISSED";
  resolutionNote: string | null;
};

function formatValue(v: unknown): string {
  if (v === null || v === undefined) return "—";
  if (typeof v === "object" && "value" in v && "unit" in v) return `${(v as { value: number }).value} ${(v as { unit: string }).unit}`;
  return typeof v === "string" ? v : JSON.stringify(v);
}

function FindingRow({ f, locked }: { f: FindingView; locked: boolean }) {
  const router = useRouter();
  const [note, setNote] = useState(f.resolutionNote ?? "");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function decide(status: FindingView["status"]) {
    setPending(true);
    setError(null);
    const res = await fetch(`/api/findings/${f.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status, note }),
    });
    setPending(false);
    if (!res.ok) setError((await res.json().catch(() => ({}))).error ?? "Could not save decision");
    router.refresh();
  }

  const refs = f.refs.filter((r) => r.path);

  return (
    <div className={`finding ${f.severity} ${f.status}`}>
      <div className="row" style={{ justifyContent: "space-between", alignItems: "flex-start" }}>
        <div style={{ flex: 1, minWidth: "min(260px, 100%)" }}>
          <div className="row" style={{ gap: 8 }}>
            <span className={`badge sev-${f.severity}`}>{f.severity}</span>
            <strong>{f.title}</strong>
            <code className="muted">{f.code}</code>
          </div>
          <p style={{ margin: "6px 0" }}>{f.message}</p>
          {refs.length > 0 && (
            <ul className="refs">
              {refs.map((r, i) => (
                <li key={i}>
                  <span className="muted">{DOC_TYPE_LABELS[r.doc]} · {r.path}:</span> {formatValue(r.value)}
                </li>
              ))}
            </ul>
          )}
          {f.status !== "OPEN" && (
            <p className="muted" style={{ margin: "4px 0" }}>
              {f.status === "CONFIRMED" ? "Confirmed as a real problem" : "Dismissed as a false alarm"}
              {f.resolutionNote ? `: ${f.resolutionNote}` : ""}
            </p>
          )}
        </div>
        {f.severity !== "INFO" && !locked && (
          <div className="decision">
            {f.status === "OPEN" ? (
              <>
                <input
                  placeholder="Note (optional)"
                  value={note}
                  onChange={(e) => setNote(e.target.value)}
                  disabled={pending}
                />
                <div className="row" style={{ gap: 6 }}>
                  <button onClick={() => decide("CONFIRMED")} disabled={pending}>
                    Confirm problem
                  </button>
                  <button className="secondary" onClick={() => decide("DISMISSED")} disabled={pending}>
                    False alarm
                  </button>
                </div>
              </>
            ) : (
              <button className="secondary" onClick={() => decide("OPEN")} disabled={pending}>
                Reopen
              </button>
            )}
            {error && <span className="error">{error}</span>}
          </div>
        )}
      </div>
    </div>
  );
}

export function FindingsPanel({
  findings,
  validatedAt,
  locked,
}: {
  findings: FindingView[];
  validatedAt: string | null;
  locked: boolean;
}) {
  const errors = findings.filter((f) => f.severity === "ERROR").length;
  const warnings = findings.filter((f) => f.severity === "WARNING").length;
  const open = findings.filter((f) => f.status === "OPEN" && f.severity !== "INFO").length;

  return (
    <div className="card">
      <div className="row" style={{ justifyContent: "space-between" }}>
        <h2 style={{ margin: 0 }}>Checks</h2>
        <span className="muted">
          {validatedAt ? `Last run ${validatedAt}` : "Not validated yet"} · {errors} errors · {warnings} warnings ·{" "}
          {open} open
        </span>
      </div>
      {validatedAt && findings.length === 0 && <p className="ok-text">All checks passed.</p>}
      <div style={{ marginTop: 12 }}>
        {findings.map((f) => (
          <FindingRow key={f.id} f={f} locked={locked} />
        ))}
      </div>
    </div>
  );
}
