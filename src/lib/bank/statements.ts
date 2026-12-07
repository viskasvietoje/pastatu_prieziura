import { prisma } from "@/lib/prisma";
import type { StatementRow } from "@/lib/actions/bank-actions";

export const statementPdfKey = (companyId: string, hash: string) => `bank-statements/${companyId}/${hash}.pdf`;

/** Statements of a company that touch a building: uploaded there, or with payments that went to it. */
export async function statementsForBuilding(buildingId: string, companyId: string) {
  const list = await prisma.bankStatement.findMany({
    where: { companyId, OR: [{ buildingId }, { payments: { some: { buildingId } } }] },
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
