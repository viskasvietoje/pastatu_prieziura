"use server";

import { revalidatePath } from "next/cache";
import { Prisma, type Supplier, type SupplierInvoice } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireUser, canAccessBuilding, type CurrentUser } from "@/lib/current-user";
import { logAction } from "@/lib/audit";
import { b2Config, putObject } from "@/lib/storage/b2";
import { NO_PDFTOTEXT, pdfToText } from "@/lib/pdf-text";
import { parseSupplierPdfText, type ParsedSupplierPdf, type SupplierLine } from "@/lib/supplier-pdf";
import { parseHeatAllocations } from "@/lib/heat-allocation";
import { recomputeHeatingPrices } from "@/lib/tariffs/heating-price";
import { heatScanOf, type HeatScan } from "@/lib/heat-scan";
import { learnSupplierAccount, routeSupplierInvoice, supplierIdentity, type SupplierIdentity } from "@/lib/supplier-route";
import { supplierBuyers } from "@/lib/companies";
import { supplierSlot } from "@/lib/supplier-slot";
import { fillUnitIds, unitMatcher } from "@/lib/unit-objects";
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
  /** An Enefit invoice with its objects' lines: to check which units they are. */
  linesInvoiceId?: string;
};

/**
 * The buyer of an uploaded invoice in its building: "" (the main buyer, the
 * first of Company.supplierBuyer) or another buyer company's id, recognised by
 * its Įm.k. / PVM code on the invoice; else the tab it was uploaded in.
 */
async function invoiceBuyer(organizationId: string, buildingId: string, identity: SupplierIdentity, hint: string) {
  const buyers = await prisma.company.findMany(supplierBuyers(organizationId, buildingId));
  const clean = (v: string | null) => (v ?? "").replace(/\s/g, "").toUpperCase();
  const hit = buyers.find(
    (c) => (c.legalCode && identity.legalCodes.includes(clean(c.legalCode))) || (c.vatCode && identity.vatCodes.includes(clean(c.vatCode)))
  );
  const chosen = hit ?? buyers.find((c) => c.id === hint) ?? buyers[0];
  const buyer = !chosen || chosen.id === buyers[0]?.id ? "" : chosen.id;
  return { buyer, name: chosen?.name ?? null, others: buyers.length > 1 };
}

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

/** Whether the buyer's invoices make the building's electricity price: the main buyer's and UAB Osas' (supplierInPrice). */
async function countsInPrice(buyer: string) {
  return buyer === "" || (await prisma.company.count({ where: { id: buyer, supplierInPrice: true } })) > 0;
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
export async function uploadSupplierPdfAction(uploadedIn: string, fd: FormData, buyerHint = ""): Promise<SupplierActionResult> {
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
  // Which of the building's buyer companies it is for (UAB E47 / UAB Osas): by the codes printed on it.
  const buyerOf = await invoiceBuyer(user.organizationId, buildingId, identity, buildingId === uploadedIn ? buyerHint : "");
  const buyer = buyerOf.buyer;
  const buyerNote = buyerOf.name && buyerOf.others ? ` [${buyerOf.name}]` : "";
  // An ESO statement (išklotinė) lists every unit's meter: keep it for its scan.
  let esoScanId: string | undefined;
  if (parsed.kind === "statement" && buyer === "") {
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
      // The unit cards' missing object / meter numbers („SAG1030100097421“).
      await fillUnitIds(buildingId, parseEsoText(text).entries);
    } catch (err) {
      console.error("ESO statement not kept", err);
    }
  }
  // The month's invoice with this number (or a placeholder), else one more of the month.
  const slot = await supplierSlot({ buildingId, supplier, year, month, buyer, number: parsed.number });
  const existing = slot.existing;
  // The stairwells' and parking's power charge, for the common electricity.
  if (parsed.powerFees?.length && buyer === "") await storeCommonPowerFee(buildingId, year, month, parsed.powerFees);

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
    heatNetMilli: parsed.heatNetMilli ?? null,
    note: parsed.kind === "statement" ? "Iš ESO išklotinės" : parsed.credit ? "Kreditinė" : null,
    lines: parsed.lines?.length ? parsed.lines : Prisma.DbNull,
    ...("pdfKey" in stored ? { pdfKey: stored.pdfKey } : {}),
  };
  const saved = existing
    ? await prisma.supplierInvoice.update({ where: { id: existing.id }, data })
    : await prisma.supplierInvoice.create({ data: { buildingId, supplier, year, month, buyer, docKey: slot.docKey, ...data } });
  const what =
    `${supplierName(supplier)}${buyerNote} ${ym(year, month)}${parsed.number ? ` (${parsed.number})` : ""}: ` +
    `be PVM ${eur(parsed.netMilli)}, PVM ${eur(parsed.vatMilli)}, su PVM ${eur(parsed.totalMilli)}` +
    (parsed.powerFeeNetMilli !== null ? `, galios dedamoji ${eur(parsed.powerFeeNetMilli)}` : "") +
    (supplier === "ESO" && parsed.kwh !== null ? `, ${parsed.kwh} kWh` : "") +
    (parsed.quantity !== null ? `, ${parsed.quantity} ${QUANTITY_UNIT[supplier] ?? ""}` : "");
  await logAction(actor(user), "supplier.invoice", `${building.name}: ${existing ? "pakeista" : "įkelta"} ${what}`, {
    entityType: "building",
    entityId: buildingId,
  });
  const note = (await countsInPrice(buyer)) ? await priceNote(buildingId, supplier, year, month) : "";
  // Miesto gijos (UAB E47): the heating price of the buildings that take it from its invoices.
  const heatNote =
    supplier === "MIESTO_GIJOS" && buyer === "" ? (await recomputeHeatingPrices(user.organizationId, buildingId, year, month)).map((x) => ` ${x}`).join("") : "";
  // Miesto gijos: the flats' (premises') heat from the invoice's detail. Not a credit
  // invoice's: it recalculates earlier months.
  const blocks = supplier === "MIESTO_GIJOS" && buyer === "" && !parsed.credit ? parseHeatAllocations(text) : [];
  const heatScan = blocks.length ? await heatScanOf(buildingId, year, month, blocks) : undefined;
  revalidate(buildingId);
  return {
    esoScanId,
    heatScan,
    linesInvoiceId: parsed.lines?.length ? saved.id : undefined,
    success:
      `${moved}${existing ? "Pakeista" : "Įrašyta"} ${what}.` +
      (slot.others.length
        ? ` Šio mėnesio ${supplierName(supplier)} sąskaitų: ${slot.others.length + 1}, kartu be PVM ${eur(slot.others.reduce((a, i) => a + i.netMilli, parsed.netMilli))}.`
        : "") +
      note +
      heatNote +
      (parsed.credit ? " Kreditinė sąskaita: butų šiluma iš jos neskirstoma." : ""),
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

  const before = invoiceId ? await prisma.supplierInvoice.findFirst({ where: { id: invoiceId, buildingId } }) : null;
  if (invoiceId && !before) return { error: "Sąskaita nerasta." };
  // A new invoice goes to the tab's buyer company (only another of this building's buyers).
  const wanted = String(fd.get("buyer") ?? "");
  const buyer = before
    ? before.buyer
    : wanted && (await prisma.company.count({ where: { id: wanted, buildingId, organizationId: user.organizationId, supplierBuyer: true } }))
      ? wanted
      : "";
  const number = String(fd.get("number") ?? "").trim() || null;
  // Several invoices a month are told apart by their number.
  const others = (await prisma.supplierInvoice.findMany({ where: { buildingId, supplier, year, month, buyer } })).filter((i) => i.id !== invoiceId);
  const norm = (n: string | null) => (n ?? "").replace(/\s+/g, " ").trim().toUpperCase();
  if (others.some((i) => !number || !i.number || norm(i.number) === norm(number))) {
    return {
      error: number
        ? `${supplierName(supplier)} sąskaita ${number} už ${ym(year, month)} jau yra — redaguokite ją.`
        : `${supplierName(supplier)} sąskaita už ${ym(year, month)} jau yra — jei tai dar viena, įveskite jos numerį.`,
    };
  }
  const samePlace = before && before.supplier === supplier && before.year === year && before.month === month;
  const docKey = samePlace ? before.docKey : others.some((i) => i.docKey === "") ? (number ?? `n${Date.now()}`) : "";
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
    docKey,
    ...(pdfKey ? { pdfKey } : {}),
  };
  if (before) await prisma.supplierInvoice.update({ where: { id: before.id }, data });
  else await prisma.supplierInvoice.create({ data: { buildingId, buyer, ...data } });

  await logAction(
    actor(user),
    "supplier.invoice",
    `${building.name}: ${before ? "pataisyta" : "įvesta"} ${supplierName(supplier)} ${ym(year, month)} sąskaita — ` +
      `be PVM ${eur(net)}, PVM ${eur(vat)}, su PVM ${eur(total)}` +
      (before ? ` (buvo ${supplierName(before.supplier)} ${ym(before.year, before.month)}, su PVM ${eur(before.totalMilli)})` : ""),
    { entityType: "building", entityId: buildingId }
  );
  let note = (await countsInPrice(buyer)) ? await priceNote(buildingId, supplier, year, month) : "";
  if ((await countsInPrice(buyer)) && before && (before.supplier !== supplier || before.year !== year || before.month !== month)) {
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

export type SupplierLinesView = {
  error?: string;
  buildingId?: string;
  title?: string;
  rows?: Array<SupplierLine & { unit: { id: string; label: string; meter: string | null } | null; common: string | null }>;
  /** Free units (no object number yet) and common meters an object can be assigned to. */
  candidates?: Array<{ id: string; label: string; group: "unit" | "meter" }>;
};

/** An Enefit invoice's objects with the units (or common meters) they are, for checking and assigning. */
export async function openSupplierLinesAction(invoiceId: string): Promise<SupplierLinesView> {
  const user = await requireUser();
  const inv = await prisma.supplierInvoice.findFirst({ where: { id: invoiceId, building: { organizationId: user.organizationId } } });
  if (!inv) return { error: "Sąskaita nerasta." };
  const ctx = await guard(inv.buildingId);
  if ("error" in ctx) return { error: ctx.error };
  const lines = (Array.isArray(inv.lines) ? inv.lines : []) as SupplierLine[];
  const units = await prisma.unit.findMany({
    where: { buildingId: inv.buildingId },
    select: { id: true, number: true, projectNumber: true, objectNumber: true, meterNumber: true },
  });
  const match = unitMatcher(units);
  const meters = await prisma.commonMeter.findMany({ where: { buildingId: inv.buildingId }, select: { id: true, name: true, esoObjectNumber: true } });
  const rows = lines.map((l) => {
    const u = match(l.objectNr);
    return {
      ...l,
      unit: u ? { id: u.id, label: u.projectNumber ?? u.number, meter: u.meterNumber } : null,
      common: u ? null : (meters.find((m) => m.esoObjectNumber?.trim() === l.objectNr)?.name ?? null),
    };
  });
  const used = new Set(rows.flatMap((r) => (r.unit ? [r.unit.id] : [])));
  const natural = (a: { label: string }, b: { label: string }) => a.label.localeCompare(b.label, "lt", { numeric: true });
  const candidates = [
    ...units
      .filter((u) => !used.has(u.id) && !u.objectNumber)
      .map((u) => ({ id: u.id, label: `${u.projectNumber ?? u.number}${u.meterNumber ? ` (skaitliukas ${u.meterNumber})` : ""}`, group: "unit" as const }))
      .sort(natural),
    ...meters
      .filter((m) => !m.esoObjectNumber)
      .map((m) => ({ id: `meter:${m.id}`, label: m.name, group: "meter" as const }))
      .sort(natural),
  ];
  const buyer = inv.buyer ? await prisma.company.findFirst({ where: { id: inv.buyer }, select: { name: true } }) : null;
  return {
    buildingId: inv.buildingId,
    title: `${supplierName(inv.supplier)} ${ym(inv.year, inv.month)}${inv.number ? ` · ${inv.number}` : ""}${buyer ? ` · ${buyer.name}` : ""}`,
    rows,
    candidates,
  };
}
