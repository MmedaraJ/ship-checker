import Link from "next/link";
import { db } from "@/lib/db";

export const dynamic = "force-dynamic";

/**
 * The operator's work queue: shipments waiting for a decision, worst first.
 * Below it, rule precision from operator decisions — the first eval numbers in the project.
 */
export default async function ReviewQueuePage() {
  const shipments = await db.shipment.findMany({
    where: { status: { in: ["NEEDS_REVIEW", "READY"] } },
    orderBy: { createdAt: "asc" },
    include: {
      validations: {
        orderBy: { createdAt: "desc" },
        take: 1,
        include: { findings: { select: { severity: true, status: true } } },
      },
    },
  });

  const queue = shipments
    .map((s) => {
      const findings = s.validations[0]?.findings ?? [];
      const open = (sev: string) => findings.filter((f) => f.status === "OPEN" && f.severity === sev).length;
      return { ...s, openErrors: open("ERROR"), openWarnings: open("WARNING") };
    })
    // Escalated (missed deadline) first, then most open errors, then oldest.
    .sort(
      (a, b) =>
        Number(!!b.escalatedAt) - Number(!!a.escalatedAt) ||
        b.openErrors - a.openErrors ||
        b.openWarnings - a.openWarnings ||
        +a.createdAt - +b.createdAt,
    );

  // Rule precision: of the findings an operator decided, how many were real problems?
  // Only the latest run per shipment counts, so re-runs don't double-count a decision.
  const latestRunIds = (
    await db.validationRun.findMany({
      distinct: ["shipmentId"],
      orderBy: [{ shipmentId: "asc" }, { createdAt: "desc" }],
      select: { id: true },
    })
  ).map((r) => r.id);

  const decided = await db.finding.groupBy({
    by: ["code", "status"],
    where: { validationRunId: { in: latestRunIds }, status: { in: ["CONFIRMED", "DISMISSED"] } },
    _count: { _all: true },
  });
  const byCode = new Map<string, { confirmed: number; dismissed: number }>();
  for (const row of decided) {
    const e = byCode.get(row.code) ?? { confirmed: 0, dismissed: 0 };
    if (row.status === "CONFIRMED") e.confirmed += row._count._all;
    else e.dismissed += row._count._all;
    byCode.set(row.code, e);
  }
  const precision = [...byCode.entries()]
    .map(([code, c]) => ({ code, ...c, total: c.confirmed + c.dismissed, precision: c.confirmed / (c.confirmed + c.dismissed) }))
    .sort((a, b) => a.precision - b.precision || b.total - a.total);
  const totals = precision.reduce((a, r) => ({ confirmed: a.confirmed + r.confirmed, dismissed: a.dismissed + r.dismissed }), { confirmed: 0, dismissed: 0 });
  const falseFlagRate = totals.confirmed + totals.dismissed ? totals.dismissed / (totals.confirmed + totals.dismissed) : null;

  return (
    <>
      <h1>Review queue</h1>

      <div className="card">
        {queue.length === 0 ? (
          <p className="muted">Nothing to review. Shipments appear here after their documents are extracted.</p>
        ) : (
          <table className="stack">
            <thead>
              <tr>
                <th>Shipment</th>
                <th>Route</th>
                <th>Open errors</th>
                <th>Open warnings</th>
                <th>Status</th>
                <th>Review due</th>
                <th>Waiting since</th>
              </tr>
            </thead>
            <tbody>
              {queue.map((s) => (
                <tr key={s.id}>
                  <td data-label="Shipment">
                    <Link href={`/shipments/${s.id}`}>{s.reference}</Link>
                  </td>
                  <td data-label="Route">
                    {s.origin ?? "?"} → {s.destination ?? "?"}
                  </td>
                  <td data-label="Open errors">{s.openErrors > 0 ? <span className="badge sev-ERROR">{s.openErrors}</span> : "0"}</td>
                  <td data-label="Open warnings">{s.openWarnings > 0 ? <span className="badge sev-WARNING">{s.openWarnings}</span> : "0"}</td>
                  <td data-label="Status">
                    <span className={`badge st-${s.status}`}>{s.status.replace("_", " ")}</span>
                  </td>
                  <td data-label="Review due">
                    {s.escalatedAt ? (
                      <span className="badge escalated">Overdue</span>
                    ) : s.reviewDueAt ? (
                      <span className="muted">{s.reviewDueAt.toISOString().slice(0, 16).replace("T", " ")}</span>
                    ) : (
                      <span className="muted">—</span>
                    )}
                  </td>
                  <td data-label="Waiting since" className="muted">{s.createdAt.toISOString().slice(0, 10)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>

      <div className="card">
        <h2>Rule precision</h2>
        <p className="muted" style={{ marginTop: 0 }}>
          From operator decisions. A rule with low precision raises too many false alarms and needs a looser tolerance
          or better matching.
          {falseFlagRate != null && (
            <>
              {" "}
              Overall false-flag rate: <strong>{(falseFlagRate * 100).toFixed(1)}%</strong> ({totals.dismissed} of{" "}
              {totals.confirmed + totals.dismissed} decided findings).
            </>
          )}
        </p>
        {precision.length === 0 ? (
          <p className="muted">No decisions yet.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Rule</th>
                  <th>Confirmed</th>
                  <th>False alarms</th>
                  <th>Precision</th>
                </tr>
              </thead>
              <tbody>
                {precision.map((r) => (
                  <tr key={r.code}>
                    <td>
                      <code>{r.code}</code>
                    </td>
                    <td>{r.confirmed}</td>
                    <td>{r.dismissed}</td>
                    <td>{(r.precision * 100).toFixed(0)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </>
  );
}
