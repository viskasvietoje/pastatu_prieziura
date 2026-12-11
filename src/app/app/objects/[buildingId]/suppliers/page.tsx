import { notFound } from "next/navigation";
import { requireUser } from "@/lib/current-user";
import { requireBuilding } from "@/lib/building-guard";
import { prisma } from "@/lib/prisma";
import { BuildingHeader } from "@/components/building-header";
import { lastFinalMonth } from "@/lib/tariffs/sync";
import { supplierBuyers } from "@/lib/companies";
import { SuppliersView, type SupplierInvoiceRow } from "./suppliers-view";

export default async function SuppliersPage({
  params,
  searchParams,
}: {
  params: Promise<{ buildingId: string }>;
  searchParams: Promise<{ company?: string }>;
}) {
  const { buildingId } = await params;
  const { company: companyParam } = await searchParams;
  const user = await requireUser();
  if (!user.permissions.canViewSuppliers) notFound();
  const building = await requireBuilding(user, buildingId);

  // The building's buyer companies (UAB E47, UAB Osas): the first one's invoices are kept with buyer "".
  const buyers = await prisma.company.findMany(supplierBuyers(user.organizationId, buildingId));
  const active = buyers.find((c) => c.id === companyParam) ?? buyers[0] ?? null;
  const buyer = !active || active.id === buyers[0]?.id ? "" : active.id;
  const invoices = await prisma.supplierInvoice.findMany({ where: { buildingId, buyer }, orderBy: [{ year: "desc" }, { month: "desc" }] });
  const rows: SupplierInvoiceRow[] = invoices.map((i) => ({
    id: i.id,
    supplier: i.supplier,
    year: i.year,
    month: i.month,
    number: i.number,
    issueDate: i.issueDate ? i.issueDate.toISOString().slice(0, 10) : null,
    netMilli: i.netMilli,
    vatMilli: i.vatMilli,
    totalMilli: i.totalMilli,
    powerFeeNetMilli: i.powerFeeNetMilli,
    kwh: i.kwh,
    quantity: i.quantity,
    note: i.note,
    hasPdf: Boolean(i.pdfKey?.startsWith("b2:")),
    lineCount: Array.isArray(i.lines) ? i.lines.length : 0,
  }));
  const last = lastFinalMonth();
  // The latest kept ESO statement of each month: its scan opens from the ESO invoice.
  const esoScans: Record<string, string> = {};
  if (user.permissions.canManageSuppliers) {
    for (const st of await prisma.esoStatement.findMany({
      where: { buildingId, ...(buyer ? { id: "" } : {}) },
      select: { id: true, year: true, month: true },
      orderBy: { createdAt: "asc" },
    })) {
      esoScans[`${st.year}-${st.month}`] = st.id;
    }
  }

  return (
    <>
      <BuildingHeader name={building.name} logoDataUrl={building.logoDataUrl} subtitle={`${building.address}, ${building.city}`} />
      <SuppliersView
        buildingId={buildingId}
        invoices={rows}
        lastMonth={last}
        canEdit={user.permissions.canManageSuppliers}
        esoScans={esoScans}
        companies={buyers.map((c) => ({ id: c.id, name: c.name, code: c.legalCode }))}
        activeCompanyId={active?.id ?? null}
        buyer={buyer}
      />
    </>
  );
}
