import type { NextRequest } from "next/server";
import { canAccessBuilding, getCurrentUser } from "@/lib/current-user";
import { computeInvoiceDrafts } from "@/lib/invoicing/compute";
import { documentFor, loadCompany, todayVilnius } from "@/lib/invoicing/issue";
import { invoiceHtml } from "@/lib/invoicing/template";

/** The invoice as it would be written now (HTML, marked "PERŽIŪRA"); nothing is saved. */
export async function GET(request: NextRequest, ctx: { params: Promise<{ buildingId: string }> }) {
  const { buildingId } = await ctx.params;
  const user = await getCurrentUser();
  if (!user) return new Response("Neprisijungta", { status: 401 });
  if (!user.permissions.canViewFinance || !canAccessBuilding(user, buildingId)) return new Response("Nėra teisės", { status: 403 });
  const q = request.nextUrl.searchParams;
  const year = Number(q.get("y"));
  const month = Number(q.get("m"));
  const company = await loadCompany(user.organizationId, q.get("company") ?? "");
  if (!company || !Number.isInteger(year) || !(month >= 1 && month <= 12)) return new Response("Nerasta", { status: 404 });

  const drafts = await computeInvoiceDrafts(buildingId, company, year, month);
  const d = drafts.find((x) => x.unitId === q.get("unit"));
  if (!d) return new Response("Nerasta", { status: 404 });
  const doc = documentFor(company, d, year, month, {
    numberLabel: d.existing?.label ?? null,
    issueDate: todayVilnius(),
    watermark: "PERŽIŪRA",
  });
  if (!doc) {
    const why = d.issues.map((i) => i.text).join("; ") || "Trūksta duomenų";
    return new Response(`Sąskaitos paskaičiuoti negalima: ${why}`, { status: 409, headers: { "Content-Type": "text/plain; charset=utf-8" } });
  }
  return new Response(await invoiceHtml(doc), {
    headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" },
  });
}
