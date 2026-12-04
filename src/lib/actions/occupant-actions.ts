"use server";

import { revalidatePath } from "next/cache";
import { UnitOccupancyStatus, UnitOwnerType } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { requireUser, canAccessBuilding } from "@/lib/current-user";
import { logAction } from "@/lib/audit";
import type { ActionResult } from "@/lib/actions/building-actions";
import { BEGINNING, occupantFromUnit, syncCurrentOccupants, ymKey } from "@/lib/occupants";

const STATUSES = new Set<string>(Object.values(UnitOccupancyStatus));
const OWNER_TYPES = new Set<string>(Object.values(UnitOwnerType));
const STATUS_LT: Record<string, string> = { VACANT: "laisvas", RENTED: "nuomininkas", SOLD: "savininkas" };

const text = (fd: FormData, key: string) => String(fd.get(key) ?? "").trim() || null;
const actorOf = (u: { id: string; name: string; organizationId: string }) => ({
  id: u.id,
  name: u.name,
  organizationId: u.organizationId,
});
const ym = (y: number, m: number) => `${y}-${String(m).padStart(2, "0")}`;

function revalidateBuilding(buildingId: string) {
  revalidatePath(`/app/objects/${buildingId}/rooms`);
  revalidatePath(`/app/objects/${buildingId}/finance`);
}

async function loadUnit(unitId: string) {
  const user = await requireUser();
  const unit = await prisma.unit.findFirst({
    where: { id: unitId, building: { organizationId: user.organizationId } },
    include: { occupants: true },
  });
  if (!unit || !user.permissions.canManageUnits || !canAccessBuilding(user, unit.buildingId)) {
    return { user, unit: null };
  }
  return { user, unit };
}

/** A new owner or tenant from a given month; the previous one keeps their history and debt. */
export async function addOccupantAction(unitId: string, _prev: ActionResult, fd: FormData): Promise<ActionResult> {
  const { user, unit } = await loadUnit(unitId);
  if (!unit) return { error: "Neturite teisės keisti šios patalpos." };

  const from = /^(\d{4})-(\d{2})$/.exec(String(fd.get("from") ?? ""));
  if (!from) return { error: "Nurodykite, nuo kurio mėnesio galioja pakeitimas." };
  const fromYear = Number(from[1]);
  const fromMonth = Number(from[2]);
  if (fromMonth < 1 || fromMonth > 12 || fromYear < 2001) return { error: "Neteisingas mėnuo." };

  const statusRaw = String(fd.get("occupancyStatus") ?? "RENTED");
  const ownerTypeRaw = String(fd.get("ownerType") ?? "INDIVIDUAL");
  const ownerType = (OWNER_TYPES.has(ownerTypeRaw) ? ownerTypeRaw : "INDIVIDUAL") as UnitOwnerType;
  const name = text(fd, "name");
  if (!name && statusRaw !== "VACANT") return { error: "Įrašykite savininko ar nuomininko vardą." };

  const data = {
    fromYear,
    fromMonth,
    occupancyStatus: (STATUSES.has(statusRaw) ? statusRaw : "RENTED") as UnitOccupancyStatus,
    name,
    ownerType,
    companyCode: ownerType === "COMPANY" ? text(fd, "companyCode") : null,
    vatCode: ownerType === "COMPANY" ? text(fd, "vatCode") : null,
    address: text(fd, "address"),
    invoiceEmail: text(fd, "invoiceEmail"),
    bccEmails: String(fd.get("bccEmails") ?? "")
      .split(/[,;\s]+/)
      .map((e) => e.trim())
      .filter(Boolean),
    phone: text(fd, "phone"),
    note: text(fd, "note"),
  };

  if (unit.occupants.some((o) => o.fromYear === fromYear && o.fromMonth === fromMonth)) {
    return { error: `Nuo ${ym(fromYear, fromMonth)} pakeitimas jau įvestas — pirmiausia jį ištrinkite.` };
  }

  await prisma.$transaction(async (tx) => {
    // The first change also records who was there until now.
    if (unit.occupants.length === 0) {
      await tx.unitOccupant.create({
        data: { unitId, fromYear: BEGINNING.year, fromMonth: BEGINNING.month, ...occupantFromUnit(unit) },
      });
    }
    await tx.unitOccupant.create({ data: { unitId, ...data } });
  });
  await syncCurrentOccupants({ unitId });

  await logAction(
    actorOf(user),
    "unit.occupant",
    `Patalpa ${unit.projectNumber ?? unit.number}: nuo ${ym(fromYear, fromMonth)} ${STATUS_LT[data.occupancyStatus]} ${data.name ?? "—"}`,
    { entityType: "unit", entityId: unitId }
  );
  revalidateBuilding(unit.buildingId);
  return { success: true };
}

export async function deleteOccupantAction(occupantId: string): Promise<ActionResult> {
  const occupant = await prisma.unitOccupant.findUnique({ where: { id: occupantId } });
  if (!occupant) return { error: "Įrašas nerastas." };
  const { user, unit } = await loadUnit(occupant.unitId);
  if (!unit) return { error: "Neturite teisės keisti šios patalpos." };

  const first = unit.occupants.reduce((a, b) => (ymKey(a.fromYear, a.fromMonth) <= ymKey(b.fromYear, b.fromMonth) ? a : b));
  if (first.id === occupantId) return { error: "Pirmojo įrašo ištrinti negalima." };

  await prisma.unitOccupant.delete({ where: { id: occupantId } });
  // Back to a single record: the unit's own fields are enough again.
  if (unit.occupants.length === 2) {
    await syncCurrentOccupants({ unitId: unit.id });
    await prisma.unitOccupant.delete({ where: { id: first.id } });
  } else {
    await syncCurrentOccupants({ unitId: unit.id });
  }

  await logAction(
    actorOf(user),
    "unit.occupant",
    `Patalpa ${unit.projectNumber ?? unit.number}: ištrintas pakeitimas nuo ${ym(occupant.fromYear, occupant.fromMonth)} (${occupant.name ?? "—"})`,
    { entityType: "unit", entityId: unit.id }
  );
  revalidateBuilding(unit.buildingId);
  return { success: true };
}

/** Moves a payment to another owner/tenant of the same unit (null = by date). */
export async function assignPaymentOccupantAction(paymentId: string, occupantId: string | null): Promise<ActionResult> {
  const user = await requireUser();
  const payment = await prisma.payment.findFirst({
    where: { id: paymentId, building: { organizationId: user.organizationId } },
    include: { unit: { include: { occupants: true } } },
  });
  if (!payment?.unit || !user.permissions.canManageFinance || !canAccessBuilding(user, payment.buildingId)) {
    return { error: "Neturite teisės keisti mokėjimų." };
  }
  if (occupantId && !payment.unit.occupants.some((o) => o.id === occupantId)) return { error: "Neteisingas mokėtojas." };

  await prisma.payment.update({ where: { id: paymentId }, data: { occupantId } });
  const who = payment.unit.occupants.find((o) => o.id === occupantId)?.name ?? "pagal datą";
  await logAction(
    actorOf(user),
    "payment.assign",
    `Mokėjimas ${payment.date.toISOString().slice(0, 10)} ${(payment.amountMilli / 1000).toFixed(2)} € (${payment.unit.projectNumber ?? payment.unit.number}) priskirtas: ${who}`,
    { entityType: "payment", entityId: paymentId }
  );
  revalidatePath(`/app/objects/${payment.buildingId}/finance`);
  return { success: true };
}
