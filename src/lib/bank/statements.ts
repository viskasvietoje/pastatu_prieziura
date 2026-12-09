import { prisma } from "@/lib/prisma";
import type { StatementRow } from "@/lib/actions/bank-actions";
import { companyGroup } from "@/lib/bank/company-group";

export const statementPdfKey = (companyId: string, hash: string) => `bank-statements/${companyId}/${hash}.pdf`;

/**
 * Statements of a company that touch a building: uploaded there, or with
 * payments that went to it. A legal entity billing in several buildings
 * (UAB Romvista) has one collection account: all its statements, wherever uploaded.
 */
export async function statementsForBuilding(buildingId: string, companyId: string) {
  const company = await prisma.company.findUniqueOrThrow({ where: { id: companyId }, select: { id: true, organizationId: true, legalCode: true, buildingId: true } });
  const group = await companyGroup(company.organizationId, company);
  const shared = group.members.length > 1;
  const list = await prisma.bankStatement.findMany({
    where: shared
      ? { companyId: { in: group.members.map((m) => m.id) } }
      : { companyId, OR: [{ buildingId }, { payments: { some: { buildingId } } }] },
    orderBy: [{ dateTo: "desc" }, { createdAt: "desc" }],
  });
  const counts = await prisma.payment.groupBy({
    by: ["bankStatementId"],
    where: { bankStatementId: { in: list.map((s) => s.id) } },
    _count: true,
  });
  const open = await prisma.payment.groupBy({
    by: ["bankStatementId"],
    where: { bankStatementId: { in: list.map((s) => s.id) }, unitId: null, ignored: false },
    _count: true,
  });
  const n = (rows: typeof counts, id: string) => rows.find((r) => r.bankStatementId === id)?._count ?? 0;
  return list.map((s) => {
    const rows = (s.rows as unknown as StatementRow[]) ?? [];
    return {
      id: s.id,
      fileName: s.fileName,
      account: s.account,
      dateFrom: s.dateFrom?.toISOString().slice(0, 10) ?? null,
      dateTo: s.dateTo?.toISOString().slice(0, 10) ?? null,
      createdAt: s.createdAt.toISOString(),
      uploadedByName: s.uploadedByName,
      lines: rows.length,
      totalMilli: rows.reduce((sum, r) => sum + r.amountMilli, 0),
      recorded: n(counts, s.id),
      unassigned: n(open, s.id),
      hasPdf: !!s.pdfKey,
      elsewhere: s.buildingId !== buildingId,
      /** Lower-case text the list's search looks in: file, account and every payer. */
      haystack: [s.fileName, s.account ?? "", s.uploadedByName, ...rows.map((r) => r.payer)].join("\n").toLowerCase(),
    };
  });
}
export type StatementSummary = Awaited<ReturnType<typeof statementsForBuilding>>[number];

/** A bank line split among units: its payments' keys are „<key>“ (the first), „<key>#2“, „<key>#3“… */
export const baseKeyOf = (key: string) => key.replace(/#\d+$/, "");
