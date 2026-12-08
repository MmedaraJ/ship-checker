"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

export function ExtractButton({
  documentId,
  hasRun,
  disabled,
}: {
  documentId: string;
  hasRun: boolean;
  disabled?: boolean;
}) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    setPending(true);
    setError(null);
    const res = await fetch(`/api/documents/${documentId}/extract`, { method: "POST" });
    setPending(false);
    if (!res.ok) {
      const body = await res.json().catch(() => ({}));
      setError(body.error ?? "Extraction failed");
    }
    // 202 = queued in Temporal: the page refreshes itself until the workflow finishes.
    router.refresh();
  }

  return (
    <>
      <button className={hasRun ? "secondary" : ""} onClick={run} disabled={pending || disabled}>
        {pending ? "Extracting…" : hasRun ? "Re-run" : "Extract"}
      </button>
      {error && <span className="error">{error}</span>}
    </>
  );
}
