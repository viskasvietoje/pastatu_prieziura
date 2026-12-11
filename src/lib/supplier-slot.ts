import type { Supplier } from "@prisma/client";
import { prisma } from "@/lib/prisma";

/**
 * Where an invoice of a supplier for a month goes: a month may have several
 * (UAB E47 gets two ESO invoices), told apart by their number and summed.
 * The same number again replaces that invoice; an entry without a number (from
 * the sheet, typed in) is replaced by the first numbered one; any other number
 * is one more invoice of the month.
 */
export async function supplierSlot(p: { buildingId: string; supplier: Supplier; year: number; month: number; buyer: string; number: string | null }) {
  const month = await prisma.supplierInvoice.findMany({
    where: { buildingId: p.buildingId, supplier: p.supplier, year: p.year, month: p.month, buyer: p.buyer },
    orderBy: { createdAt: "asc" },
  });
  const norm = (n: string | null) => (n ?? "").replace(/\s+/g, " ").trim().toUpperCase();
  const same = p.number ? month.find((i) => norm(i.number) === norm(p.number)) : undefined;
  const placeholder = month.find((i) => !i.number);
  const existing = same ?? placeholder ?? (month.length && !p.number ? month[0] : undefined) ?? null;
  const docKey = existing
    ? existing.docKey
    : month.some((i) => i.docKey === "")
      ? (p.number ?? `n${Date.now()}`)
      : "";
  return { existing, docKey, others: month.filter((i) => i.id !== existing?.id) };
}
