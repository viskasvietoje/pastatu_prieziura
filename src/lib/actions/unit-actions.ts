"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireUser, canAccessBuilding } from "@/lib/current-user";
import { describeChanges, logAction } from "@/lib/audit";
import { formatUniqueNumber } from "@/lib/unique-number";
import { currentCalendarMonth, occupantFor, sortOccupants } from "@/lib/occupants";
import type { ActionResult } from "@/lib/actions/building-actions";
import { monthInputValue, parseMonthInput } from "@/lib/unit-invoicing";
import { UnitOccupancyStatus, UnitOwnerType, UnitType, type BillingService } from "@prisma/client";

const OCCUPANCY_STATUSES = new Set<string>(Object.values(UnitOccupancyStatus));
const OWNER_TYPES = new Set<string>(Object.values(UnitOwnerType));

function stringOrNull(formData: FormData, key: string): string | null {
  const value = String(formData.get(key) ?? "").trim();
  return value || null;
}

/** „Rašoma sąskaita nuo … iki …“ (month inputs, either may be empty). */
function invoicePeriod(formData: FormData) {
  const [invoiceFromYear, invoiceFromMonth] = parseMonthInput(formData.get("invoiceFrom")) ?? [null, null];
  const [invoiceToYear, invoiceToMonth] = parseMonthInput(formData.get("invoiceTo")) ?? [null, null];
  return { invoiceFromYear, invoiceFromMonth, invoiceToYear, invoiceToMonth };
}

function invoicePeriodError(f: ReturnType<typeof invoicePeriod>): string | null {
  if (f.invoiceFromYear === null || f.invoiceToYear === null) return null;
  const from = f.invoiceFromYear * 12 + f.invoiceFromMonth!;
  const to = f.invoiceToYear * 12 + f.invoiceToMonth!;
  return to < from ? "Sąskaitų laikotarpis: „iki“ mėnuo negali būti ankstesnis už „nuo“." : null;
}

function parseUnitFields(formData: FormData) {
  const number = String(formData.get("number") ?? "").trim();
  const floor = Number(formData.get("floor") ?? 0);
  const area = Number(formData.get("area") ?? 0);
  const type: UnitType =
    String(formData.get("type") ?? "RESIDENTIAL") === "COMMERCIAL" ? "COMMERCIAL" : "RESIDENTIAL";
  const occupancyRaw = String(formData.get("occupancyStatus") ?? "VACANT");
  const occupancyStatus: UnitOccupancyStatus = OCCUPANCY_STATUSES.has(occupancyRaw)
    ? (occupancyRaw as UnitOccupancyStatus)
    : "VACANT";
  const ownerTypeRaw = String(formData.get("ownerType") ?? "INDIVIDUAL");
  const ownerType: UnitOwnerType = OWNER_TYPES.has(ownerTypeRaw) ? (ownerTypeRaw as UnitOwnerType) : "INDIVIDUAL";

  return {
    number,
    floor,
    area,
    type,
    occupancyStatus,
    ownerName: stringOrNull(formData, "ownerName"),
    ownerType,
    ownerCompanyCode: ownerType === "COMPANY" ? stringOrNull(formData, "ownerCompanyCode") : null,
    ownerVatCode: ownerType === "COMPANY" ? stringOrNull(formData, "ownerVatCode") : null,
    projectNumber: stringOrNull(formData, "projectNumber"),
    registryNumber: stringOrNull(formData, "registryNumber"),
    uniqueNumber: stringOrNull(formData, "uniqueNumber") && formatUniqueNumber(stringOrNull(formData, "uniqueNumber")!),
    objectNumber: stringOrNull(formData, "objectNumber"),
    meterNumber: stringOrNull(formData, "meterNumber"),
    trackElectricity: formData.get("trackElectricity") === "on",
    issueInvoice: formData.get("issueInvoice") === "on",
    ...invoicePeriod(formData),
    ...emailFields(formData),
  } as const;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** The invoice e-mail and its copies (BCC), when the form has them. */
function emailFields(formData: FormData): { invoiceEmail?: string | null; bccEmails?: string[]; bccCompanies?: Record<string, string> } {
  if (!formData.get("emailsShown")) return {};
  const split = (v: FormDataEntryValue | null) => String(v ?? "").split(/[,;\s]+/).filter(Boolean);
  const invoiceEmail = split(formData.get("invoiceEmail")).join(", ") || null;
  const rows = formData.getAll("bccEmail");
  const bccEmails = [...new Set(rows.flatMap(split))];
  // A copy limited to one company (the select next to it, same order as the inputs).
  const companies = formData.getAll("bccCompany").map(String);
  const bccCompanies: Record<string, string> = {};
  rows.forEach((row, i) => {
    if (companies[i]) for (const e of split(row)) bccCompanies[e.toLowerCase()] = companies[i];
  });
  return { invoiceEmail, bccEmails, bccCompanies };
}

/** An e-mail that does not look like one (for the form's error), or null. */
function badEmail(fields: { invoiceEmail?: string | null; bccEmails?: string[] }): string | null {
  const all = [...(fields.invoiceEmail ?? "").split(", ").filter(Boolean), ...(fields.bccEmails ?? [])];
  return all.find((e) => !EMAIL.test(e)) ?? null;
}

/** „Nuomos kaina“ from the unit form: undefined = no field / left empty, null = invalid. */
function parseRentPrice(formData: FormData): number | null | undefined {
  if (formData.get("occupancyStatus") !== "RENTED") return undefined;
  const raw = String(formData.get("rentPrice") ?? "").replace(/\s/g, "").replace(",", ".");
  if (!raw) return undefined;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? Math.round(n * 1000) : null;
}

/**
 * Saves the rent price typed in the unit form to the unit's rent terms (the
 * company that writes rent invoices). A new agreement takes the tenant from the
 * unit; an existing one only gets the new price. Returns a log fragment.
 */
async function saveUnitRent(
  organizationId: string,
  unit: { id: string; buildingId: string; type: UnitType },
  fields: ReturnType<typeof parseUnitFields>,
  amountMilli: number | undefined
): Promise<string | null> {
  if (amountMilli === undefined) return null;
  const company = await prisma.company.findFirst({
    where: { organizationId, OR: [{ buildingId: null }, { buildingId: unit.buildingId }], rentEnabled: true },
    orderBy: { sortOrder: "asc" },
    select: { id: true },
  });
  if (!company) return null;
  const key = { unitId_companyId: { unitId: unit.id, companyId: company.id } };
  const existing = await prisma.rentAgreement.findUnique({ where: key, select: { amountMilli: true } });
  const eur = (m: number) => `${(m / 1000).toFixed(2).replace(".", ",")} €`;
  if (existing) {
    if (existing.amountMilli === amountMilli) return null;
    await prisma.rentAgreement.update({ where: key, data: { amountMilli } });
    return `nuomos kaina: ${eur(existing.amountMilli)} → ${eur(amountMilli)}`;
  }
  const company_ = fields.ownerType === "COMPANY";
  const now = currentCalendarMonth();
  await prisma.rentAgreement.create({
    data: {
      buildingId: unit.buildingId,
      unitId: unit.id,
      companyId: company.id,
      name: unit.type === "COMMERCIAL" ? "Patalpų nuoma" : "Buto nuoma",
      amountMilli,
      vatRate: 21,
      fromMonth: `${now.year}-${String(now.month).padStart(2, "0")}`,
      payerType: fields.ownerType,
      payerName: fields.ownerName ?? "",
      payerCode: company_ ? fields.ownerCompanyCode : null,
      payerVatCode: company_ ? fields.ownerVatCode : null,
    },
  });
  return `nuomos kaina: ${eur(amountMilli)}`;
}

/**
 * The ticked company lines (e.g. „Parkavimo vieta“): a unit line is added for a
 * ticked one and removed for an unticked one. Only services the form showed.
 */
async function saveOptionalServices(unitId: string, buildingId: string, organizationId: string, formData: FormData): Promise<string | null> {
  const shown = formData.getAll("optionalService").map(String);
  if (shown.length === 0) return null;
  const ticked = new Set(formData.getAll("service").map(String));
  const catalogue = await prisma.companyService.findMany({
    where: {
      service: { in: shown as BillingService[] },
      scope: "UNIT_LINE",
      company: { organizationId, OR: [{ buildingId: null }, { buildingId }] },
    },
    orderBy: { sortOrder: "asc" },
  });
  const lines = await prisma.unitServiceLine.findMany({ where: { unitId }, select: { service: true, active: true } });
  // A line switched off (e.g. imported as inactive) counts as not ticked; ticking it turns it back on.
  const have = new Set(lines.filter((l) => l.active).map((l) => l.service));
  const inactive = new Set(lines.filter((l) => !l.active).map((l) => l.service));
  const log: string[] = [];
  for (const cs of [...new Map(catalogue.map((c) => [c.service, c])).values()]) {
    if (ticked.has(cs.service) && !have.has(cs.service) && inactive.has(cs.service)) {
      await prisma.unitServiceLine.updateMany({ where: { unitId, service: cs.service }, data: { active: true } });
      log.push(`${cs.name}: taip`);
    } else if (ticked.has(cs.service) && !have.has(cs.service)) {
      await prisma.unitServiceLine.create({
        data:
          cs.basis === "CONSUMPTION"
            ? { unitId, service: cs.service, name: cs.name, unitLabel: cs.unitLabel, kind: "COMMON", sortOrder: cs.sortOrder }
            : { unitId, service: cs.service, name: cs.name, unitLabel: cs.unitLabel, kind: "INDIVIDUAL", quantity: 1, sortOrder: cs.sortOrder },
      });
      log.push(`${cs.name}: taip`);
    } else if (!ticked.has(cs.service) && have.has(cs.service)) {
      await prisma.unitServiceLine.deleteMany({ where: { unitId, service: cs.service } });
      log.push(`${cs.name}: ne`);
    }
  }
  // „Administravimo paslaugos“ priced per unit: the unit's own €/m².
  const adminPrice = formData.get("adminPrice");
  if (adminPrice !== null && ticked.has("ADMINISTRATION")) {
    const text = String(adminPrice).trim().replace(/\s/g, "").replace(",", ".");
    const price = text === "" ? null : Number(text);
    if (price === null || (Number.isFinite(price) && price >= 0)) {
      const priceMicro = price === null ? null : Math.round(price * 1e6);
      const line = await prisma.unitServiceLine.findFirst({ where: { unitId, service: "ADMINISTRATION" }, select: { id: true, priceMicro: true } });
      if (line && line.priceMicro !== priceMicro) {
        await prisma.unitServiceLine.update({ where: { id: line.id }, data: { kind: "INDIVIDUAL", priceMicro } });
        log.push(`Administravimo kaina: ${price === null ? "—" : `${String(price).replace(".", ",")} €/m²`}`);
      }
    }
  }
  return log.length ? log.join("; ") : null;
}

/**
 * „Sąskaitą rašo“ ticks: which companies write the unit's utilities invoice.
 * Ticking just the usual ones (or none) is stored as empty. Returns a log fragment.
 */
async function saveInvoiceCompanies(unitId: string, buildingId: string, organizationId: string, formData: FormData): Promise<string | null> {
  const shown = formData.getAll("invoiceCompanyShown").map(String);
  if (shown.length === 0) return null;
  const companies = await prisma.company.findMany({
    where: { id: { in: shown }, organizationId, OR: [{ buildingId: null }, { buildingId }] },
    select: { id: true, name: true, utilitiesRentedOnly: true },
  });
  const ticked = new Set(formData.getAll("invoiceCompany").map(String));
  const chosen = companies.filter((c) => ticked.has(c.id));
  const usual = companies.filter((c) => !c.utilitiesRentedOnly);
  const same = chosen.length === usual.length && chosen.every((c) => !c.utilitiesRentedOnly);
  const ids = chosen.length === 0 || same ? [] : chosen.map((c) => c.id);
  const before = (await prisma.unit.findUnique({ where: { id: unitId }, select: { invoiceCompanyIds: true } }))?.invoiceCompanyIds ?? [];
  if (before.length === ids.length && before.every((x) => ids.includes(x))) return null;
  await prisma.unit.update({ where: { id: unitId }, data: { invoiceCompanyIds: ids } });
  return `Sąskaitą rašo: ${(ids.length ? chosen : usual).map((c) => c.name).join(", ")}`;
}

const STATUS_LT: Record<string, string> = { VACANT: "Laisvas", RENTED: "Nuoma", SOLD: "Parduotas" };
const OWNER_TYPE_LT: Record<string, string> = { INDIVIDUAL: "Fizinis asmuo", COMPANY: "Juridinis asmuo" };
const TYPE_LT: Record<string, string> = { RESIDENTIAL: "Gyvenamoji", COMMERCIAL: "Komercinė" };

type UnitFields = ReturnType<typeof parseUnitFields>;

function unitDiff(before: Partial<Record<keyof UnitFields, unknown>>, after: UnitFields) {
  const yesNo = (v: unknown) => (v === undefined ? undefined : v ? "Taip" : "Ne");
  return describeChanges([
    { label: "Projektinis nr.", from: before.projectNumber, to: after.projectNumber },
    { label: "Buto nr.", from: before.number, to: after.number },
    { label: "Aukštas", from: before.floor, to: after.floor },
    { label: "Plotas", from: before.area, to: after.area },
    { label: "Tipas", from: TYPE_LT[String(before.type)], to: TYPE_LT[after.type] },
    { label: "Būsena", from: STATUS_LT[String(before.occupancyStatus)], to: STATUS_LT[after.occupancyStatus] },
    { label: "Savininkas", from: before.ownerName, to: after.ownerName },
    { label: "Savininko tipas", from: OWNER_TYPE_LT[String(before.ownerType)], to: OWNER_TYPE_LT[after.ownerType] },
    { label: "Įmonės kodas", from: before.ownerCompanyCode, to: after.ownerCompanyCode },
    { label: "PVM kodas", from: before.ownerVatCode, to: after.ownerVatCode },
    { label: "El. paštas", from: before.invoiceEmail, to: after.invoiceEmail },
    {
      label: "Kopija (BCC)",
      from: before.bccEmails === undefined ? undefined : (before.bccEmails as string[]).join(", ") || null,
      to: after.bccEmails === undefined ? undefined : after.bccEmails.join(", ") || null,
    },
    {
      label: "Kopija tik vienai įmonei",
      from: before.bccCompanies === undefined ? undefined : Object.keys((before.bccCompanies ?? {}) as object).join(", ") || null,
      to: after.bccCompanies === undefined ? undefined : Object.keys(after.bccCompanies).join(", ") || null,
    },
    { label: "Registro nr.", from: before.registryNumber, to: after.registryNumber },
    { label: "Unikalus nr.", from: before.uniqueNumber, to: after.uniqueNumber },
    { label: "Objekto nr.", from: before.objectNumber, to: after.objectNumber },
    { label: "Skaitliuko nr.", from: before.meterNumber, to: after.meterNumber },
    { label: "Elektra sekama", from: yesNo(before.trackElectricity), to: yesNo(after.trackElectricity) },
    { label: "Rašoma sąskaita", from: yesNo(before.issueInvoice), to: yesNo(after.issueInvoice) },
    {
      label: "Sąskaitos nuo",
      from: before.invoiceFromYear === undefined ? undefined : monthInputValue(before.invoiceFromYear as number | null, before.invoiceFromMonth as number | null) || null,
      to: monthInputValue(after.invoiceFromYear, after.invoiceFromMonth) || null,
    },
    {
      label: "Sąskaitos iki",
      from: before.invoiceToYear === undefined ? undefined : monthInputValue(before.invoiceToYear as number | null, before.invoiceToMonth as number | null) || null,
      to: monthInputValue(after.invoiceToYear, after.invoiceToMonth) || null,
    },
  ]);
}

const actorOf = (u: { id: string; name: string; organizationId: string }) => ({
  id: u.id,
  name: u.name,
  organizationId: u.organizationId,
});

export async function createUnitAction(
  _prev: ActionResult,
  formData: FormData
): Promise<ActionResult> {
  const user = await requireUser();
  const buildingId = String(formData.get("buildingId") ?? "");

  if (!user.permissions.canManageUnits || !canAccessBuilding(user, buildingId)) {
    return { error: "Neturite teisės valdyti šio objekto patalpų." };
  }

  const building = await prisma.building.findFirst({
    where: { id: buildingId, organizationId: user.organizationId },
  });
  if (!building) return { error: "Objektas nerastas." };

  const fields = parseUnitFields(formData);
  const rentPrice = parseRentPrice(formData);

  if (!fields.number || !Number.isFinite(fields.floor) || !Number.isFinite(fields.area) || fields.area <= 0) {
    return { error: "Patikrinkite patalpos numerį, aukštą ir plotą." };
  }
  const periodError = invoicePeriodError(fields);
  if (periodError) return { error: periodError };
  const wrongEmail = badEmail(fields);
  if (wrongEmail) return { error: `Neteisingas el. pašto adresas: ${wrongEmail}` };
  if (rentPrice === null) return { error: "Neteisinga nuomos kaina." };

  const existing = await prisma.unit.findUnique({
    where: { buildingId_number: { buildingId, number: fields.number } },
  });
  if (existing) {
    return { error: `Patalpa Nr. ${fields.number} šiame objekte jau egzistuoja.` };
  }

  const createdUnit = await prisma.unit.create({
    data: { buildingId, ...fields },
  });
  const rentLog = await saveUnitRent(user.organizationId, createdUnit, fields, rentPrice);
  const servicesLog = await saveOptionalServices(createdUnit.id, buildingId, user.organizationId, formData);
  const companiesLog = await saveInvoiceCompanies(createdUnit.id, buildingId, user.organizationId, formData);
  await logAction(
    actorOf(user),
    "unit.create",
    `Sukurta patalpa ${fields.projectNumber ?? fields.number} objekte „${building.name}": ${[unitDiff({}, fields), rentLog, servicesLog, companiesLog].filter(Boolean).join("; ")}`,
    { entityType: "unit", entityId: createdUnit.id }
  );

  revalidatePath(`/app/objects/${buildingId}/rooms`);
  revalidatePath(`/app/objects/${buildingId}/readings`);
  revalidatePath("/app");
  return { success: true };
}

export async function updateUnitAction(
  unitId: string,
  _prev: ActionResult,
  formData: FormData
): Promise<ActionResult> {
  const user = await requireUser();

  const unit = await prisma.unit.findFirst({
    where: { id: unitId, building: { organizationId: user.organizationId } },
    include: { building: { select: { name: true } } },
  });
  if (!unit) return { error: "Patalpa nerasta." };

  if (!user.permissions.canManageUnits || !canAccessBuilding(user, unit.buildingId)) {
    return { error: "Neturite teisės redaguoti šios patalpos." };
  }

  const fields = parseUnitFields(formData);
  const rentPrice = parseRentPrice(formData);

  if (!fields.number || !Number.isFinite(fields.floor) || !Number.isFinite(fields.area) || fields.area <= 0) {
    return { error: "Patikrinkite patalpos numerį, aukštą ir plotą." };
  }
  const periodError = invoicePeriodError(fields);
  if (periodError) return { error: periodError };
  const wrongEmail = badEmail(fields);
  if (wrongEmail) return { error: `Neteisingas el. pašto adresas: ${wrongEmail}` };
  if (rentPrice === null) return { error: "Neteisinga nuomos kaina." };

  const clash = await prisma.unit.findUnique({
    where: { buildingId_number: { buildingId: unit.buildingId, number: fields.number } },
  });
  if (clash && clash.id !== unitId) {
    return { error: `Patalpa Nr. ${fields.number} šiame objekte jau egzistuoja.` };
  }

  await prisma.unit.update({
    where: { id: unitId },
    data: fields,
  });
  // With an owner/tenant history, the form edits the record valid this month.
  const occupants = sortOccupants(await prisma.unitOccupant.findMany({ where: { unitId } }));
  if (occupants.length > 0) {
    const now = currentCalendarMonth();
    const current = occupantFor(occupants, now.year, now.month)!;
    await prisma.unitOccupant.update({
      where: { id: current.id },
      data: {
        occupancyStatus: fields.occupancyStatus,
        name: fields.ownerName,
        ownerType: fields.ownerType,
        companyCode: fields.ownerCompanyCode,
        vatCode: fields.ownerVatCode,
        ...(fields.invoiceEmail !== undefined ? { invoiceEmail: fields.invoiceEmail, bccEmails: fields.bccEmails ?? [] } : {}),
      },
    });
  }
  const rentLog = await saveUnitRent(user.organizationId, { ...unit, type: fields.type }, fields, rentPrice);
  const servicesLog = await saveOptionalServices(unitId, unit.buildingId, user.organizationId, formData);
  const companiesLog = await saveInvoiceCompanies(unitId, unit.buildingId, user.organizationId, formData);
  const changes = [unitDiff(unit, fields), rentLog, servicesLog, companiesLog].filter(Boolean).join("; ");
  if (changes) {
    await logAction(
      actorOf(user),
      "unit.update",
      `Patalpa ${fields.projectNumber ?? fields.number} („${unit.building.name}"): ${changes}`,
      { entityType: "unit", entityId: unitId }
    );
  }

  revalidatePath(`/app/objects/${unit.buildingId}/rooms`);
  revalidatePath(`/app/objects/${unit.buildingId}/readings`);
  if (rentLog) revalidatePath(`/app/objects/${unit.buildingId}/billing`);
  return { success: true };
}

/**
 * Deletes a unit with everything recorded for it: readings, invoices, imported
 * and hand-entered payments, adjustments, owners/tenants. Bank payments stay
 * in the bank statements, unassigned.
 */
export async function deleteUnitAction(unitId: string, confirmNumber: string): Promise<ActionResult> {
  const user = await requireUser();
  const unit = await prisma.unit.findFirst({
    where: { id: unitId, building: { organizationId: user.organizationId } },
    include: { building: { select: { name: true } } },
  });
  if (!unit) return { error: "Patalpa nerasta." };
  if (!user.permissions.canManageUnits || !canAccessBuilding(user, unit.buildingId)) {
    return { error: "Neturite teisės trinti šios patalpos." };
  }
  const label = unit.projectNumber ?? unit.number;
  if (confirmNumber.trim().toUpperCase() !== label.toUpperCase()) return { error: `Patvirtinimui įveskite „${label}“.` };

  const [invoices, payments, bank] = await Promise.all([
    prisma.invoice.count({ where: { unitId } }),
    prisma.payment.count({ where: { unitId, source: { not: "BANK" } } }),
    prisma.payment.count({ where: { unitId, source: "BANK" } }),
  ]);
  await prisma.$transaction([
    prisma.payment.deleteMany({ where: { unitId, source: { not: "BANK" } } }),
    prisma.payment.updateMany({ where: { unitId, source: "BANK" }, data: { unitId: null, occupantId: null } }),
    prisma.unit.delete({ where: { id: unitId } }),
  ]);
  await logAction(
    actorOf(user),
    "unit.delete",
    `Ištrinta patalpa ${label} („${unit.building.name}"): sąskaitų ${invoices}, mokėjimų ${payments}${bank ? `, ${bank} banko mokėjimai liko nepriskirti` : ""}`,
    { entityType: "unit", entityId: unitId, details: { buildingId: unit.buildingId } }
  );
  for (const page of ["rooms", "readings", "finance", "billing", "bank"]) revalidatePath(`/app/objects/${unit.buildingId}/${page}`);
  revalidatePath("/app");
  return { success: true };
}
