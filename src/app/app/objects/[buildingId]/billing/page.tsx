import { notFound } from "next/navigation";
import { requireUser } from "@/lib/current-user";
import { requireBuilding } from "@/lib/building-guard";
import { prisma } from "@/lib/prisma";
import { syncCurrentOccupants } from "@/lib/occupants";
import { BuildingHeader } from "@/components/building-header";
import {
  COMPANY_INVOICE_FIELDS,
  blockingReason,
  companyInvoices,
  computeInvoiceDrafts,
} from "@/lib/invoicing/compute";
import { emailConfigured } from "@/lib/invoicing/email";
import { todayVilnius } from "@/lib/invoicing/issue";
import { BillingView, type BillingRow } from "./billing-view";

export default async function BillingPage({
  params,
  searchParams,
}: {
  params: Promise<{ buildingId: string }>;
  searchParams: Promise<{ company?: string; period?: string }>;
}) {
  const { buildingId } = await params;
  const { company: companyParam, period } = await searchParams;
  const user = await requireUser();
  if (!user.permissions.canViewFinance) notFound();
  const building = await requireBuilding(user, buildingId);

  const companies = await prisma.company.findMany({
    where: { organizationId: user.organizationId },
    select: COMPANY_INVOICE_FIELDS,
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
  });
  const company = companies.find((c) => c.id === companyParam) ?? companies[0];

  // Invoices are written after the month: the previous month by default.
  const today = todayVilnius();
  const prev = new Date(
    Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 2, 1),
  );
  const m = /^(\d{4})-(\d{2})$/.exec(period ?? "");
  const year = m ? Number(m[1]) : prev.getUTCFullYear();
  const month =
    m && Number(m[2]) >= 1 && Number(m[2]) <= 12
      ? Number(m[2])
      : prev.getUTCMonth() + 1;
  const periods: string[] = [];
  // Only the month being invoiced and the one before; older ones live in the unit's history.
  for (let i = 0; i < 2; i++) {
    const d = new Date(
      Date.UTC(prev.getUTCFullYear(), prev.getUTCMonth() - i, 1),
    );
    periods.push(
      `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, "0")}`,
    );
  }
  const current = `${year}-${String(month).padStart(2, "0")}`;
  if (!periods.includes(current)) periods.push(current);
  periods.sort().reverse();

  await syncCurrentOccupants({ buildingId });
  const configured = company ? companyInvoices(company) : false;
  const drafts =
    company && configured
      ? await computeInvoiceDrafts(buildingId, company, year, month)
      : [];
  const rows: BillingRow[] = drafts.map((d) => ({
    unitId: d.unitId,
    code: d.code,
    status: d.status,
    payerName: d.payerName,
    emails: d.emails,
    bcc: d.bcc,
    series: d.series,
    vatRate: d.vatRate,
    grandTotalMilli: d.grandTotalMilli,
    payableMilli: d.payableMilli,
    openingBalanceMilli: d.openingBalanceMilli,
    issues: d.issues,
    blocked: blockingReason(d),
    existing: d.existing,
  }));

  return (
    <>
      <BuildingHeader
        name={building.name}
        logoDataUrl={building.logoDataUrl}
        subtitle={`${building.address}, ${building.city}`}
      />
      <BillingView
        key={`${company?.id}|${current}`}
        buildingId={buildingId}
        companies={companies.map((c) => ({ id: c.id, name: c.name }))}
        companyId={company?.id ?? null}
        companyConfigured={configured}
        senderEmail={company?.senderEmail ?? null}
        period={current}
        periods={periods}
        rows={rows}
        emailReady={emailConfigured()}
        canManage={user.permissions.canManageFinance}
      />
    </>
  );
}
