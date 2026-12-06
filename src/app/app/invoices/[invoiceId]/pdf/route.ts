import type { NextRequest } from "next/server";
import { prisma } from "@/lib/prisma";
import { canAccessBuilding, getCurrentUser } from "@/lib/current-user";
import { getObject } from "@/lib/storage/b2";
import { downloadDriveFile, driveFileId } from "@/lib/storage/drive";
import { loadInvoicePdf } from "@/lib/storage/invoice-pdf";

/**
 * An invoice PDF, shown inline (or downloaded with ?download=1). The bucket is
 * private; this checks the user may see the building's finances first.
 */
export async function GET(request: NextRequest, ctx: { params: Promise<{ invoiceId: string }> }) {
  const { invoiceId } = await ctx.params;
  const user = await getCurrentUser();
  if (!user) return new Response("Neprisijungta", { status: 401 });
  if (!user.permissions.canViewFinance) return new Response("Nėra teisės", { status: 403 });

  const invoice = await prisma.invoice.findUnique({
    where: { id: invoiceId },
    select: {
      pdfKey: true,
      series: true,
      number: true,
      year: true,
      month: true,
      buildingId: true,
      building: { select: { organizationId: true } },
      unit: { select: { projectNumber: true, number: true } },
    },
  });
  if (
    !invoice ||
    invoice.building.organizationId !== user.organizationId ||
    !canAccessBuilding(user, invoice.buildingId) ||
    !invoice.pdfKey
  ) {
    return new Response("Nerasta", { status: 404 });
  }

  const name =
    (invoice.series && invoice.number !== null ? `${invoice.series}-${invoice.number}` : "saskaita") +
    `_${invoice.unit.projectNumber ?? invoice.unit.number}_${invoice.year}-${String(invoice.month).padStart(2, "0")}.pdf`;
  const headers = new Headers({
    "Content-Type": "application/pdf",
    "Content-Disposition": `${request.nextUrl.searchParams.has("download") ? "attachment" : "inline"}; filename="${name.replace(/[^\w.-]/g, "_")}"`,
    "Cache-Control": "private, max-age=600",
    "X-Content-Type-Options": "nosniff",
  });

  try {
    if (invoice.pdfKey.startsWith("b2:")) {
      const obj = await getObject(invoice.pdfKey.slice(3));
      if (!obj.Body) return new Response("Nerasta", { status: 404 });
      if (obj.ContentLength) headers.set("Content-Length", String(obj.ContentLength));
      return new Response(obj.Body.transformToWebStream(), { headers });
    }
    if (invoice.pdfKey.startsWith("file:")) {
      const bytes = await loadInvoicePdf(invoice.pdfKey);
      if (!bytes) return new Response("Nerasta", { status: 404 });
      headers.set("Content-Length", String(bytes.byteLength));
      return new Response(new Uint8Array(bytes), { headers });
    }
    const fileId = driveFileId(invoice.pdfKey);
    if (fileId) {
      const bytes = await downloadDriveFile(fileId);
      headers.set("Content-Length", String(bytes.byteLength));
      return new Response(Buffer.from(bytes), { headers });
    }
  } catch (err) {
    console.error(`Sąskaitos ${invoiceId} PDF nepavyko gauti:`, err);
    return new Response("PDF šiuo metu nepasiekiamas", { status: 502 });
  }
  return new Response("Nerasta", { status: 404 });
}
