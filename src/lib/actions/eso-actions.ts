"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { canAccessBuilding, requireUser } from "@/lib/current-user";
import { logAction } from "@/lib/audit";
import { MONTHS_LT, readingState } from "@/lib/readings";
import { meterKey, normalizeMeter, parseEsoText, type EsoPowerFee } from "@/lib/eso-parser";
import { fillUnitIds, meterOfObject, unitMatcher } from "@/lib/unit-objects";
import { supplierSlot } from "@/lib/supplier-slot";
import { priceSentence, recomputeElectricityPrice, storeCommonPowerFee } from "@/lib/tariffs/electricity-price";
import { ESO_TOLERANCE_MILLI } from "@/lib/suppliers";

/** How a statement line compares with what the system holds for that month. */
export type EsoCheck =
  | "match" // old consumption equals the ESO difference
  | "mismatch" // old consumption differs from the ESO difference
  | "empty" // nothing stored for that month
  | "approved" // the same meter reading is already stored
  | "conflict"; // a different meter reading is already stored

export type EsoRow = {
  objectNr: string;
  unitId: string;
  unitLabel: string;
  meterNumber: string | null;
  /** Set when the statement's meter differs from the one on the unit. */
  systemMeter: string | null;
  year: number;
  month: number;
  from: number;
  to: number;
  difference: number;
  /** Night zone of a day/night meter. */
  night?: { from: number; to: number; difference: number };
  warning?: string;
  current: { value: number | null; legacy: boolean };
  check: EsoCheck;
};

export type EsoUnmatched = {
  objectNr: string;
  description: string;
  meterNumber: string | null;
  to: number | null;
  difference: number | null;
  /** Recognised unit / meter of an object whose readings could not be read. */
  knownAs?: string;
  /** That unit, when its electricity is still tracked (it can be switched off from here). */
  knownUnitId?: string;
};

/** The month's ESO bill, for the electricity price (Tarifai). Amounts with VAT. */
export type EsoBill = {
  year: number;
  month: number;
  number: string | null;
  issueDate: string | null;
  netMilli: number;
  vatMilli: number;
  totalMilli: number;
  /** Galios dedamoji, without VAT. */
  powerFeeNetMilli: number;
  powerKw: number | null;
  apartmentsKwh: number;
  commonKwh: number;
  /** Every object's power charge on the statement. */
  powerFees: EsoPowerFee[];
  /** Of those, the common meters' (stairwells, parking) sum — added to the common electricity. */
  commonPowerFeeNetMilli: number | null;
  /** The month's ESO invoice in Tiekėjai, if any. */
  stored: {
    number: string | null;
    netMilli: number;
    vatMilli: number;
    totalMilli: number;
    powerFeeNetMilli: number | null;
    kwh: number | null;
    /** Entered from the sheet or an earlier statement – the statement may replace it. */
    provisional: boolean;
  } | null;
  /** Where the statement and the stored invoice disagree. */
  differences: string[];
};

export type EsoPreview = {
  error?: string;
  fileName?: string;
  series?: string | null;
  bill?: EsoBill | null;
  rows?: EsoRow[];
  unmatched?: EsoUnmatched[];
  /** Where an unmatched object can be assigned: units and common meters this statement does not use yet. */
  candidates?: Array<{ id: string; label: string; group: "unit" | "meter" }>;
};

async function requireAdminBuilding(buildingId: string) {
  const user = await requireUser();
  if (!user.permissions.canManageSuppliers || !canAccessBuilding(user, buildingId)) {
    return { error: "Neturite teisės įkelti tiekėjų sąskaitų." } as const;
  }
  const building = await prisma.building.findFirst({
    where: { id: buildingId, organizationId: user.organizationId },
    select: { id: true, name: true },
  });
  if (!building) return { error: "Objektas nerastas." } as const;
  return { user, building } as const;
}

/** A kept ESO statement's scan, worked out afresh (what is stored may have changed since). */
export async function openEsoScanAction(statementId: string): Promise<EsoPreview & { scan?: EsoScanInfo }> {
  const user = await requireUser();
  const st = await prisma.esoStatement.findFirst({
    where: { id: statementId, building: { organizationId: user.organizationId } },
  });
  if (!st) return { error: "Nuskaitymas nerastas." };
  const ctx = await requireAdminBuilding(st.buildingId);
  if ("error" in ctx) return { error: ctx.error };
  // The unit cards' missing object / meter numbers, from the statement.
  await fillUnitIds(st.buildingId, parseEsoText(st.text).entries);
  const preview = await previewFromText(st.buildingId, st.text, st.fileName);
  return {
    ...preview,
    scan: {
      id: st.id,
      buildingId: st.buildingId,
      fileName: st.fileName,
      hasPdf: !!st.pdfKey,
      createdAt: st.createdAt.toISOString(),
      uploadedByName: st.uploadedByName,
    },
  };
}

export type EsoScanInfo = {
  id: string;
  buildingId: string;
  fileName: string;
  hasPdf: boolean;
  createdAt: string;
  uploadedByName: string;
};

async function previewFromText(buildingId: string, text: string, fileName: string): Promise<EsoPreview> {
  const file = { name: fileName };
  const statement = parseEsoText(text);
  if (statement.entries.length === 0) {
    return { fileName: file.name, error: "Faile neradau ESO išplėstinės skaičiuotės rodmenų." };
  }

  const units = await prisma.unit.findMany({
    where: { buildingId },
    select: { id: true, number: true, projectNumber: true, objectNumber: true, meterNumber: true, trackElectricity: true },
  });
  const byProject = new Map(units.filter((u) => u.projectNumber).map((u) => [u.projectNumber!.toUpperCase(), u]));
  const match = unitMatcher(units);

  const matched = statement.entries.map((e) => ({
    e,
    // By the unit card's „Objekto nr.“, its „Skaitliuko nr.“, else the projected number in the address.
    unit: match(e.objectNr, e.meterNumber) || (e.projectNumber && byProject.get(e.projectNumber)) || null,
  }));

  const periods = [...new Set(statement.entries.map((e) => `${e.year}-${e.month}`))].map((k) => {
    const [year, month] = k.split("-").map(Number);
    return { year, month };
  });
  const unitIds = matched.flatMap((m) => (m.unit ? [m.unit.id] : []));
  const readings = await prisma.meterReading.findMany({
    where: { unitId: { in: unitIds }, OR: periods },
    select: { unitId: true, year: true, month: true, electricity: true, electricityLegacy: true },
  });
  const readingKey = (unitId: string, year: number, month: number) => `${unitId}|${year}|${month}`;
  const readingMap = new Map(readings.map((r) => [readingKey(r.unitId, r.year, r.month), r]));

  // Stairwell / parking meters are matched by their ESO object number.
  const commonMeters = await prisma.commonMeter.findMany({
    where: { buildingId, esoObjectNumber: { not: null } },
    include: { readings: { where: { OR: periods } } },
  });
  const meterByObject = new Map(commonMeters.map((m) => [m.esoObjectNumber!, m]));

  const rows: EsoRow[] = [];
  const unmatched: EsoUnmatched[] = [];
  for (const { e, unit } of matched) {
    const meter = !unit ? meterByObject.get(e.objectNr) : undefined;
    if (meter) {
      const value = meter.readings.find((r) => r.year === e.year && r.month === e.month)?.electricity ?? null;
      rows.push({
        objectNr: e.objectNr,
        unitId: `meter:${meter.id}`,
        unitLabel: meter.name,
        meterNumber: e.meterNumber,
        systemMeter: null,
        year: e.year,
        month: e.month,
        from: e.from,
        to: e.to,
        difference: e.difference,
        warning: e.warning,
        current: { value, legacy: false },
        check: value === null ? "empty" : value === e.to ? "approved" : "conflict",
      });
      continue;
    }
    if (!unit) {
      unmatched.push({
        objectNr: e.objectNr,
        description: e.description,
        meterNumber: e.meterNumber,
        to: e.to,
        difference: e.difference,
      });
      continue;
    }
    const r = readingMap.get(readingKey(unit.id, e.year, e.month));
    const value = r?.electricity ?? null;
    const legacy = Boolean(r?.electricityLegacy);
    let check: EsoCheck;
    if (value === null) check = "empty";
    else if (!legacy) check = value === e.to ? "approved" : "conflict";
    else check = value === e.difference ? "match" : "mismatch";

    const systemMeter = unit.meterNumber && e.meterNumber ? meterKey(unit.meterNumber) : null;
    rows.push({
      objectNr: e.objectNr,
      unitId: unit.id,
      unitLabel: unit.projectNumber ?? unit.number,
      meterNumber: e.meterNumber,
      systemMeter:
        systemMeter && systemMeter !== meterKey(e.objectNr) && (!e.meterNumber || systemMeter !== meterKey(e.meterNumber)) ? unit.meterNumber : null,
      year: e.year,
      month: e.month,
      from: e.from,
      to: e.to,
      difference: e.difference,
      ...(e.night ? { night: e.night } : {}),
      warning: e.warning,
      current: { value, legacy },
      check,
    });
  }
  for (const u of statement.unreadable) {
    const unit = match(u.objectNr);
    const meter = !unit ? meterByObject.get(u.objectNr) : undefined;
    // A unit whose electricity is not tracked (the owner pays ESO directly): nothing to do.
    if (unit && !unit.trackElectricity) continue;
    const knownAs = unit ? (unit.projectNumber ?? unit.number) : meter?.name;
    unmatched.push({ ...u, meterNumber: null, to: null, difference: null, ...(knownAs ? { knownAs } : {}), ...(unit ? { knownUnitId: unit.id } : {}) });
  }

  rows.sort((a, b) => a.unitLabel.localeCompare(b.unitLabel, "lt", { numeric: true }));

  const used = new Set(rows.map((r) => r.unitId));
  for (const u of statement.unreadable) {
    const unit = match(u.objectNr);
    if (unit) used.add(unit.id);
  }
  const natural = (a: { label: string }, b: { label: string }) => a.label.localeCompare(b.label, "lt", { numeric: true });
  const candidates: NonNullable<EsoPreview["candidates"]> = unmatched.length
    ? [
        ...units
          // Free units: no object number yet.
          .filter((u) => !used.has(u.id) && !u.objectNumber)
          .map((u) => ({ id: u.id, label: `${u.projectNumber ?? u.number}${u.meterNumber ? ` (skaitliukas ${u.meterNumber})` : ""}`, group: "unit" as const }))
          .sort(natural),
        ...(await prisma.commonMeter.findMany({ where: { buildingId, esoObjectNumber: null }, select: { id: true, name: true } }))
          .map((m) => ({ id: `meter:${m.id}`, label: m.name, group: "meter" as const }))
          .sort(natural),
      ]
    : [];

  // The bill: apartments are the statement lines matched to units, everything else
  // (stairwells, parking, construction supply) is common.
  let bill: EsoBill | null = null;
  const t = statement.totals;
  if (periods.length === 1 && t.totalMilli !== null && t.powerFeeNetMilli !== null) {
    const { year, month } = periods[0];
    const apartmentsKwh = Math.round(matched.filter((m) => m.unit).reduce((sum, m) => sum + m.e.difference, 0));
    const allKwh = t.kwh ?? Math.round(statement.entries.reduce((sum, e) => sum + e.difference, 0));
    // The ESO invoice this statement details (a month may have several): by its number.
    const inv = (await supplierSlot({ buildingId, supplier: "ESO", year, month, buyer: "", number: statement.series?.replace(/\s+Nr\.\s+/, " ") ?? null })).existing;
    const netMilli = t.netMilli ?? Math.round(t.totalMilli / 1.21 / 10) * 10;
    const commonObjects = new Set(
      (await prisma.commonMeter.findMany({ where: { buildingId, esoObjectNumber: { not: null } } })).map((m) => m.esoObjectNumber!.trim())
    );
    const commonFees = statement.powerFees.filter((f) => commonObjects.has(f.objectNr));
    bill = {
      year,
      month,
      number: statement.series?.replace(/\s+Nr\.\s+/, " ") ?? null,
      issueDate: /Sąskaita išrašyta\s+(\d{4}-\d{2}-\d{2})/.exec(text)?.[1] ?? null,
      netMilli,
      vatMilli: t.totalMilli - netMilli,
      totalMilli: t.totalMilli,
      powerFeeNetMilli: t.powerFeeNetMilli,
      powerKw: t.powerKw,
      apartmentsKwh,
      commonKwh: allKwh - apartmentsKwh,
      powerFees: statement.powerFees,
      commonPowerFeeNetMilli: commonFees.length ? commonFees.reduce((sum, f) => sum + f.netMilli, 0) : null,
      stored: inv
        ? {
            number: inv.number,
            netMilli: inv.netMilli,
            vatMilli: inv.vatMilli,
            totalMilli: inv.totalMilli,
            powerFeeNetMilli: inv.powerFeeNetMilli,
            kwh: inv.kwh,
            provisional: provisional(inv.note),
          }
        : null,
      differences: [],
    };
    if (inv) {
      const eur = (m: number | null) => (m === null ? "—" : `${(m / 1000).toFixed(2).replace(".", ",")} €`);
      const pairs: Array<[string, number | null, number | null, boolean]> = [
        ["suma be PVM", inv.netMilli, bill.netMilli, true],
        ["PVM", inv.vatMilli, bill.vatMilli, true],
        ["suma su PVM", inv.totalMilli, bill.totalMilli, true],
        ["galios dedamoji be PVM", inv.powerFeeNetMilli, bill.powerFeeNetMilli, true],
        ["kWh", inv.kwh, allKwh, false],
      ];
      for (const [label, a, b, money] of pairs) {
        if (a !== null && b !== null && Math.abs(a - b) > (money ? ESO_TOLERANCE_MILLI : 0)) bill.differences.push(`${label}: ${money ? eur(a) : a} (sąskaita) ≠ ${money ? eur(b) : b} (išklotinė)`);
      }
    }
  }
  return { fileName: file.name, series: statement.series, rows, unmatched, candidates, bill };
}

export type EsoApproval = {
  unitId: string;
  year: number;
  month: number;
  from: number;
  to: number;
  difference: number;
  night?: { from: number; to: number; difference: number };
};

/** Stores the approved lines' "Rodmuo iki" as the month's electricity meter reading. */
export async function applyEsoAction(
  buildingId: string,
  series: string | null,
  items: EsoApproval[]
): Promise<{ error?: string; applied?: number }> {
  const ctx = await requireAdminBuilding(buildingId);
  if ("error" in ctx) return { error: ctx.error };
  const { user, building } = ctx;

  const units = await prisma.unit.findMany({
    where: { buildingId, id: { in: items.map((i) => i.unitId) } },
    select: { id: true, number: true, projectNumber: true, trackElectricity: true, electricityTwoZone: true },
  });
  const unitById = new Map(units.map((u) => [u.id, u]));

  let applied = 0;
  const prevOf = (year: number, month: number) => (month === 1 ? { year: year - 1, month: 12 } : { year, month: month - 1 });

  // Stairwell / parking meters.
  const meterItems = items.filter((i) => i.unitId.startsWith("meter:"));
  const meters = await prisma.commonMeter.findMany({
    where: { buildingId, id: { in: meterItems.map((i) => i.unitId.slice(6)) } },
  });
  for (const item of meterItems) {
    const meter = meters.find((m) => m.id === item.unitId.slice(6));
    if (!meter || !Number.isFinite(item.to) || item.to < 0) continue;
    const prev = prevOf(item.year, item.month);
    const hasPrev = await prisma.commonMeterReading.findUnique({
      where: { meterId_year_month: { meterId: meter.id, year: prev.year, month: prev.month } },
    });
    if (!hasPrev) {
      await prisma.commonMeterReading.create({ data: { meterId: meter.id, year: prev.year, month: prev.month, electricity: item.from } });
    }
    await prisma.commonMeterReading.upsert({
      where: { meterId_year_month: { meterId: meter.id, year: item.year, month: item.month } },
      create: { meterId: meter.id, year: item.year, month: item.month, electricity: item.to },
      update: { electricity: item.to },
    });
    applied++;
    await logAction(
      { id: user.id, name: user.name, organizationId: user.organizationId },
      "reading.eso",
      `ESO ${series ?? ""}: ${building.name}, ${meter.name}, ${MONTHS_LT[item.month - 1].toLowerCase()} ${item.year}: Elektra → ${item.to} (nuo ${item.from}, skirtumas ${item.difference})`,
      { entityType: "building", entityId: buildingId }
    );
  }

  for (const item of items) {
    if (item.unitId.startsWith("meter:")) continue;
    const unit = unitById.get(item.unitId);
    if (!unit || !Number.isFinite(item.to) || item.to < 0) continue;
    const { year, month } = item;

    const existing = await prisma.meterReading.findUnique({
      where: { unitId_year_month: { unitId: unit.id, year, month } },
    });
    // A day/night meter: the night zone goes to its own reading.
    const night = item.night && Number.isFinite(item.night.to) && item.night.to >= 0 ? item.night : null;
    if (night && !unit.electricityTwoZone) await prisma.unit.update({ where: { id: unit.id }, data: { electricityTwoZone: true } });
    const nightData = night ? { electricityNight: night.to } : {};
    const values = {
      coldWater: existing?.coldWater ?? null,
      hotWater: existing?.hotWater ?? null,
      heating: existing?.heating ?? null,
      electricity: item.to,
    };
    const status = readingState(values, unit.trackElectricity) === "ok" ? "SUBMITTED" : "DRAFT";
    // Without a reading for the month before, the month's consumption would be
    // unknown: the statement's „Rodmuo nuo“ is that reading.
    const prev = prevOf(year, month);
    const prevReading = await prisma.meterReading.findUnique({
      where: { unitId_year_month: { unitId: unit.id, year: prev.year, month: prev.month } },
      select: { electricity: true, electricityLegacy: true, electricityNight: true },
    });
    if (!prevReading || prevReading.electricity === null || prevReading.electricityLegacy) {
      const prevNight = night ? { electricityNight: night.from } : {};
      await prisma.meterReading.upsert({
        where: { unitId_year_month: { unitId: unit.id, year: prev.year, month: prev.month } },
        create: { unitId: unit.id, year: prev.year, month: prev.month, electricity: item.from, electricityLegacy: false, ...prevNight, status: "DRAFT" },
        update: { electricity: item.from, electricityLegacy: false, ...prevNight },
      });
    } else if (night && prevReading.electricityNight === null) {
      await prisma.meterReading.update({
        where: { unitId_year_month: { unitId: unit.id, year: prev.year, month: prev.month } },
        data: { electricityNight: night.from },
      });
    }
    await prisma.meterReading.upsert({
      where: { unitId_year_month: { unitId: unit.id, year, month } },
      create: { unitId: unit.id, year, month, electricity: item.to, electricityLegacy: false, ...nightData, status },
      update: { electricity: item.to, electricityLegacy: false, ...nightData, status },
    });
    applied++;

    const before =
      existing?.electricity == null
        ? "—"
        : `${existing.electricity}${existing.electricityLegacy ? " (senas suvartojimas)" : ""}`;
    await logAction(
      { id: user.id, name: user.name, organizationId: user.organizationId },
      "reading.eso",
      `ESO ${series ?? ""}: ${building.name}, ${unit.projectNumber ?? unit.number}, ${MONTHS_LT[month - 1].toLowerCase()} ${year}: Elektra ${before} → ${item.to} (nuo ${item.from}, iki ${item.to}, skirtumas ${item.difference})${
        night ? `; naktinis → ${night.to} (nuo ${night.from}, skirtumas ${night.difference})` : ""
      }`,
      {
        entityType: "unit",
        entityId: unit.id,
        details: {
          period: `${year}-${String(month).padStart(2, "0")}`,
          series,
          before: existing ? { electricity: existing.electricity, legacy: existing.electricityLegacy } : null,
          after: { electricity: item.to, from: item.from, difference: item.difference, ...(night ? { night } : {}) },
        },
      }
    );
  }

  revalidatePath(`/app/objects/${buildingId}/readings`);
  return { applied };
}

/** An ESO invoice that came from the „Elektra“ sheet or a statement, not from the invoice PDF. */
const provisional = (note: string | null) => Boolean(note && /lapo|išklotinės/.test(note));

/**
 * Stores the statement's kWh split (apartments / common areas) and, while there
 * is no ESO invoice from its PDF yet, the statement's amounts as that invoice.
 * An invoice uploaded in Tiekėjai is never replaced: the statement only checks it.
 */
export async function saveEsoBillAction(
  buildingId: string,
  bill: Pick<
    EsoBill,
    | "year"
    | "month"
    | "number"
    | "issueDate"
    | "netMilli"
    | "vatMilli"
    | "totalMilli"
    | "powerFeeNetMilli"
    | "apartmentsKwh"
    | "commonKwh"
    | "powerFees"
  >
): Promise<{ error?: string; message?: string }> {
  const ctx = await requireAdminBuilding(buildingId);
  if ("error" in ctx) return { error: ctx.error };
  const { user, building } = ctx;
  const { year, month } = bill;
  const nums = [bill.netMilli, bill.vatMilli, bill.totalMilli, bill.powerFeeNetMilli, bill.apartmentsKwh, bill.commonKwh];
  if (nums.some((v) => !Number.isFinite(v) || v < 0) || month < 1 || month > 12) return { error: "Neteisingi sąskaitos duomenys." };

  const ym = `${year}-${String(month).padStart(2, "0")}`;
  const split = { apartmentsKwh: Math.round(bill.apartmentsKwh), commonKwh: Math.round(bill.commonKwh) };
  await prisma.electricityMonth.upsert({
    where: { buildingId_year_month: { buildingId, year, month } },
    create: { buildingId, year, month, ...split, note: "Iš ESO išklotinės" },
    update: split,
  });

  const fees = (bill.powerFees ?? []).filter((f) => typeof f.objectNr === "string" && Number.isFinite(f.netMilli) && f.netMilli >= 0);
  const commonFee = await storeCommonPowerFee(buildingId, year, month, fees);

  const slot = await supplierSlot({ buildingId, supplier: "ESO", year, month, buyer: "", number: bill.number });
  const inv = slot.existing;
  let invoiceNote = "ESO sąskaita jau įkelta — išklotinė jos nekeičia.";
  if (!inv || provisional(inv.note)) {
    const data = {
      number: bill.number,
      issueDate: bill.issueDate ? new Date(`${bill.issueDate}T00:00:00Z`) : null,
      netMilli: Math.round(bill.netMilli),
      vatMilli: Math.round(bill.vatMilli),
      totalMilli: Math.round(bill.totalMilli),
      powerFeeNetMilli: Math.round(bill.powerFeeNetMilli),
      kwh: split.apartmentsKwh + split.commonKwh,
      note: "Iš ESO išklotinės",
    };
    if (inv) await prisma.supplierInvoice.update({ where: { id: inv.id }, data });
    else await prisma.supplierInvoice.create({ data: { buildingId, supplier: "ESO", year, month, docKey: slot.docKey, ...data } });
    invoiceNote = "ESO sąskaitos sumos įrašytos iš išklotinės (įkėlus sąskaitos PDF, bus patikrinta).";
  }
  const price = priceSentence(ym, await recomputeElectricityPrice(buildingId, year, month));
  await logAction(
    { id: user.id, name: user.name, organizationId: user.organizationId },
    "supplier.invoice",
    `${building.name} ${ym}: ESO išklotinė — butai ${split.apartmentsKwh} kWh, bendros ${split.commonKwh} kWh; ` +
      `suma be PVM ${(bill.netMilli / 1000).toFixed(2)} €, galios dedamoji ${(bill.powerFeeNetMilli / 1000).toFixed(2)} €`,
    { entityType: "building", entityId: buildingId }
  );
  revalidatePath(`/app/objects/${buildingId}/tariffs`);
  revalidatePath(`/app/objects/${buildingId}/suppliers`);
  return {
    message:
      `Įrašyta: butai ${split.apartmentsKwh} kWh, bendros patalpos ${split.commonKwh} kWh` +
      (commonFee === null ? ". " : `, laiptinių ir parkingo galios dedamoji ${(commonFee / 1000).toFixed(2).replace(".", ",")} € be PVM. `) +
      `${invoiceNote} ` +
      price,
  };
}

/**
 * Assigns an ESO object the statement did not recognise: to a unit (its
 * „Skaitliuko nr.“ becomes the object number) or to a common meter.
 */
export async function assignEsoObjectAction(
  buildingId: string,
  objectNr: string,
  targetId: string,
  meter: string | null = null
): Promise<{ error?: string; success?: boolean }> {
  const ctx = await requireAdminBuilding(buildingId);
  if ("error" in ctx) return { error: ctx.error };
  const { user, building } = ctx;
  const nr = objectNr.trim();
  if (!/^[\w-]{3,40}$/.test(nr)) return { error: "Neteisingas objekto numeris." };
  const actor = { id: user.id, name: user.name, organizationId: user.organizationId };

  if (targetId.startsWith("meter:")) {
    const meter = await prisma.commonMeter.findFirst({ where: { id: targetId.slice(6), buildingId } });
    if (!meter) return { error: "Skaitliukas nerastas." };
    await prisma.commonMeter.update({ where: { id: meter.id }, data: { esoObjectNumber: nr } });
    await logAction(actor, "eso.assign", `„${building.name}“: ESO objektas ${nr} → ${meter.name}`, { entityType: "commonMeter", entityId: meter.id });
  } else {
    const unit = await prisma.unit.findFirst({ where: { id: targetId, buildingId } });
    if (!unit) return { error: "Butas nerastas." };
    const other = await prisma.unit.findFirst({ where: { buildingId, objectNumber: nr, id: { not: unit.id } }, select: { number: true, projectNumber: true } });
    if (other) return { error: `Objektas ${nr} jau priskirtas ${other.projectNumber ?? other.number}.` };
    // The meter: from the line itself (ESO), else the building's ESO statements (Enefit has none).
    const m = (meter && normalizeMeter(meter)) || (await meterOfObject(buildingId, nr));
    await prisma.unit.update({ where: { id: unit.id }, data: { objectNumber: nr, ...(m ? { meterNumber: m } : {}) } });
    await logAction(
      actor,
      "eso.assign",
      `„${building.name}“: objektas ${nr}${m ? `, skaitliukas ${m}` : ""} → ${unit.projectNumber ?? unit.number}` +
        `${unit.objectNumber ? ` (buvo objektas ${unit.objectNumber})` : ""}${m && unit.meterNumber && unit.meterNumber !== m ? ` (buvo skaitliukas ${unit.meterNumber})` : ""}`,
      { entityType: "unit", entityId: unit.id }
    );
  }
  revalidatePath(`/app/objects/${buildingId}/suppliers`);
  revalidatePath(`/app/objects/${buildingId}/rooms`);
  return { success: true };
}

/** „Elektra nesekama“: the owner signed with ESO directly, no more readings for this unit. */
export async function stopTrackingElectricityAction(buildingId: string, unitId: string): Promise<{ error?: string; success?: boolean }> {
  const ctx = await requireAdminBuilding(buildingId);
  if ("error" in ctx) return { error: ctx.error };
  const { user, building } = ctx;
  if (!user.permissions.canManageUnits) return { error: "Neturite teisės keisti patalpų nustatymų." };
  const unit = await prisma.unit.findFirst({ where: { id: unitId, buildingId } });
  if (!unit) return { error: "Butas nerastas." };
  await prisma.unit.update({ where: { id: unit.id }, data: { trackElectricity: false } });
  await logAction(
    { id: user.id, name: user.name, organizationId: user.organizationId },
    "unit.update",
    `Patalpa ${unit.projectNumber ?? unit.number} („${building.name}"): elektra nebesekama (ESO išklotinėje rodmenų nėra)`,
    { entityType: "unit", entityId: unit.id }
  );
  revalidatePath(`/app/objects/${buildingId}/rooms`);
  revalidatePath(`/app/objects/${buildingId}/readings`);
  return { success: true };
}
