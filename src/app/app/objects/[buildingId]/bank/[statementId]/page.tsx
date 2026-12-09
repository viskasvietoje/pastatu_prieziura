import { notFound } from "next/navigation";
import { requireUser } from "@/lib/current-user";
import { requireBuilding } from "@/lib/building-guard";
import { prisma } from "@/lib/prisma";
import { BuildingHeader } from "@/components/building-header";
import { loadPayerMatcher } from "@/lib/bank/matcher";
import { baseKeyOf } from "@/lib/bank/statements";
import type { StatementRow } from "@/lib/actions/bank-actions";
import { StatementView, type StatementLine } from "./statement-view";

const natural = (a: string, b: string) => a.localeCompare(b, "lt", { numeric: true, sensitivity: "base" });
const unitLabel = (u: { projectNumber: string | null; number: string }) => u.projectNumber ?? `Butas ${u.number}`;

export default async function BankStatementPage({ params }: { params: Promise<{ buildingId: string; statementId: string }> }) {
  const { buildingId, statementId } = await params;
  const user = await requireUser();
  if (!user.permissions.canImportBank) notFound();
  const building = await requireBuilding(user, buildingId);

  const st = await prisma.bankStatement.findFirst({
    where: { id: statementId, company: { organizationId: user.organizationId } },
    include: { company: { select: { id: true, name: true } } },
  });
  if (!st) notFound();
  const rows = (st.rows as unknown as StatementRow[]) ?? [];

  const [payments, units] = await Promise.all([
    prisma.payment.findMany({
      // A line split among units has a payment per part („<key>#2“…), made from this statement.
      where: { OR: [{ dedupeKey: { in: rows.map((r) => r.key) } }, { bankStatementId: st.id }] },
      orderBy: { dedupeKey: "asc" },
      select: {
        id: true,
        dedupeKey: true,
        amountMilli: true,
        unitId: true,
        ignored: true,
        bankStatementId: true,
        buildingId: true,
        building: { select: { name: true } },
        unit: { select: { projectNumber: true, number: true, ownerName: true } },
      },
    }),
    prisma.unit.findMany({
      where: { buildingId, meterOfUnitId: null },
      select: { id: true, projectNumber: true, number: true, ownerName: true },
    }),
  ]);
  const byKey = new Map(payments.filter((p) => p.dedupeKey && baseKeyOf(p.dedupeKey) === p.dedupeKey).map((p) => [p.dedupeKey!, p]));
  const partsOf = new Map<string, typeof payments>();
  for (const p of payments) {
    if (!p.dedupeKey) continue;
    const k = baseKeyOf(p.dedupeKey);
    partsOf.set(k, [...(partsOf.get(k) ?? []), p]);
  }
  // For splitting: each unit's last invoice (an owner of two flats often pays both).
  const lastInvoices = await prisma.invoice.findMany({
    where: { buildingId, kind: "UTILITIES", unitId: { in: units.map((u) => u.id) } },
    orderBy: [{ year: "desc" }, { month: "desc" }],
    distinct: ["unitId"],
    select: { unitId: true, grandTotalMilli: true, payableMilli: true },
  });
  const lastOf = new Map(lastInvoices.map((i) => [i.unitId, i]));
  // Uploaded under the wrong tab: other companies it can still be moved to.
  const recordedHere = await prisma.payment.count({ where: { bankStatementId: st.id } });
  const moveTo = recordedHere
    ? []
    : (
        await prisma.company.findMany({
          where: {
            organizationId: user.organizationId,
            id: { not: st.companyId },
            ...(user.accessibleBuildingIds === "all" ? {} : { OR: [{ buildingId: null }, { buildingId: { in: user.accessibleBuildingIds } }] }),
          },
          select: { id: true, name: true, building: { select: { name: true } } },
          orderBy: [{ name: "asc" }],
        })
      ).map((c) => ({ id: c.id, label: c.building ? `${c.name} (${c.building.name})` : c.name }));
  const otherIds = [...new Set(payments.map((p) => p.bankStatementId).filter((x): x is string => !!x && x !== st.id))];
  const others = await prisma.bankStatement.findMany({ where: { id: { in: otherIds } }, select: { id: true, fileName: true } });

  // Lines not recorded: the unit chosen at upload, else the one the payer is recognised as.
  const notRecorded = rows.filter((r) => !byKey.has(r.key) && r.status !== "duplicate");
  const matcher = notRecorded.length ? await loadPayerMatcher(user.organizationId, user.accessibleBuildingIds) : null;
  const unitIds = new Set(units.map((u) => u.id));
  const suggest = (r: StatementRow) => {
    if (r.unitId && unitIds.has(r.unitId)) return r.unitId;
    const m = matcher?.match(r.payer, r.date);
    return m && unitIds.has(m.unitId) ? m.unitId : null;
  };

  const lines: StatementLine[] = rows.map((r) => {
    const p = byKey.get(r.key);
    const parts = (partsOf.get(r.key) ?? []).filter((x) => x.bankStatementId === st.id);
    let state: StatementLine["state"];
    if (p && p.bankStatementId === st.id) state = p.ignored ? "ignored" : parts.every((x) => x.unit) ? "assigned" : "open";
    else if (p) state = p.ignored ? "ignored" : "earlier";
    else if (r.status === "duplicate") state = "earlier";
    else state = r.chosen ? "removed" : "skipped";
    return {
      key: r.key,
      date: r.date,
      payer: r.payer,
      amountMilli: r.amountMilli,
      state,
      reason: r.reason,
      suggestedUnitId: !p && r.status !== "duplicate" ? suggest(r) : null,
      paymentId: p?.id ?? null,
      unitId: p?.unitId ?? null,
      own: !!p && p.bankStatementId === st.id && p.buildingId === buildingId,
      unit: p?.unit ? `${unitLabel(p.unit)}${p.buildingId !== buildingId ? ` (${p.building.name})` : ""}` : null,
      parts:
        parts.length > 1
          ? parts.map((x) => ({
              unitId: x.unitId,
              label: x.unit ? `${unitLabel(x.unit)}${x.buildingId !== buildingId ? ` (${x.building.name})` : ""}` : "—",
              owner: x.unit?.ownerName ?? null,
              amountMilli: x.amountMilli,
            }))
          : null,
      owner: p?.unit?.ownerName ?? null,
      earlierStatement: p?.bankStatementId && p.bankStatementId !== st.id ? (others.find((o) => o.id === p.bankStatementId) ?? null) : null,
    };
  });

  return (
    <>
      <BuildingHeader name={building.name} logoDataUrl={building.logoDataUrl} subtitle={`${building.address}, ${building.city}`} />
      <StatementView
        buildingId={buildingId}
        statement={{
          id: st.id,
          fileName: st.fileName,
          companyName: st.company.name,
          account: st.account,
          dateFrom: st.dateFrom?.toISOString().slice(0, 10) ?? null,
          dateTo: st.dateTo?.toISOString().slice(0, 10) ?? null,
          createdAt: st.createdAt.toISOString(),
          updatedAt: st.updatedAt.toISOString(),
          uploadedByName: st.uploadedByName,
          skipped: st.skipped,
          sizeBytes: st.sizeBytes,
          hasPdf: !!st.pdfKey,
        }}
        lines={lines}
        units={units
          .map((u) => ({
            id: u.id,
            label: `${unitLabel(u)}${u.ownerName ? ` — ${u.ownerName}` : ""}`,
            owner: u.ownerName,
            lastInvoiceMilli: lastOf.get(u.id)?.grandTotalMilli ?? null,
            lastPayableMilli: lastOf.get(u.id)?.payableMilli ?? null,
          }))
          .sort((a, b) => natural(a.label, b.label))}
        canManage={user.permissions.canImportBank}
        moveTo={moveTo}
        recorded={recordedHere}
      />
    </>
  );
}
