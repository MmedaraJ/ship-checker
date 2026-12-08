import Link from "next/link";
import { db } from "@/lib/db";
import { NewShipmentForm } from "@/components/NewShipmentForm";
import { isDemo } from "@/lib/demo";

export const dynamic = "force-dynamic";

export default async function HomePage() {
  const shipments = await db.shipment.findMany({
    orderBy: { createdAt: "desc" },
    include: { documents: { select: { status: true } } },
  });

  return (
    <>
      <h1>Shipments</h1>

      {!isDemo() && (
        <div className="card">
          <h2>New shipment</h2>
          <NewShipmentForm />
        </div>
      )}

      <div className="card">
        {shipments.length === 0 ? (
          <p className="muted">No shipments yet. Create one above, then upload its documents.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th>Reference</th>
                <th>Route</th>
                <th>Documents</th>
                <th>Status</th>
                <th>Created</th>
              </tr>
            </thead>
            <tbody>
              {shipments.map((s) => {
                const extracted = s.documents.filter((d) => d.status === "EXTRACTED").length;
                return (
                  <tr key={s.id}>
                    <td>
                      <Link href={`/shipments/${s.id}`}>{s.reference}</Link>
                    </td>
                    <td>
                      {s.origin ?? "?"} → {s.destination ?? "?"}
                    </td>
                    <td>
                      {extracted}/{s.documents.length} extracted
                    </td>
                    <td>
                      <span className={`badge st-${s.status}`}>{s.status.replace("_", " ")}</span>
                    </td>
                    <td className="muted">{s.createdAt.toISOString().slice(0, 10)}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
