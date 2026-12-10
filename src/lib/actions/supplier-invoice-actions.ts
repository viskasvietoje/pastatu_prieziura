"use server";

import { revalidatePath } from "next/cache";
import type { Supplier, SupplierInvoice } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireUser, canAccessBuilding, type CurrentUser } from "@/lib/current-user";
import { logAction } from "@/lib/audit";
import { b2Config, putObject } from "@/lib/storage/b2";
import { NO_PDFTOTEXT, pdfToText } from "@/lib/pdf-text";
import { parseSupplierPdfText, type ParsedSupplierPdf } from "@/lib/supplier-pdf";
import { parseHeatAllocations } from "@/lib/heat-allocation";
import { heatScanOf, type HeatScan } from "@/lib/heat-scan";
import { learnSupplierAccount, routeSupplierInvoice, supplierIdentity } from "@/lib/supplier-route";
import { parseEsoText } from "@/lib/eso-parser";
import { storeEsoStatement } from "@/lib/eso-statements";
import { ESO_TOLERANCE_MILLI, QUANTITY_UNIT, SUPPLIERS, supplierName, supplierPdfKey } from "@/lib/suppliers";
import { priceSentence, recomputeElectricityPrice, storeCommonPowerFee } from "@/lib/tariffs/electricity-price";

export type SupplierActionResult = {
  error?: string;
  success?: string;
  warning?: string;
  /** An ESO statement was kept: its scan (meters read) can be shown. */
  esoScanId?: string;
  /** A Miesto gijos invoice with the flats' heat: to check and approve. */
  heatScan?: HeatScan;
};

const ym = (y: number, m: number) => `${y}-${String(m).padStart(2, "0")}`;
const eur = (milli: number | null | undefined) =>
  milli == null ? "—" : `${(milli / 1000).toLocaleString("lt-LT", { minimumFractionDigits: 2, maximumFractionDigits: 2 })} €`;
const actor = (u: CurrentUser) => ({ id: u.id, name: u.name, organizationId: u.organizationId });

async function guard(buildingId: string) {
  const user = await requireUser();
  if (!user.permissions.canManageSuppliers || !canAccessBuilding(user, buildingId)) return { error: "Neturite teisės keisti tiekėjų sąskaitų." } as const;
  const building = await prisma.building.findFirst({
    where: { id: buildingId, organizationId: user.organizationId },
    select: { id: true, name: true },
  });
  if (!building) return { error: "Objektas nerastas." } as const;
  return { user, building } as const;
}

function revalidate(buildingId: string) {
  revalidatePath(`/app/objects/${buildingId}/suppliers`);
  revalidatePath(`/app/objects/${buildingId}/tariffs`);
}

async function storePdf(buildingId: string, supplier: Supplier, year: number, month: number, number: string | null, bytes: Uint8Array) {
  if (!b2Config()) return { warning: "PDF neišsaugotas: Backblaze B2 nesukonfigūruotas." };
  const key = supplierPdfKey(buildingId, supplier, year, month, number);
  try {
    await putObject(key, bytes, "application/pdf");
    return { pdfKey: `b2:${key}` };
  } catch (err) {
    console.error("Tiekėjo sąskaitos PDF nepavyko įkelti:", err);
    return { warning: "PDF nepavyko įkelti į saugyklą — sumos įrašytos be failo." };
  }
}

/** After an ESO or Enefit invoice changes: the electricity price, as a message. */
async function priceNote(buildingId: string, supplier: Supplier, year: number, month: number) {
  if (supplier !== "ESO" && supplier !== "ENEFIT") return "";
  return ` ${priceSentence(ym(year, month), await recomputeElectricityPrice(buildingId, year, month))}`;
}

/** Differences between the ESO invoice and the statement (išklotinė), as text. */
function esoDifferences(inv: SupplierInvoice, s: ParsedSupplierPdf): string[] {
  const out: string[] = [];
  const money: Array<[string, number | null, number | null]> = [
    ["suma be PVM", inv.netMilli, s.netMilli],
    ["PVM", inv.vatMilli, s.vatMilli],
    ["suma su PVM", inv.totalMilli, s.totalMilli],
    ["galios dedamoji", inv.powerFeeNetMilli, s.powerFeeNetMilli],
  ];
  // ESO rounds per object: differences of a few cents are not a mismatch.
  for (const [label, a, b] of money) if (a !== null && b !== null && Math.abs(a - b) > ESO_TOLERANCE_MILLI) out.push(`${label}: sąskaitoje ${eur(a)}, išklotinėje ${eur(b)}`);
  if (inv.kwh !== null && s.kwh !== null && inv.kwh !== s.kwh) out.push(`kWh: sąskaitoje ${inv.kwh}, išklotinėje ${s.kwh}`);
  return out;
}

/**
 * One uploaded PDF: an ESO or Enefit invoice is stored (replacing that month's),
 * an ESO statement is checked against the stored ESO invoice.
 */
export async function uploadSupplierPdfAction(uploadedIn: string, fd: FormData): Promise<SupplierActionResult> {
  const ctx = await guard(uploadedIn);
  if ("error" in ctx) return { error: ctx.error };
  const { user } = ctx;
  const file = fd.get("pdf");
  if (!(file instanceof File) || file.size === 0) return { error: "Pasirinkite PDF failą." };
  const bytes = new Uint8Array(await file.arrayBuffer());

  let parsed: ParsedSupplierPdf | null;
  let text = "";
  try {
    text = await pdfToText(bytes);
    parsed = parseSupplierPdfText(text);
  } catch (err) {
    return { error: (err as NodeJS.ErrnoException).code === "ENOENT" ? NO_PDFTOTEXT : `${file.name}: nepavyko perskaityti PDF.` };
  }
  if (!parsed) {
    return {
      error: `${file.name}: neatpažinau sąskaitos (automatiškai skaitomos ESO, Enefit, Miesto gijų ir Vilniaus vandenų sąskaitos). Įveskite ją ranka („Nauja sąskaita“).`,
    };
  }
  const { supplier, year, month } = parsed;
  // Whichever building it was uploaded in, it goes to the one it is for.
  const identity = supplierIdentity(supplier, text);
  const candidates = (
    await prisma.building.findMany({
      where: { organizationId: user.organizationId },
      select: { id: true, name: true, address: true },
    })
  ).filter((b) => canAccessBuilding(user, b.id));
  const route = await routeSupplierInvoice(user.organizationId, supplier, identity, uploadedIn, candidates);
  const buildingId = route.buildingId;
  const building = candidates.find((b) => b.id === buildingId) ?? ctx.building;
  await learnSupplierAccount(user.organizationId, supplier, identity.code, buildingId);
  const moved = buildingId !== uploadedIn ? `Įkelta į objektą „${building.name}“ (atpažinta pagal ${route.why}). ` : "";
  if (moved) revalidate(uploadedIn);
  // An ESO statement (išklotinė) lists every unit's meter: keep it for its scan.
  let esoScanId: string | undefined;
  if (parsed.kind === "statement") {
    try {
      esoScanId = await storeEsoStatement({
        buildingId,
        userName: user.name,
        fileName: file.name,
        bytes,
        text,
        year,
        month,
        series: parseEsoText(text).series ?? null,
      });
    } catch (err) {
      console.error("ESO statement not kept", err);
    }
  }
  const where = { buildingId_supplier_year_month: { buildingId, supplier, year, month } };
  const existing = await prisma.supplierInvoice.findUnique({ where });
  // The stairwells' and parking's power charge, for the common electricity.
  if (parsed.powerFees?.length) await storeCommonPowerFee(buildingId, year, month, parsed.powerFees);

  if (parsed.kind === "statement" && existing && !existing.note?.includes("lapo")) {
    const diffs = esoDifferences(existing, parsed);
    return diffs.length
      ? { esoScanId, warning: `${moved}${file.name}: ESO išklotinė ${ym(year, month)} NESUTAMPA su sąskaita — ${diffs.join("; ")}.` }
      : { esoScanId, success: `${moved}${file.name}: ESO išklotinė ${ym(year, month)} sutampa su sąskaita ${existing.number ?? ""} (${eur(existing.totalMilli)}).` };
  }

  // An invoice arriving after its statement: say whether they agree.
  const check =
    parsed.kind === "invoice" && existing?.note === "Iš ESO išklotinės" ? esoDifferences(existing, parsed) : [];

  const stored = await storePdf(buildingId, supplier, year, month, parsed.number, bytes);
  const data = {
    number: parsed.number,
    issueDate: parsed.issueDate ? new Date(`${parsed.issueDate}T00:00:00Z`) : null,
    netMilli: parsed.netMilli,
    vatMilli: parsed.vatMilli,
    totalMilli: parsed.totalMilli,
    powerFeeNetMilli: parsed.powerFeeNetMilli,
    kwh: parsed.kwh,
    quantity: parsed.quantity,
    note: parsed.kind === "statement" ? "Iš ESO išklotinės" : null,
    ...("pdfKey" in stored ? { pdfKey: stored.pdfKey } : {}),
  };
  await prisma.supplierInvoice.upsert({ where, create: { buildingId, supplier, year, month, ...data }, update: data });
  const what =
    `${supplierName(supplier)} ${ym(year, month)}${parsed.number ? ` (${parsed.number})` : ""}: ` +
    `be PVM ${eur(parsed.netMilli)}, PVM ${eur(parsed.vatMilli)}, su PVM ${eur(parsed.totalMilli)}` +
    (parsed.powerFeeNetMilli !== null ? `, galios dedamoji ${eur(parsed.powerFeeNetMilli)}` : "") +
    (supplier === "ESO" && parsed.kwh !== null ? `, ${parsed.kwh} kWh` : "") +
    (parsed.quantity !== null ? `, ${parsed.quantity} ${QUANTITY_UNIT[supplier] ?? ""}` : "");
  await logAction(actor(user), "supplier.invoice", `${building.name}: ${existing ? "pakeista" : "įkelta"} ${what}`, {
    entityType: "building",
    entityId: buildingId,
  });
  const note = await priceNote(buildingId, supplier, year, month);
  // Miesto gijos: the flats' (premises') heat from the invoice's detail.
  const blocks = supplier === "MIESTO_GIJOS" ? parseHeatAllocations(text) : [];
  const heatScan = blocks.length ? await heatScanOf(buildingId, year, month, blocks) : undefined;
  revalidate(buildingId);
  return {
    esoScanId,
    heatScan,
    success: `${moved}${existing ? "Pakeista" : "Įrašyta"} ${what}.${note}`,
    warning:
      [check.length ? `Išklotinė nesutampa su sąskaita — ${check.join("; ")}.` : "", "warning" in stored ? stored.warning : ""]
        .filter(Boolean)
        .join(" ") || undefined,
  };
}

/** "1 716,77" / "1716.77" / "" → milli-euros, null when empty, NaN when not a number. */
function parseMoney(v: FormDataEntryValue | null): number | null {
  const s = String(v ?? "").trim().replace(/\s/g, "").replace(",", ".");
  if (s === "") return null;
  const n = Number(s);
  return Number.isFinite(n) ? Math.round(n * 1000) : NaN;
}

/** Entering or correcting an invoice by hand (optionally with its PDF). */
export async function saveSupplierInvoiceAction(
  buildingId: string,
  invoiceId: string | null,
  _prev: SupplierActionResult,
  fd: FormData
): Promise<SupplierActionResult> {
  const ctx = await guard(buildingId);
  if ("error" in ctx) return { error: ctx.error };
  const { user, building } = ctx;

  const supplier = String(fd.get("supplier") ?? "") as Supplier;
  if (!SUPPLIERS.some((s) => s.id === supplier)) return { error: "Pasirinkite tiekėją." };
  const period = /^(\d{4})-(\d{2})$/.exec(String(fd.get("period") ?? ""));
  if (!period || Number(period[2]) < 1 || Number(period[2]) > 12) return { error: "Nurodykite laikotarpį (mėnesį)." };
  const year = Number(period[1]);
  const month = Number(period[2]);

  let net = parseMoney(fd.get("net"));
  let vat = parseMoney(fd.get("vat"));
  let total = parseMoney(fd.get("total"));
  const fee = supplier === "ESO" ? parseMoney(fd.get("powerFee")) : null;
  if ([net, vat, total, fee].some((v) => Number.isNaN(v))) return { error: "Sumos turi būti skaičiai." };
  // Any two of the three amounts are enough.
  if (net !== null && vat !== null && total === null) total = net + vat;
  if (net !== null && total !== null && vat === null) vat = total - net;
  if (vat !== null && total !== null && net === null) net = total - vat;
  if (net === null || vat === null || total === null) return { error: "Įveskite bent dvi iš trijų sumų (be PVM, PVM, su PVM)." };
  if (Math.abs(net + vat - total) > 10) return { error: `Suma be PVM + PVM (${eur(net + vat)}) nelygi sumai su PVM (${eur(total)}).` };

  const kwhStr = String(fd.get("kwh") ?? "").replace(/\s/g, "");
  const kwh = kwhStr === "" ? null : Math.round(Number(kwhStr.replace(",", ".")));
  if (kwh !== null && (!Number.isFinite(kwh) || kwh < 0)) return { error: "Neteisingas kWh kiekis." };
  const qStr = String(fd.get("quantity") ?? "").replace(/\s/g, "").replace(",", ".");
  const quantity = qStr === "" || !QUANTITY_UNIT[supplier] ? null : Number(qStr);
  if (quantity !== null && (!Number.isFinite(quantity) || quantity < 0)) return { error: "Neteisingas kiekis." };
  const issue = String(fd.get("issueDate") ?? "").trim();
  if (issue && !/^\d{4}-\d{2}-\d{2}$/.test(issue)) return { error: "Neteisinga išrašymo data." };

  const clash = await prisma.supplierInvoice.findUnique({
    where: { buildingId_supplier_year_month: { buildingId, supplier, year, month } },
  });
  if (clash && clash.id !== invoiceId) return { error: `${supplierName(supplier)} sąskaita už ${ym(year, month)} jau yra — redaguokite ją.` };
  const before = invoiceId ? await prisma.supplierInvoice.findFirst({ where: { id: invoiceId, buildingId } }) : null;
  if (invoiceId && !before) return { error: "Sąskaita nerasta." };

  const number = String(fd.get("number") ?? "").trim() || null;
  let warning: string | undefined;
  let pdfKey: string | undefined;
  const file = fd.get("pdf");
  if (file instanceof File && file.size > 0) {
    const stored = await storePdf(buildingId, supplier, year, month, number, new Uint8Array(await file.arrayBuffer()));
    if ("pdfKey" in stored) pdfKey = stored.pdfKey;
    else warning = stored.warning;
  }
  const data = {
    supplier,
    year,
    month,
    number,
    issueDate: issue ? new Date(`${issue}T00:00:00Z`) : null,
    netMilli: net,
    vatMilli: vat,
    totalMilli: total,
    powerFeeNetMilli: fee,
    kwh: supplier === "ESO" || supplier === "ENEFIT" ? kwh : null,
    quantity,
    note: String(fd.get("note") ?? "").trim() || null,
    ...(pdfKey ? { pdfKey } : {}),
  };
  if (before) await prisma.supplierInvoice.update({ where: { id: before.id }, data });
  else await prisma.supplierInvoice.create({ data: { buildingId, ...data } });

  await logAction(
    actor(user),
    "supplier.invoice",
    `${building.name}: ${before ? "pataisyta" : "įvesta"} ${supplierName(supplier)} ${ym(year, month)} sąskaita — ` +
      `be PVM ${eur(net)}, PVM ${eur(vat)}, su PVM ${eur(total)}` +
      (before ? ` (buvo ${supplierName(before.supplier)} ${ym(before.year, before.month)}, su PVM ${eur(before.totalMilli)})` : ""),
    { entityType: "building", entityId: buildingId }
  );
  let note = await priceNote(buildingId, supplier, year, month);
  if (before && (before.supplier !== supplier || before.year !== year || before.month !== month)) {
    await priceNote(buildingId, before.supplier, before.year, before.month);
  }
  note = note.trim();
  revalidate(buildingId);
  return { success: `Išsaugota.${note ? ` ${note}` : ""}`, warning };
}

export async function deleteSupplierInvoiceAction(buildingId: string, invoiceId: string): Promise<SupplierActionResult> {
  const ctx = await guard(buildingId);
  if ("error" in ctx) return { error: ctx.error };
  const { user, building } = ctx;
  const inv = await prisma.supplierInvoice.findFirst({ where: { id: invoiceId, buildingId } });
  if (!inv) return { error: "Sąskaita nerasta." };
  await prisma.supplierInvoice.delete({ where: { id: inv.id } });
  await logAction(
    actor(user),
    "supplier.invoice",
    `${building.name}: ištrinta ${supplierName(inv.supplier)} ${ym(inv.year, inv.month)} sąskaita${inv.number ? ` ${inv.number}` : ""} (su PVM ${eur(inv.totalMilli)})`,
    { entityType: "building", entityId: buildingId }
  );
  revalidate(buildingId);
  return { success: "Ištrinta." };
}
