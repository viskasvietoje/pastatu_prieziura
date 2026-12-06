import type { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { canAccessBuilding, getCurrentUser } from "@/lib/current-user";
import { loadInvoicePdf } from "@/lib/storage/invoice-pdf";

/** The uploaded bank statement, as it was (inline, or ?download=1). */
export async function GET(request: NextRequest, ctx: { params: Promise<{ statementId: string }> }) {
  const { statementId } = await ctx.params;
  const user = await getCurrentUser();
  if (!user) return new Response("Neprisijungta", { status: 401 });
  if (!user.permissions.canViewFinance) return new Response("Nėra teisės", { status: 403 });
  const st = await prisma.bankStatement.findUnique({
    where: { id: statementId },
    select: { pdfKey: true, fileName: true, buildingId: true, company: { select: { organizationId: true } } },
  });
  if (!st || st.company.organizationId !== user.organizationId || !canAccessBuilding(user, st.buildingId) || !st.pdfKey) {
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
        "Content-Disposition": `${request.nextUrl.searchParams.has("download") ? "attachment" : "inline"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(st.fileName)}`,
        "Cache-Control": "private, max-age=3600",
        "X-Content-Type-Options": "nosniff",
      },
    });
  } catch (err) {
    console.error(`Banko išrašo ${statementId} PDF nepavyko gauti:`, err);
    return new Response("PDF šiuo metu nepasiekiamas", { status: 502 });
  }
}
