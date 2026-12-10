import { notFound } from "next/navigation";
import { buildingCompanies } from "@/lib/companies";
import { requireUser } from "@/lib/current-user";
import { requireBuilding } from "@/lib/building-guard";
import { prisma } from "@/lib/prisma";
import { syncCurrentOccupants } from "@/lib/occupants";
import { BuildingHeader } from "@/components/building-header";
import {
  COMPANY_INVOICE_FIELDS,
  blockingReason,
  companyInvoices,
  computeDrafts,
  type InvoiceKind,
} from "@/lib/invoicing/compute";
import { emailConfigured, emailSetupHint } from "@/lib/invoicing/email";
import { expectedNumbers, todayVilnius } from "@/lib/invoicing/issue";
import { settleCommonTariffsIfDone } from "@/lib/tariffs/common-month";
import { syncDelivery } from "@/lib/invoicing/delivery";
import { BillingView, type BillingRow } from "./billing-view";

export default async function BillingPage({
  params,
  searchParams,
}: {
  params: Promise<{ buildingId: string }>;
  searchParams: Promise<{ company?: string; period?: string; kind?: string }>;
}) {
  const { buildingId } = await params;
  const { company: companyParam, period, kind: kindParam } = await searchParams;
  const user = await requireUser();
  if (!user.permissions.canViewFinance) notFound();
  const building = await requireBuilding(user, buildingId);

  const companies = await prisma.company.findMany({
    where: buildingCompanies(user.organizationId, buildingId),
    select: COMPANY_INVOICE_FIELDS,
    orderBy: [{ sortOrder: "asc" }, { name: "asc" }],
  });
  const company = companies.find((c) => c.id === companyParam) ?? companies[0];
  // Komunalinės ↔ Nuoma (only companies that write rent invoices).
  const kind: InvoiceKind = kindParam === "rent" && company?.rentEnabled ? "RENT" : "UTILITIES";

  // Utilities are written after the month (the previous month by default);
  // rent for the month it is for (the current one).
  const today = todayVilnius();
  const prev = new Date(
    Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - (kind === "RENT" ? 1 : 2), 1),
  );
  const m = /^(\d{4})-(\d{2})$/.exec(period ?? "");
  const year = m ? Number(m[1]) : prev.getUTCFullYear();
  const month =
    m && Number(m[2]) >= 1 && Number(m[2]) <= 12
      ? Number(m[2])
      : prev.getUTCMonth() + 1;
  const current = `${year}-${String(month).padStart(2, "0")}`;
  const latest = `${prev.getUTCFullYear()}-${String(prev.getUTCMonth() + 1).padStart(2, "0")}`;

  await syncCurrentOccupants({ buildingId });
  // Once the utilities company's invoices are all written, the common tariffs take effect.
  if (kind === "UTILITIES") await settleCommonTariffsIfDone(user, buildingId, year, month);
  // The month's mails: whether they were delivered (SMTP2GO), without holding the page long.
  if (company) {
    await Promise.race([
      syncDelivery({ buildingId, companyId: company.id, year, month, kind }).catch((err) => console.error("Delivery check failed", err)),
      new Promise((r) => setTimeout(r, 6000)),
    ]);
  }
  const configured = company ? companyInvoices(company, kind) : false;
  const drafts =
    company && configured
      ? await computeDrafts(kind, buildingId, company, year, month)
      : [];
  const expected = company ? await expectedNumbers(company.id, drafts) : new Map<string, string>();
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
    expectedLabel: expected.get(d.unitId) ?? null,
    rent: d.rent ?? null,
  }));

  // Tabs count the month's written invoices; the calendar marks months already sent.
  const [perCompany, sent] = await Promise.all([
    prisma.invoice.groupBy({ by: ["companyId"], where: { buildingId, year, month, kind }, _count: true }),
    company
      ? prisma.invoice.groupBy({ by: ["year", "month"], where: { buildingId, companyId: company.id, kind, sentAt: { not: null } } })
      : Promise.resolve([]),
  ]);
  const countOf = (id: string) => perCompany.find((g) => g.companyId === id)?._count || null;

  return (
    <>
      <BuildingHeader
        name={building.name}
        logoDataUrl={building.logoDataUrl}
        subtitle={`${building.address}, ${building.city}`}
      />
      <BillingView
        key={`${company?.id}|${current}|${kind}`}
        kind={kind}
        rentEnabled={!!company?.rentEnabled}
        buildingId={buildingId}
        companies={companies.map((c) => ({ id: c.id, name: c.name, code: c.legalCode, count: countOf(c.id) }))}
        companyId={company?.id ?? null}
        companyConfigured={configured}
        senderEmail={company?.senderEmail ?? null}
        period={current}
        latest={latest}
        sentMonths={sent.map((g) => `${g.year}-${String(g.month).padStart(2, "0")}`)}
        rows={rows}
        emailReady={emailConfigured(company?.senderEmail)}
        emailHint={emailSetupHint(company?.senderEmail)}
        canManage={user.permissions.canManageFinance}
      />
    </>
  );
}
