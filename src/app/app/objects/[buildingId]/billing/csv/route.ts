import type { NextRequest } from "next/server";
import { buildingCompanies } from "@/lib/companies";
import { canAccessBuilding, getCurrentUser } from "@/lib/current-user";
import { prisma } from "@/lib/prisma";
import { centasCsv } from "@/lib/invoicing/centas-csv";

const natural = (a: string, b: string) => a.localeCompare(b, "lt", { numeric: true, sensitivity: "base" });

/** "Atsisiųsti CSV": the month's written invoices of sold units for the Centas import. */
export async function GET(request: NextRequest, ctx: { params: Promise<{ buildingId: string }> }) {
  const { buildingId } = await ctx.params;
  const user = await getCurrentUser();
  if (!user) return new Response("Neprisijungta", { status: 401 });
  if (!user.permissions.canViewFinance || !canAccessBuilding(user, buildingId)) return new Response("Nėra teisės", { status: 403 });
  const q = request.nextUrl.searchParams;
  const m = /^(\d{4})-(\d{2})$/.exec(q.get("period") ?? "");
  const company = await prisma.company.findFirst({
    where: { id: q.get("company") ?? "", ...buildingCompanies(user.organizationId, buildingId) },
    select: { id: true, seriesSold: true },
  });
  if (!m || !company) return new Response("Nerasta", { status: 404 });

  const invoices = company.seriesSold
    ? await prisma.invoice.findMany({
        where: { buildingId, companyId: company.id, year: Number(m[1]), month: Number(m[2]), series: company.seriesSold },
        include: {
          occupant: { select: { name: true } },
          unit: { select: { projectNumber: true, number: true, ownerName: true } },
        },
      })
    : [];
  invoices.sort((a, b) => natural(a.unit.projectNumber ?? a.unit.number, b.unit.projectNumber ?? b.unit.number));
  const csv = centasCsv(
    invoices.map((i) => ({
      clientName: i.occupant?.name ?? i.unit.ownerName ?? "",
      issueDate: i.issueDate,
      dueDate: i.dueDate,
      totalMilli: i.totalMilli,
      vatMilli: i.vatMilli,
      grandTotalMilli: i.grandTotalMilli,
      openingBalanceMilli: i.openingBalanceMilli,
      number: i.series && i.number !== null ? `${i.series} ${i.number}` : "",
    }))
  );

  // Date and time in the name: a fresh download never takes an older file's name.
  const now = new Intl.DateTimeFormat("sv-SE", { timeZone: "Europe/Vilnius", dateStyle: "short", timeStyle: "medium" })
    .format(new Date())
    .replace(/-/g, ".")
    .replace(" ", "_")
    .replace(/:/g, "");
  return new Response(new Uint8Array(csv), {
    headers: {
      "Content-Type": "text/csv; charset=windows-1257",
      "Content-Disposition": `attachment; filename="Centas_${now}.csv"`,
      "Cache-Control": "no-store, must-revalidate",
    },
  });
}
