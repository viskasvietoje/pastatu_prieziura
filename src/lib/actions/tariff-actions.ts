"use server";

import { revalidatePath } from "next/cache";
import { buildingCompanies } from "@/lib/companies";
import { prisma } from "@/lib/prisma";
import { requireUser, canAccessBuilding } from "@/lib/current-user";
import { logAction } from "@/lib/audit";
import { externalPrices, lastFinalMonth, saveExternalPrices } from "@/lib/tariffs/sync";

export type TariffActionResult = { error?: string; success?: string };

const ym = (y: number, m: number) => `${y}-${String(m).padStart(2, "0")}`;

async function guard(buildingId: string) {
  const user = await requireUser();
  if (!user.permissions.canManageTariffs || !canAccessBuilding(user, buildingId)) return { user, building: null };
  const building = await prisma.building.findFirst({ where: { id: buildingId, organizationId: user.organizationId } });
  return { user, building };
}
const actor = (u: { id: string; name: string; organizationId: string }) => ({ id: u.id, name: u.name, organizationId: u.organizationId });

/** "0,0837" / "0.0837" / "" → micro-euros or null; NaN when not a number. */
function parseEur(v: FormDataEntryValue | null): number | null {
  const s = String(v ?? "").trim().replace(/\s/g, "").replace(",", ".");
  if (s === "") return null;
  const n = Number(s);
  return Number.isFinite(n) && n >= 0 ? Math.round(Number((n * 1_000_000).toPrecision(12))) : NaN;
}

const FIELDS = [
  ["heatingMicro", "Šildymas"],
  ["hotWaterMicro", "Karštas vanduo"],
  ["coldWaterMicro", "Šaltas vanduo"],
  ["meterFeeMicro", "Skaitiklio mokestis"],
  ["electricityMicro", "Elektra"],
  ["commonElectricityMicro", "Bendra elektra"],
  ["commonHeatingMicro", "Bendras šildymas"],
] as const;

export async function saveTariffMonthAction(
  buildingId: string,
  year: number,
  month: number,
  _prev: TariffActionResult,
  fd: FormData
): Promise<TariffActionResult> {
  const { user, building } = await guard(buildingId);
  if (!building) return { error: "Neturite teisės keisti tarifų." };
  const data: Record<string, number | null> = {};
  for (const [key, label] of FIELDS) {
    // Only the columns of the company shown are in the form; the others stay as they are.
    if (!fd.has(key)) continue;
    const v = parseEur(fd.get(key));
    if (Number.isNaN(v)) return { error: `${label}: neteisinga kaina.` };
    // Common tariffs (€/m²) are kept to 4 decimals like the others.
    data[key] = v !== null && (key === "commonElectricityMicro" || key === "commonHeatingMicro") ? Math.round(v / 100) * 100 : v;
  }
  const before = await prisma.tariffMonth.findUnique({ where: { buildingId_year_month: { buildingId, year, month } } });
  await prisma.tariffMonth.upsert({
    where: { buildingId_year_month: { buildingId, year, month } },
    create: { buildingId, year, month, ...data },
    update: data,
  });
  const changes = FIELDS.filter(([k]) => k in data && (before?.[k] ?? null) !== data[k]).map(
    ([k, label]) => `${label}: ${before?.[k] == null ? "—" : before[k]! / 1e6} → ${data[k] == null ? "—" : data[k]! / 1e6}`
  );
  if (changes.length) {
    await logAction(actor(user), "tariff.update", `${building.name} ${ym(year, month)}: ${changes.join("; ")}`, {
      entityType: "building",
      entityId: buildingId,
    });
  }
  revalidatePath(`/app/objects/${buildingId}/tariffs`);
  return { success: "Išsaugota." };
}

/**
 * Does now what the daily 12:00 update does, for this building: the month just
 * gone (final prices) and the current one (preliminary) from Miesto gijos and
 * Vilniaus vandenys, saved right away. For when the automatic update failed.
 */
export async function refreshExternalPricesAction(buildingId: string): Promise<TariffActionResult> {
  const { user, building } = await guard(buildingId);
  if (!building) return { error: "Neturite teisės keisti tarifų." };
  const last = lastFinalMonth();
  const current = last.month === 12 ? { year: last.year + 1, month: 1 } : { year: last.year, month: last.month + 1 };
  const done: string[] = [];
  const failed: string[] = [];
  for (const m of [last, current]) {
    try {
      await saveExternalPrices(buildingId, m.year, m.month, await externalPrices(m.year, m.month));
      done.push(ym(m.year, m.month));
    } catch (err) {
      failed.push(`${ym(m.year, m.month)}: ${(err as Error).message}`);
    }
  }
  if (done.length) {
    await logAction(actor(user), "tariff.update", `${building.name} ${done.join(", ")}: kainos iš Miesto gijos ir Vilniaus vandenų (atnaujinta ranka)`, {
      entityType: "building",
      entityId: buildingId,
    });
  }
  revalidatePath(`/app/objects/${buildingId}/tariffs`);
  if (!done.length) return { error: `Nepavyko: ${failed.join("; ")}` };
  return { success: `Atnaujinta: ${done.join(", ")}${failed.length ? `. Nepavyko — ${failed.join("; ")}` : ""}.` };
}

/** A company's fixed price of an invoice line (e.g. „Administravimo paslaugos“ €/m²); empty — from the month's tariffs. */
export async function saveServicePriceAction(
  buildingId: string,
  serviceId: string,
  _prev: TariffActionResult,
  fd: FormData
): Promise<TariffActionResult> {
  const { user, building } = await guard(buildingId);
  if (!building) return { error: "Neturite teisės keisti tarifų." };
  const cs = await prisma.companyService.findFirst({
    where: { id: serviceId, company: { organizationId: user.organizationId } },
    include: { company: { select: { name: true } } },
  });
  if (!cs) return { error: "Paslauga nerasta." };
  const v = parseEur(fd.get("price"));
  if (Number.isNaN(v) || v === null) return { error: "Įveskite kainą." };
  const name = String(fd.get("name") ?? "").trim() || cs.name;
  await prisma.companyService.update({ where: { id: cs.id }, data: { priceMicro: v, name } });
  const changes = [
    cs.priceMicro !== v ? `kaina ${cs.priceMicro === null ? "—" : cs.priceMicro / 1e6} → ${v / 1e6} €/${cs.unitLabel}` : null,
    cs.name !== name ? `pavadinimas „${cs.name}“ → „${name}“` : null,
  ].filter(Boolean);
  if (changes.length) {
    await logAction(actor(user), "tariff.update", `${cs.company.name}: „${cs.name}“ — ${changes.join("; ")}`, {
      entityType: "building",
      entityId: buildingId,
    });
  }
  revalidatePath(`/app/objects/${buildingId}/tariffs`);
  return { success: "Išsaugota." };
}

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/** Adds an extra invoice line for some months: for every invoiced unit, one section, or one unit. */
export async function addExtraChargeAction(
  buildingId: string,
  companyId: string,
  _prev: TariffActionResult,
  fd: FormData
): Promise<TariffActionResult> {
  const { user, building } = await guard(buildingId);
  if (!building) return { error: "Neturite teisės keisti tarifų." };
  const company = await prisma.company.findFirst({ where: { id: companyId, ...buildingCompanies(user.organizationId, buildingId) }, select: { name: true } });
  if (!company) return { error: "Įmonė nerasta." };

  const name = String(fd.get("name") ?? "").trim();
  if (!name) return { error: "Įveskite eilutės pavadinimą." };
  if (name.length > 120) return { error: "Per ilgas pavadinimas." };
  const price = parseEur(fd.get("price"));
  if (price === null || Number.isNaN(price) || price === 0) return { error: "Įveskite kainą." };
  const basis = fd.get("basis") === "AREA" ? "AREA" : "MONTHLY";
  const target = String(fd.get("target") ?? "ALL");
  if (target !== "ALL" && target !== "SECTION" && target !== "UNIT") return { error: "Pasirinkite, kam taikoma." };
  const fromMonth = String(fd.get("from") ?? "");
  const toMonth = String(fd.get("to") ?? "") || fromMonth;
  if (!MONTH.test(fromMonth) || !MONTH.test(toMonth)) return { error: "Pasirinkite laikotarpį." };
  if (toMonth < fromMonth) return { error: "Laikotarpio pabaiga ankstesnė už pradžią." };

  let section: string | null = null;
  let unitId: string | null = null;
  let whom = "visiems butams";
  if (target === "SECTION") {
    section = String(fd.get("section") ?? "").trim().toUpperCase();
    if (!/^\p{L}$/u.test(section)) return { error: "Pasirinkite korpusą." };
    whom = `${section} korpusui`;
  } else if (target === "UNIT") {
    const unit = await prisma.unit.findFirst({ where: { id: String(fd.get("unitId") ?? ""), buildingId }, select: { id: true, projectNumber: true, number: true } });
    if (!unit) return { error: "Pasirinkite butą." };
    unitId = unit.id;
    whom = `butui ${unit.projectNumber ?? unit.number}`;
  }

  await prisma.extraCharge.create({
    data: {
      buildingId,
      companyId,
      name,
      basis,
      unitLabel: basis === "AREA" ? "m²" : "mėn.",
      priceMicro: price,
      target,
      section,
      unitId,
      fromMonth,
      toMonth,
      createdByName: user.name,
    },
  });
  await logAction(
    actor(user),
    "tariff.extra.add",
    `${company.name}: papildoma eilutė „${name}“ ${price / 1e6} €/${basis === "AREA" ? "m²" : "mėn."}, ${whom}, ${fromMonth === toMonth ? fromMonth : `${fromMonth} – ${toMonth}`}`,
    { entityType: "building", entityId: buildingId }
  );
  revalidatePath(`/app/objects/${buildingId}/tariffs`);
  revalidatePath(`/app/objects/${buildingId}/billing`);
  return { success: "Eilutė pridėta." };
}

/** Removes an extra line; invoices already written keep it. */
export async function deleteExtraChargeAction(buildingId: string, id: string): Promise<TariffActionResult> {
  const { user, building } = await guard(buildingId);
  if (!building) return { error: "Neturite teisės keisti tarifų." };
  const x = await prisma.extraCharge.findFirst({ where: { id, buildingId }, include: { company: { select: { name: true } } } });
  if (!x) return { error: "Eilutė nerasta." };
  await prisma.extraCharge.delete({ where: { id } });
  await logAction(actor(user), "tariff.extra.delete", `${x.company.name}: pašalinta papildoma eilutė „${x.name}“ (${x.fromMonth} – ${x.toMonth})`, {
    entityType: "building",
    entityId: buildingId,
  });
  revalidatePath(`/app/objects/${buildingId}/tariffs`);
  revalidatePath(`/app/objects/${buildingId}/billing`);
  return { success: "Pašalinta." };
}
