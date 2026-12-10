/**
 * Which building a supplier's invoice belongs to, wherever it was uploaded:
 * by the buyer company's code, the object's address, or the client code learnt
 * from earlier invoices (SupplierAccount). The buyer's own address (a company's
 * seat, which may be another building's address) is never used.
 */
import type { Supplier } from "@prisma/client";
import { prisma } from "@/lib/prisma";

export type SupplierIdentity = {
  /** The supplier's client code („Kliento kodas“), when printed. */
  code: string | null;
  /** The object addresses on it, as „street number“ (folded). */
  addresses: string[];
  /** Every company code printed on it (the buyer's among the supplier's own). */
  legalCodes: string[];
  /** Every VAT code printed on it, without spaces („LT100013379714“). */
  vatCodes: string[];
};

const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase();

/** „Kaminkelio g. 29-B3-06“, „Eišiškių pl. 47, Vilnius“ → „kaminkelio g 29“, „eisiskiu pl 47“. */
export function addressKey(raw: string): string | null {
  const m = /([\p{L}][\p{L}-]*(?:\s+[\p{L}][\p{L}-]*)?)\s+(g|pl|pr|al|skg|a|tak|kel)\.?\s*(\d+[a-z]?)\b/iu.exec(fold(raw));
  return m ? `${m[1].replace(/\s+/g, " ")} ${m[2]} ${m[3]}` : null;
}

const pick = (text: string, re: RegExp) => re.exec(text)?.[1] ?? null;
const all = (text: string, re: RegExp) => [...text.matchAll(re)].map((m) => addressKey(m[1])).filter((a): a is string => !!a);

export function supplierIdentity(supplier: Supplier, text: string): SupplierIdentity {
  let code: string | null = null;
  let addresses: string[] = [];
  if (supplier === "ESO") {
    code = pick(text, /Kliento kodas:?\s+([A-Z0-9]+)/);
    // The invoice: the object's address under the buyer's codes; the statement: each object's.
    const head = /Kliento kodas[^\n]*\n(?:[^\n]*\n){0,3}?\s*([^\n]*\b(?:g|pl|pr|al)\.\s*\d+[^\n]*)/.exec(text);
    addresses = [...(head ? [addressKey(head[1])].filter((a): a is string => !!a) : []), ...all(text, /Obj\. Nr\.:[^\n]*?\s{2,}([^\n]*\b(?:g|pl|pr|al)\.\s*\d+[^\n]*)$/gm)];
  } else if (supplier === "ENEFIT") {
    code = pick(text, /Kliento numeris\s+(\d+)/);
    addresses = all(text, /Objekto adresas:\s*([^\n]+?)(?:\s+Objekto numeris|$)/gm);
  } else if (supplier === "MIESTO_GIJOS") {
    code = pick(text, /Kliento kodas\s+([A-Z0-9]+)/);
    addresses = all(text, /Objekto adresas\s+([^\n]+?)(?:\s{2,}|$)/gm);
  } else if (supplier === "VILNIAUS_VANDENYS") {
    code = pick(text, /Kliento kodas\s+(\d+)/) ?? pick(text, /Pirkėjo Nr\.\s+(\d+)/);
    addresses = all(text, /Objekto adresas\s+([^\n]+?)(?:\s{2,}|$)/gm);
  }
  const legalCodes = [...new Set([...text.matchAll(/Įmonės kodas:?\s+(\d{7,9})\b/g)].map((m) => m[1]))];
  const vatCodes = [...new Set([...text.matchAll(/\bLT\s?(\d{3}\s?\d{3}\s?\d{3}(?:\s?\d{3})?)\b/g)].map((m) => `LT${m[1].replace(/\s/g, "")}`))];
  return { code, addresses: [...new Set(addresses)], legalCodes, vatCodes };
}

export type SupplierRoute = { buildingId: string; why: string | null };

/**
 * The building of an invoice uploaded in `uploadedIn`, of `candidates` (the
 * buildings the user may manage suppliers of): the buyer company's building,
 * else the only one with the object's address, else the one learnt for the
 * client code, else where uploaded.
 */
export async function routeSupplierInvoice(
  organizationId: string,
  supplier: Supplier,
  identity: SupplierIdentity,
  uploadedIn: string,
  candidates: Array<{ id: string; name: string; address: string }>
): Promise<SupplierRoute> {
  const byId = new Map(candidates.map((b) => [b.id, b]));
  if (identity.legalCodes.length || identity.vatCodes.length) {
    const vat = new Set(identity.vatCodes);
    const companies = (
      await prisma.company.findMany({
        where: { organizationId, OR: [{ legalCode: { not: null } }, { vatCode: { not: null } }] },
        select: { name: true, buildingId: true, legalCode: true, vatCode: true },
      })
    ).filter(
      (c) =>
        (c.legalCode && identity.legalCodes.includes(c.legalCode.replace(/\s/g, ""))) ||
        (c.vatCode && vat.has(c.vatCode.replace(/\s/g, "").toUpperCase()))
    );
    const buildings = new Set(companies.map((c) => c.buildingId));
    const only = buildings.size === 1 ? [...buildings][0] : null;
    if (only && byId.has(only)) return { buildingId: only, why: `pirkėjo įmonę ${companies[0].name}` };
  }
  const byAddress = candidates.filter((b) => {
    const k = addressKey(b.address);
    return k !== null && identity.addresses.some((a) => a === k || a.endsWith(` ${k}`));
  });
  if (byAddress.length === 1) return { buildingId: byAddress[0].id, why: `objekto adresą ${byAddress[0].address}` };
  if (identity.code) {
    const known = await prisma.supplierAccount.findUnique({
      where: { organizationId_supplier_code: { organizationId, supplier, code: identity.code } },
    });
    if (known && byId.has(known.buildingId)) return { buildingId: known.buildingId, why: `kliento kodą ${identity.code}` };
  }
  return { buildingId: uploadedIn, why: null };
}

/** Remembers the client code's building, so its next invoices go there. */
export async function learnSupplierAccount(organizationId: string, supplier: Supplier, code: string | null, buildingId: string) {
  if (!code) return;
  await prisma.supplierAccount.upsert({
    where: { organizationId_supplier_code: { organizationId, supplier, code } },
    create: { organizationId, supplier, code, buildingId },
    update: { buildingId },
  });
}
