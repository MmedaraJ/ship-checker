"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { DOC_TYPE_LABELS } from "@/lib/schemas";

export function UploadForm({ shipmentId }: { shipmentId: string }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    setPending(true);
    setError(null);
    const res = await fetch(`/api/shipments/${shipmentId}/documents`, {
      method: "POST",
      body: new FormData(form),
    });
    setPending(false);
    if (!res.ok) {
      setError((await res.json()).error ?? "Upload failed");
      return;
    }
    form.reset();
    router.refresh();
  }

  return (
    <form onSubmit={onSubmit} className="row">
      <select name="type" required defaultValue="">
        <option value="" disabled>
          Document type…
        </option>
        {Object.entries(DOC_TYPE_LABELS).map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </select>
      <input type="file" name="file" accept="application/pdf,image/jpeg,image/png" required />
      <button type="submit" disabled={pending}>
        {pending ? "Uploading…" : "Upload"}
      </button>
      {error && <span className="error">{error}</span>}
    </form>
  );
}
