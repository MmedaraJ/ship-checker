"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

/**
 * Lets the operator fix an extraction by editing its JSON. The server validates it
 * against the document's schema and stores it as a HUMAN run (the model's run is kept).
 */
export function CorrectionEditor({ documentId, output }: { documentId: string; output: unknown }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(() => JSON.stringify(output, null, 2));
  const [note, setNote] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch (e) {
      setError(`Not valid JSON: ${(e as Error).message}`);
      return;
    }
    setPending(true);
    setError(null);
    const res = await fetch(`/api/documents/${documentId}/correct`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ output: parsed, note }),
    });
    setPending(false);
    if (!res.ok) {
      setError((await res.json().catch(() => ({}))).error ?? "Could not save correction");
      return;
    }
    setOpen(false);
    router.refresh();
  }

  if (!open) {
    return (
      <button
        className="secondary"
        onClick={() => {
          setText(JSON.stringify(output, null, 2));
          setOpen(true);
        }}
      >
        Correct
      </button>
    );
  }

  return (
    <div className="correction">
      <p className="muted" style={{ margin: "0 0 6px" }}>
        Edit the values to match the document, then save. The model&apos;s original answer is kept for evals.
      </p>
      <textarea value={text} onChange={(e) => setText(e.target.value)} rows={18} spellCheck={false} />
      <div className="row" style={{ marginTop: 8 }}>
        <input
          style={{ flex: 1 }}
          placeholder="What did you fix? (optional)"
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
        <button onClick={save} disabled={pending}>
          {pending ? "Saving…" : "Save correction"}
        </button>
        <button className="secondary" onClick={() => setOpen(false)} disabled={pending}>
          Cancel
        </button>
      </div>
      {error && <pre className="error">{error}</pre>}
    </div>
  );
}
