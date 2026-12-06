import type { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { canAccessBuilding, getCurrentUser } from "@/lib/current-user";
import { getObject } from "@/lib/storage/b2";

/** A supplier invoice's PDF, for users who may see the building's supplier invoices. */
export async function GET(request: NextRequest, ctx: { params: Promise<{ invoiceId: string }> }) {
  const { invoiceId } = await ctx.params;
  const user = await getCurrentUser();
  if (!user) return new Response("Neprisijungta", { status: 401 });
  if (!user.permissions.canViewSuppliers) return new Response("Nėra teisės", { status: 403 });

  const inv = await prisma.supplierInvoice.findUnique({
    where: { id: invoiceId },
    select: {
      pdfKey: true,
      supplier: true,
      number: true,
      year: true,
      month: true,
      buildingId: true,
      building: { select: { organizationId: true } },
    },
  });
  if (!inv || inv.building.organizationId !== user.organizationId || !canAccessBuilding(user, inv.buildingId) || !inv.pdfKey?.startsWith("b2:")) {
    return new Response("Nerasta", { status: 404 });
  }

  const name = `${inv.supplier}_${inv.year}-${String(inv.month).padStart(2, "0")}${inv.number ? `_${inv.number}` : ""}.pdf`;
  const headers = new Headers({
    "Content-Type": "application/pdf",
    "Content-Disposition": `${request.nextUrl.searchParams.has("download") ? "attachment" : "inline"}; filename="${name.replace(/[^\w.-]/g, "_")}"`,
    "Cache-Control": "private, max-age=600",
    "X-Content-Type-Options": "nosniff",
  });
  try {
    const obj = await getObject(inv.pdfKey.slice(3));
    if (!obj.Body) return new Response("Nerasta", { status: 404 });
    if (obj.ContentLength) headers.set("Content-Length", String(obj.ContentLength));
    return new Response(obj.Body.transformToWebStream(), { headers });
  } catch (err) {
    console.error(`Tiekėjo sąskaitos ${invoiceId} PDF nepavyko gauti:`, err);
    return new Response("PDF šiuo metu nepasiekiamas", { status: 502 });
  }
}
