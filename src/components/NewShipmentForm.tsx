"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";

export function NewShipmentForm() {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const data = Object.fromEntries(new FormData(form));
    setPending(true);
    setError(null);
    const res = await fetch("/api/shipments", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    });
    setPending(false);
    if (!res.ok) {
      setError((await res.json()).error ?? "Could not create shipment");
      return;
    }
    const shipment = await res.json();
    form.reset();
    router.push(`/shipments/${shipment.id}`);
  }

  return (
    <form onSubmit={onSubmit} className="row">
      <input name="reference" placeholder="Reference, e.g. SC-0001" required />
      <input name="origin" placeholder="Origin, e.g. Hai Phong, VN" />
      <input name="destination" placeholder="Destination, e.g. Lagos (Apapa), NG" />
      <button type="submit" disabled={pending}>
        {pending ? "Creating…" : "Create"}
      </button>
      {error && <span className="error">{error}</span>}
    </form>
  );
}
