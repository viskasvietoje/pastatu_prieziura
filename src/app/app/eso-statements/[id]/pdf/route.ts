import { prisma } from "@/lib/prisma";
import { canAccessBuilding, getCurrentUser } from "@/lib/current-user";
import { loadInvoicePdf } from "@/lib/storage/invoice-pdf";

/** An uploaded ESO statement, as it was. Only for those who may upload supplier invoices. */
export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  const { id } = await ctx.params;
  const user = await getCurrentUser();
  if (!user) return new Response("Neprisijungta", { status: 401 });
  if (!user.permissions.canManageSuppliers) return new Response("Nėra teisės", { status: 403 });
  const st = await prisma.esoStatement.findUnique({
    where: { id },
    select: { pdfKey: true, fileName: true, buildingId: true, building: { select: { organizationId: true } } },
  });
  if (!st || st.building.organizationId !== user.organizationId || !canAccessBuilding(user, st.buildingId) || !st.pdfKey) {
    return new Response("Nerasta", { status: 404 });
  }
  try {
    const bytes = await loadInvoicePdf(st.pdfKey);
    if (!bytes) return new Response("Nerasta", { status: 404 });
    const ascii = st.fileName.normalize("NFD").replace(/[^\w.-]+/g, "_");
    return new Response(new Uint8Array(bytes), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Length": String(bytes.byteLength),
        "Content-Disposition": `inline; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(st.fileName)}`,
        "Cache-Control": "private, max-age=3600",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (err) {
    console.error(`ESO išklotinės ${id} PDF nepavyko gauti:`, err);
    return new Response("PDF šiuo metu nepasiekiamas", { status: 502 });
  }
}
