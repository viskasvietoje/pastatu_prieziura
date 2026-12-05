"use server";

import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireUser } from "@/lib/current-user";
import { logAction } from "@/lib/audit";
import { MONTHS_LT, readingState } from "@/lib/readings";
import { meterKey, parseEsoText } from "@/lib/eso-parser";
import { electricityPriceMicro } from "@/lib/tariffs/electricity";

const run = promisify(execFile);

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
};

/** The month's ESO bill, for the electricity price (Tarifai). Amounts with VAT. */
export type EsoBill = {
  year: number;
  month: number;
  esoMilli: number;
  powerFeeMilli: number;
  powerKw: number | null;
  apartmentsKwh: number;
  commonKwh: number;
  /** What is stored for the month now. */
  stored: { esoMilli: number | null; powerFeeMilli: number | null; supplierMilli: number | null; kwh: number | null } | null;
};

export type EsoPreview = {
  error?: string;
  fileName?: string;
  series?: string | null;
  bill?: EsoBill | null;
  rows?: EsoRow[];
  unmatched?: EsoUnmatched[];
};

async function pdfToText(file: File): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "eso-"));
  try {
    const path = join(dir, "statement.pdf");
    await writeFile(path, Buffer.from(await file.arrayBuffer()));
    const { stdout } = await run("pdftotext", ["-layout", "-enc", "UTF-8", path, "-"], {
      maxBuffer: 20 * 1024 * 1024,
    });
    return stdout;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

async function requireAdminBuilding(buildingId: string) {
  const user = await requireUser();
  if (!user.isSystemRole) return { error: "ESO sąskaitas gali įkelti tik administratorius." } as const;
  const building = await prisma.building.findFirst({
    where: { id: buildingId, organizationId: user.organizationId },
    select: { id: true, name: true },
  });
  if (!building) return { error: "Objektas nerastas." } as const;
  return { user, building } as const;
}

/** Reads one statement and compares it with the system. Writes nothing. */
export async function parseEsoAction(buildingId: string, formData: FormData): Promise<EsoPreview> {
  const ctx = await requireAdminBuilding(buildingId);
  if ("error" in ctx) return { error: ctx.error };

  const file = formData.get("pdf");
  if (!(file instanceof File) || file.size === 0) return { error: "Pasirinkite PDF failą." };

  let text: string;
  try {
    text = await pdfToText(file);
  } catch (err) {
    const missing = (err as NodeJS.ErrnoException).code === "ENOENT";
    return {
      fileName: file.name,
      error: missing
        ? "Serveryje nėra PDF skaitymo įrankio (poppler-utils). Paleiskite update.sh, kad būtų perstatytas konteineris."
        : "Nepavyko perskaityti PDF failo.",
    };
  }

  const statement = parseEsoText(text);
  if (statement.entries.length === 0) {
    return { fileName: file.name, error: "Faile neradau ESO išplėstinės skaičiuotės rodmenų." };
  }

  const units = await prisma.unit.findMany({
    where: { buildingId },
    select: { id: true, number: true, projectNumber: true, meterNumber: true },
  });
  const byProject = new Map(units.filter((u) => u.projectNumber).map((u) => [u.projectNumber!.toUpperCase(), u]));
  const byMeter = new Map(units.filter((u) => u.meterNumber).map((u) => [meterKey(u.meterNumber!), u]));

  const matched = statement.entries.map((e) => ({
    e,
    // The unit card's „Skaitliuko nr.“ is usually the ESO object number.
    unit:
      byMeter.get(meterKey(e.objectNr)) || (e.meterNumber && byMeter.get(meterKey(e.meterNumber))) || (e.projectNumber && byProject.get(e.projectNumber)) || null,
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

    const systemMeter = unit.meterNumber ? meterKey(unit.meterNumber) : null;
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
      warning: e.warning,
      current: { value, legacy },
      check,
    });
  }
  for (const u of statement.unreadable) {
    unmatched.push({ ...u, meterNumber: null, to: null, difference: null });
  }

  rows.sort((a, b) => a.unitLabel.localeCompare(b.unitLabel, "lt", { numeric: true }));

  // The bill: apartments are the statement lines matched to units, everything else
  // (stairwells, parking, construction supply) is common.
  let bill: EsoBill | null = null;
  const t = statement.totals;
  if (periods.length === 1 && t.totalMilli !== null && t.powerFeeNetMilli !== null) {
    const { year, month } = periods[0];
    const apartmentsKwh = Math.round(matched.filter((m) => m.unit).reduce((sum, m) => sum + m.e.difference, 0));
    const allKwh = t.kwh ?? Math.round(statement.entries.reduce((sum, e) => sum + e.difference, 0));
    const stored = await prisma.electricityMonth.findUnique({ where: { buildingId_year_month: { buildingId, year, month } } });
    bill = {
      year,
      month,
      esoMilli: t.totalMilli,
      powerFeeMilli: Math.round((t.powerFeeNetMilli * 1.21) / 10) * 10,
      powerKw: t.powerKw,
      apartmentsKwh,
      commonKwh: allKwh - apartmentsKwh,
      stored: stored
        ? {
            esoMilli: stored.esoMilli,
            powerFeeMilli: stored.powerFeeMilli,
            supplierMilli: stored.supplierMilli,
            kwh: stored.apartmentsKwh === null && stored.commonKwh === null ? null : (stored.apartmentsKwh ?? 0) + (stored.commonKwh ?? 0),
          }
        : null,
    };
  }
  return { fileName: file.name, series: statement.series, rows, unmatched, bill };
}

export type EsoApproval = {
  unitId: string;
  year: number;
  month: number;
  from: number;
  to: number;
  difference: number;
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
    select: { id: true, number: true, projectNumber: true, trackElectricity: true },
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
      select: { electricity: true, electricityLegacy: true },
    });
    if (!prevReading || prevReading.electricity === null || prevReading.electricityLegacy) {
      await prisma.meterReading.upsert({
        where: { unitId_year_month: { unitId: unit.id, year: prev.year, month: prev.month } },
        create: { unitId: unit.id, year: prev.year, month: prev.month, electricity: item.from, electricityLegacy: false, status: "DRAFT" },
        update: { electricity: item.from, electricityLegacy: false },
      });
    }
    await prisma.meterReading.upsert({
      where: { unitId_year_month: { unitId: unit.id, year, month } },
      create: { unitId: unit.id, year, month, electricity: item.to, electricityLegacy: false, status },
      update: { electricity: item.to, electricityLegacy: false, status },
    });
    applied++;

    const before =
      existing?.electricity == null
        ? "—"
        : `${existing.electricity}${existing.electricityLegacy ? " (senas suvartojimas)" : ""}`;
    await logAction(
      { id: user.id, name: user.name, organizationId: user.organizationId },
      "reading.eso",
      `ESO ${series ?? ""}: ${building.name}, ${unit.projectNumber ?? unit.number}, ${MONTHS_LT[month - 1].toLowerCase()} ${year}: Elektra ${before} → ${item.to} (nuo ${item.from}, iki ${item.to}, skirtumas ${item.difference})`,
      {
        entityType: "unit",
        entityId: unit.id,
        details: {
          period: `${year}-${String(month).padStart(2, "0")}`,
          series,
          before: existing ? { electricity: existing.electricity, legacy: existing.electricityLegacy } : null,
          after: { electricity: item.to, from: item.from, difference: item.difference },
        },
      }
    );
  }

  revalidatePath(`/app/objects/${buildingId}/readings`);
  return { applied };
}

/**
 * Stores the statement's bill as the month's ESO amount, power fee and kWh
 * (Tarifai), keeping the supplier's amount, and works the electricity price
 * out again when everything is there.
 */
export async function saveEsoBillAction(
  buildingId: string,
  series: string | null,
  bill: Pick<EsoBill, "year" | "month" | "esoMilli" | "powerFeeMilli" | "apartmentsKwh" | "commonKwh">
): Promise<{ error?: string; priceMicro?: number | null }> {
  const ctx = await requireAdminBuilding(buildingId);
  if ("error" in ctx) return { error: ctx.error };
  const { user, building } = ctx;
  const { year, month } = bill;
  const nums = [bill.esoMilli, bill.powerFeeMilli, bill.apartmentsKwh, bill.commonKwh];
  if (nums.some((v) => !Number.isFinite(v) || v < 0) || month < 1 || month > 12) return { error: "Neteisingi sąskaitos duomenys." };

  const where = { buildingId_year_month: { buildingId, year, month } };
  const data = {
    esoMilli: Math.round(bill.esoMilli),
    powerFeeMilli: Math.round(bill.powerFeeMilli),
    apartmentsKwh: Math.round(bill.apartmentsKwh),
    commonKwh: Math.round(bill.commonKwh),
  };
  const saved = await prisma.electricityMonth.upsert({
    where,
    create: { buildingId, year, month, ...data, note: `ESO ${series ?? ""}`.trim() },
    update: data,
  });
  const priceMicro = electricityPriceMicro(saved);
  if (priceMicro !== null && saved.supplierMilli !== null) {
    await prisma.tariffMonth.upsert({
      where,
      create: { buildingId, year, month, electricityMicro: priceMicro },
      update: { electricityMicro: priceMicro },
    });
  }
  await logAction(
    { id: user.id, name: user.name, organizationId: user.organizationId },
    "tariff.update",
    `${building.name} ${year}-${String(month).padStart(2, "0")}: ESO sąskaita ${(data.esoMilli / 1000).toFixed(2)} €, galios dedamoji ${(data.powerFeeMilli / 1000).toFixed(2)} €, ${data.apartmentsKwh + data.commonKwh} kWh`,
    { entityType: "building", entityId: buildingId }
  );
  revalidatePath(`/app/objects/${buildingId}/tariffs`);
  return { priceMicro: saved.supplierMilli !== null ? priceMicro : null };
}
