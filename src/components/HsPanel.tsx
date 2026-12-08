"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

export type HsLineView = {
  id: string;
  lineIndex: number;
  lineDescription: string;
  printedCode: string | null;
  status: "SUGGESTED" | "NEEDS_EXPERT" | "ACCEPTED" | "OVERRIDDEN" | "FAILED";
  suggestions: { code: string; confidence: number; reasoning: string }[];
  queries: string[];
  candidateCount: number;
  guardrailNotes: string[];
  missingInfo: string | null;
  error: string | null;
  chosenCode: string | null;
  decisionNote: string | null;
};

/** Tariff text and duty for every code shown on the panel, keyed by 6-digit code. */
export type TariffInfo = Record<string, { description: string; duty: string | null }>;

const dot = (c: string | null) => (c && c.length >= 6 ? `${c.slice(0, 4)}.${c.slice(4, 6)}` : (c ?? ""));

function Line({ l, tariff, locked }: { l: HsLineView; tariff: TariffInfo; locked: boolean }) {
  const router = useRouter();
  const [override, setOverride] = useState("");
  const [note, setNote] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  async function decide(code: string) {
    setPending(true);
    setError(null);
    const res = await fetch(`/api/hs-suggestions/${l.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ code, note }),
    });
    setPending(false);
    if (!res.ok) {
      setError((await res.json().catch(() => ({}))).error ?? "Could not save");
      return;
    }
    setOverride("");
    router.refresh();
  }

  const decided = l.status === "ACCEPTED" || l.status === "OVERRIDDEN";
  const printed = l.printedCode?.slice(0, 6) ?? null;

  return (
    <tr>
      <td className="hs-line-desc">
        {l.lineDescription}
        {printed && <div className="muted">Invoice: {dot(printed)}</div>}
      </td>
      <td>
        {l.status === "FAILED" && <p className="error">Failed: {l.error}</p>}
        {decided && (
          <p style={{ margin: "0 0 6px" }}>
            <span className={`badge hs-${l.status}`}>{l.status === "ACCEPTED" ? "Accepted" : "Overridden"}</span>{" "}
            <strong>{dot(l.chosenCode)}</strong> {tariff[l.chosenCode ?? ""]?.description}
            {tariff[l.chosenCode ?? ""]?.duty && <span className="muted"> · CET {tariff[l.chosenCode!].duty}</span>}
            {l.decisionNote && <span className="muted"> · {l.decisionNote}</span>}
          </p>
        )}
        {l.status === "NEEDS_EXPERT" && (
          <p style={{ margin: "0 0 6px" }}>
            <span className="badge hs-NEEDS_EXPERT">Needs expert</span>{" "}
            {l.missingInfo && <span className="muted">Missing: {l.missingInfo}</span>}
          </p>
        )}
        <ol className="hs-suggestions">
          {l.suggestions.map((s) => (
            <li key={s.code} className={s.code === l.chosenCode ? "chosen" : ""}>
              <div className="row" style={{ gap: 8, justifyContent: "space-between" }}>
                <div style={{ flex: 1, minWidth: "min(200px, 100%)" }}>
                  <strong>{dot(s.code)}</strong> {tariff[s.code]?.description}{" "}
                  {tariff[s.code]?.duty && <span className="muted">· CET {tariff[s.code].duty}</span>}
                  <div className="confidence">
                    <span style={{ width: `${Math.round(s.confidence * 100)}%` }} />
                  </div>
                  <span className="muted">
                    {Math.round(s.confidence * 100)}% · {s.reasoning}
                  </span>
                </div>
                {!locked && s.code !== l.chosenCode && (
                  <button className="secondary" onClick={() => decide(s.code)} disabled={pending}>
                    Use {dot(s.code)}
                  </button>
                )}
              </div>
            </li>
          ))}
        </ol>
        {!locked && (
          <div className="row" style={{ gap: 6, marginTop: 6 }}>
            <input
              placeholder="Other code"
              value={override}
              onChange={(e) => setOverride(e.target.value)}
              style={{ width: 170, maxWidth: "100%" }}
            />
            <input placeholder="Note (optional)" value={note} onChange={(e) => setNote(e.target.value)} style={{ flex: 1, minWidth: 140 }} />
            <button className="secondary" onClick={() => decide(override)} disabled={pending || !override.trim()}>
              Set code
            </button>
          </div>
        )}
        {error && <p className="error">{error}</p>}
        <button className="linkish" onClick={() => setOpen(!open)}>
          {open ? "Hide" : "Show"} how it searched
        </button>
        {open && (
          <div className="muted hs-trace">
            <div>Queries: {l.queries.map((q) => `"${q}"`).join(", ") || "—"}</div>
            <div>Tariff lines retrieved: {l.candidateCount}</div>
            {l.guardrailNotes.length > 0 && <div>Guardrails: {l.guardrailNotes.join(" ")}</div>}
          </div>
        )}
      </td>
    </tr>
  );
}

export function HsPanel({
  documentId,
  lines,
  tariff,
  locked,
  tariffLoaded,
}: {
  documentId: string;
  lines: HsLineView[];
  tariff: TariffInfo;
  locked: boolean;
  tariffLoaded: boolean;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    setPending(true);
    setError(null);
    const res = await fetch(`/api/documents/${documentId}/classify`, { method: "POST" });
    setPending(false);
    if (!res.ok) setError((await res.json().catch(() => ({}))).error ?? "Classification failed");
    router.refresh();
  }

  const decided = lines.filter((l) => l.status === "ACCEPTED" || l.status === "OVERRIDDEN").length;

  return (
    <div className="hs-panel">
      <div className="row" style={{ justifyContent: "space-between" }}>
        <h3 style={{ margin: 0 }}>
          HS codes{" "}
          {lines.length > 0 && (
            <span className="muted">
              {decided}/{lines.length} confirmed
            </span>
          )}
        </h3>
        {!locked && (
          <button className={lines.length ? "secondary" : ""} onClick={run} disabled={pending || !tariffLoaded}>
            {pending ? "Starting…" : lines.length ? "Re-run suggestions" : "Suggest HS codes"}
          </button>
        )}
      </div>
      {!tariffLoaded && <p className="error">Tariff table is empty. Run `npm run tariff:load` first.</p>}
      {error && <p className="error">{error}</p>}
      {lines.length > 0 && (
        <table className="hs-lines" style={{ marginTop: 8 }}>
          <tbody>
            {lines.map((l) => (
              <Line key={l.id} l={l} tariff={tariff} locked={locked} />
            ))}
          </tbody>
        </table>
      )}
      <p className="muted" style={{ marginBottom: 0 }}>
        Suggestions are limited to HS 2022 subheadings found by search, and always need a human decision before use in a
        customs declaration.
      </p>
    </div>
  );
}
