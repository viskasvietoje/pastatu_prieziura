import { notFound } from "next/navigation";
import { requireUser } from "@/lib/current-user";
import { requireBuilding } from "@/lib/building-guard";
import { prisma } from "@/lib/prisma";
import { BuildingHeader } from "@/components/building-header";
import { lastFinalMonth } from "@/lib/tariffs/sync";
import { SuppliersView, type SupplierInvoiceRow } from "./suppliers-view";

export default async function SuppliersPage({ params }: { params: Promise<{ buildingId: string }> }) {
  const { buildingId } = await params;
  const user = await requireUser();
  if (!user.permissions.canViewFinance) notFound();
  const building = await requireBuilding(user, buildingId);

  const [invoices, tariffs] = await Promise.all([
    prisma.supplierInvoice.findMany({ where: { buildingId }, orderBy: [{ year: "desc" }, { month: "desc" }] }),
    prisma.tariffMonth.findMany({ where: { buildingId, electricityMicro: { not: null } }, select: { year: true, month: true, electricityMicro: true } }),
  ]);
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
  }));
  const last = lastFinalMonth();

  return (
    <>
      <BuildingHeader name={building.name} logoDataUrl={building.logoDataUrl} subtitle={`${building.address}, ${building.city}`} />
      <SuppliersView
        buildingId={buildingId}
        invoices={rows}
        electricity={tariffs.map((t) => ({ year: t.year, month: t.month, priceMicro: t.electricityMicro! }))}
        lastMonth={last}
        canEdit={user.permissions.canManageFinance}
      />
    </>
  );
}
