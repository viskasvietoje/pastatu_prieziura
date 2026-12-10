import type { NextRequest } from "next/server";
import { canAccessBuilding, getCurrentUser } from "@/lib/current-user";
import { prisma } from "@/lib/prisma";
import { computeDrafts } from "@/lib/invoicing/compute";
import { documentFor, expectedNumbers, loadCompany, numberLabel, todayVilnius } from "@/lib/invoicing/issue";
import { invoiceHtml, type InvoiceDocument } from "@/lib/invoicing/template";

const html = async (doc: InvoiceDocument) =>
  new Response(await invoiceHtml(doc), {
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  });

/**
 * The invoice as it would be written now (HTML, marked "PERŽIŪRA"); nothing is
 * saved. Always shown — missing figures print as „—“, as on the old system.
 * With `invoice=<id>`: a written invoice without a PDF (old system), from its stored lines.
 */
export async function GET(request: NextRequest, ctx: { params: Promise<{ buildingId: string }> }) {
  const { buildingId } = await ctx.params;
  const user = await getCurrentUser();
  if (!user) return new Response("Neprisijungta", { status: 401 });
  if (!user.permissions.canViewFinance || !canAccessBuilding(user, buildingId)) return new Response("Nėra teisės", { status: 403 });
  const q = request.nextUrl.searchParams;
  const year = Number(q.get("y"));
  const month = Number(q.get("m"));
  const company = await loadCompany(user.organizationId, q.get("company") ?? "", buildingId);
  if (!company || !Number.isInteger(year) || !(month >= 1 && month <= 12)) return new Response("Nerasta", { status: 404 });

  const invoiceId = q.get("invoice");
  if (invoiceId) {
    const inv = await prisma.invoice.findFirst({
      where: { id: invoiceId, buildingId, companyId: company.id },
      include: { lines: { orderBy: { sortOrder: "asc" } }, unit: true, occupant: true },
    });
    if (!inv) return new Response("Nerasta", { status: 404 });
    const isCompany = inv.occupant ? inv.occupant.ownerType === "COMPANY" || Boolean(inv.occupant.companyCode) : inv.unit.ownerType === "COMPANY";
    const issueDate = (inv.issueDate ?? inv.createdAt).toISOString().slice(0, 10);
    return html({
      kind: inv.kind,
      company,
      numberLabel: inv.series && inv.number !== null ? numberLabel(inv.series, inv.number) : null,
      year: inv.year,
      month: inv.month,
      issueDate,
      dueDate: inv.dueDate ? inv.dueDate.toISOString().slice(0, 10) : issueDate,
      code: inv.unit.projectNumber ?? inv.unit.number,
      area: inv.unit.area,
      payerName: (inv.occupant ? inv.occupant.name : inv.unit.ownerName) ?? "",
      payerCompany: isCompany
        ? {
            code: (inv.occupant ? inv.occupant.companyCode : inv.unit.ownerCompanyCode) ?? null,
            vatCode: (inv.occupant ? inv.occupant.vatCode : inv.unit.ownerVatCode) ?? null,
            address: (inv.occupant ? inv.occupant.address : inv.unit.ownerAddress) ?? null,
          }
        : null,
      lines: inv.lines.map((l) => ({
        name: l.name,
        unitLabel: l.unitLabel,
        service: l.service ?? "OTHER",
        quantity: l.quantity,
        priceMicro: l.priceMicro,
        sumMilli: l.sumMilli,
        priceDecimals: l.service === "ELECTRICITY" || l.service === "HEATING" ? 3 : 2,
        note: l.note,
      })),
      vatRate: inv.vatRate,
      totalMilli: inv.totalMilli,
      vatMilli: inv.vatMilli,
      grandTotalMilli: inv.grandTotalMilli,
      openingBalanceMilli: inv.openingBalanceMilli,
      payableMilli: inv.payableMilli,
      watermark: "KOPIJA",
    });
  }

  const drafts = await computeDrafts(q.get("kind") === "RENT" ? "RENT" : "UTILITIES", buildingId, company, year, month);
  const d = drafts.find((x) => x.unitId === q.get("unit"));
  if (!d) return new Response("Nerasta", { status: 404 });
  return html(
    documentFor(company, d, year, month, {
      // Not written yet: the number it would get now.
      numberLabel: d.existing?.label ?? (await expectedNumbers(company.id, drafts)).get(d.unitId) ?? null,
      issueDate: todayVilnius(),
      watermark: "PERŽIŪRA",
    })
  );
}
