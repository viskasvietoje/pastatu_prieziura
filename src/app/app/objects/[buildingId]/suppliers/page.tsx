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
  if (!user.permissions.canViewSuppliers) notFound();
  const building = await requireBuilding(user, buildingId);

  const invoices = await prisma.supplierInvoice.findMany({ where: { buildingId }, orderBy: [{ year: "desc" }, { month: "desc" }] });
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
  // The latest kept ESO statement of each month: its scan opens from the ESO invoice.
  const esoScans: Record<string, string> = {};
  if (user.permissions.canManageSuppliers) {
    for (const st of await prisma.esoStatement.findMany({
      where: { buildingId },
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
      />
    </>
  );
}
