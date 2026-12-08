// Pure text helpers for HS codes and search queries (no database).

/** "Lithium-ion power bank, 10000mAh" → "lithium | ion | power | bank | 10000 | mah" */
export function toTsQuery(text: string): string | null {
  const words = text
    .toLowerCase()
    .replace(/(\d)([a-z])/g, "$1 $2")
    .replace(/[^a-z0-9 ]+/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 1 && !/^\d+$/.test(w)); // bare numbers rarely help in tariff text
  if (!words.length) return null;
  return [...new Set(words)].join(" | ");
}

/** "850760" → "8507.60" */
export function formatHs(code: string | null | undefined): string {
  if (!code) return "";
  const d = code.replace(/\D/g, "");
  return d.length >= 6 ? `${d.slice(0, 4)}.${d.slice(4, 6)}${d.length > 6 ? "." + d.slice(6) : ""}` : d;
}
