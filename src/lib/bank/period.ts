/**
 * Statements cover a calendar month: 2026-10-01 – 2026-10-31 reads „2026-10“.
 * One spanning several months reads „2026-10 – 2026-12“.
 */
export function statementPeriod(from: string | null, to: string | null): string {
  if (!from) return "—";
  const a = from.slice(0, 7);
  const b = (to ?? from).slice(0, 7);
  return a === b ? a : `${a} – ${b}`;
}
