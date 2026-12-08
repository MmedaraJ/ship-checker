type Run = {
  source: "MODEL" | "HUMAN";
  status: "SUCCEEDED" | "FAILED";
  model: string;
  promptVersion: string;
  output: unknown;
  warnings: string[];
  error: string | null;
  latencyMs: number;
  inputTokens: number | null;
  outputTokens: number | null;
  costUsd?: number | null;
  guardrailFlags?: { code: string; severity: "ERROR" | "WARNING"; path: string; message: string }[] | null;
};

function GuardrailFlags({ flags }: { flags: NonNullable<Run["guardrailFlags"]> }) {
  if (!flags.length) return null;
  return (
    <ul className="guardrail-flags">
      {flags.map((f, i) => (
        <li key={i} className={f.severity}>
          <strong>{f.code.replace(/_/g, " ").toLowerCase()}</strong>
          {f.path && <code> {f.path}</code>}: {f.message}
        </li>
      ))}
    </ul>
  );
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function Value({ v }: { v: unknown }) {
  if (v === null || v === undefined || v === "") return <span className="null">null</span>;
  if (Array.isArray(v)) {
    if (v.length === 0) return <span className="null">[]</span>;
    if (v.every((x) => typeof x !== "object")) return <>{v.join(", ")}</>;
    return <LineItems rows={v} />;
  }
  if (isPlainObject(v)) {
    // Weight objects render inline: "1,250 KG"
    if ("value" in v && "unit" in v) return <>{`${v.value} ${v.unit}`}</>;
    return (
      <>
        {Object.entries(v)
          .filter(([, x]) => x !== null)
          .map(([k, x]) => `${k}: ${String(x)}`)
          .join(" · ") || <span className="null">null</span>}
      </>
    );
  }
  return <>{String(v)}</>;
}

function LineItems({ rows }: { rows: unknown[] }) {
  const objs = rows.filter(isPlainObject);
  const cols = Array.from(new Set(objs.flatMap((r) => Object.keys(r))));
  return (
    <div className="table-wrap">
      <table>
        <thead>
          <tr>
            {cols.map((c) => (
              <th key={c}>{c}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {objs.map((r, i) => (
            <tr key={i}>
              {cols.map((c) => (
                <td key={c}>
                  <Value v={r[c]} />
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ExtractionView({ run }: { run: Run }) {
  if (run.source === "HUMAN") {
    const output = isPlainObject(run.output) ? run.output : {};
    return (
      <div style={{ marginTop: 12 }}>
        <p className="muted">
          <span className="badge HUMAN">Corrected by operator</span>
        </p>
        {run.warnings.length > 0 && <p className="muted">{run.warnings.join(" · ")}</p>}
        <dl className="kv">
          {Object.entries(output).map(([k, v]) => (
            <div key={k} style={{ display: "contents" }}>
              <dt>{k}</dt>
              <dd>
                <Value v={v} />
              </dd>
            </div>
          ))}
        </dl>
      </div>
    );
  }

  const meta = `${run.model} · ${run.promptVersion} · ${(run.latencyMs / 1000).toFixed(1)}s · ${
    run.inputTokens ?? "?"
  } in / ${run.outputTokens ?? "?"} out tokens${run.costUsd != null ? ` · $${run.costUsd.toFixed(4)}` : ""}`;

  if (run.status === "FAILED") {
    return (
      <div style={{ marginTop: 12 }}>
        <p className="error">Extraction failed: {run.error}</p>
        {run.guardrailFlags && <GuardrailFlags flags={run.guardrailFlags} />}
        {run.model !== "-" && <p className="muted">{meta}</p>}
        {run.output != null && (
          <details>
            <summary className="muted">Raw model output</summary>
            <pre>{JSON.stringify(run.output, null, 2)}</pre>
          </details>
        )}
      </div>
    );
  }

  const output = isPlainObject(run.output) ? run.output : {};
  return (
    <div style={{ marginTop: 12 }}>
      {run.warnings.length > 0 && (
        <ul className="warnings">
          {run.warnings.map((w, i) => (
            <li key={i}>{w}</li>
          ))}
        </ul>
      )}
      {run.guardrailFlags && <GuardrailFlags flags={run.guardrailFlags} />}
      <dl className="kv">
        {Object.entries(output).map(([k, v]) => (
          <div key={k} style={{ display: "contents" }}>
            <dt>{k}</dt>
            <dd>
              <Value v={v} />
            </dd>
          </div>
        ))}
      </dl>
      <p className="muted" style={{ marginTop: 12 }}>
        {meta}
      </p>
      <details>
        <summary className="muted">JSON</summary>
        <pre>{JSON.stringify(run.output, null, 2)}</pre>
      </details>
    </div>
  );
}
