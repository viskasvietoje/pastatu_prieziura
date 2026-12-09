"use server";

import { revalidatePath } from "next/cache";
import { prisma } from "@/lib/prisma";
import { requireUser, canAccessBuilding } from "@/lib/current-user";
import { logAction } from "@/lib/audit";
import { MONTHS_LT } from "@/lib/readings";
import type { HeatValues } from "@/lib/heat-scan";
import { formatUniqueNumber } from "@/lib/unique-number";

async function guard(buildingId: string) {
  const user = await requireUser();
  if (!user.permissions.canManageSuppliers || !canAccessBuilding(user, buildingId)) return { error: "Neturite teisės keisti tiekėjų sąskaitų." } as const;
  const building = await prisma.building.findFirst({ where: { id: buildingId, organizationId: user.organizationId }, select: { id: true, name: true } });
  if (!building) return { error: "Objektas nerastas." } as const;
  return { user, building } as const;
}

export type HeatApproval = HeatValues & { unitId: string; uniqueNumber: string };

/**
 * Stores the approved blocks' heat for the month (used on the invoices of
 * companies whose lines take it from the Miesto gijos invoice). A unit chosen by
 * hand that has no unique number gets this one, so it is matched next time.
 */
export async function applyHeatAllocationsAction(
  buildingId: string,
  year: number,
  month: number,
  items: HeatApproval[],
): Promise<{ error?: string; applied?: number }> {
  const g = await guard(buildingId);
  if ("error" in g) return g;
  if (!Number.isInteger(year) || month < 1 || month > 12) return { error: "Neteisingas mėnuo." };
  const units = await prisma.unit.findMany({
    where: { buildingId, id: { in: items.map((i) => i.unitId) } },
    select: { id: true, number: true, projectNumber: true, uniqueNumber: true },
  });
  const byId = new Map(units.map((u) => [u.id, u]));
  const num = (v: number | null) => (v === null || !Number.isFinite(v) || v < 0 ? null : v);
  const done: string[] = [];
  for (const item of items) {
    const unit = byId.get(item.unitId);
    if (!unit) continue;
    const data = { heatingKwh: num(item.heatingKwh), hotWaterHeatKwh: num(item.hotWaterHeatKwh), commonKwh: num(item.commonKwh), lossesKwh: num(item.lossesKwh) };
    await prisma.heatAllocation.upsert({
      where: { unitId_year_month: { unitId: unit.id, year, month } },
      create: { unitId: unit.id, year, month, ...data },
      update: data,
    });
    if (!unit.uniqueNumber && item.uniqueNumber) await prisma.unit.update({ where: { id: unit.id }, data: { uniqueNumber: formatUniqueNumber(item.uniqueNumber) } });
    done.push(
      `${unit.projectNumber ?? unit.number}: šildymas ${data.heatingKwh ?? "—"}, karštam vandeniui ${data.hotWaterHeatKwh ?? "—"}, bendroms ${data.commonKwh ?? "—"} kWh`,
    );
  }
  if (done.length) {
    await logAction(
      { id: g.user.id, name: g.user.name, organizationId: g.user.organizationId },
      "heat.allocation",
      `Miesto gijos ${g.building.name}, ${MONTHS_LT[month - 1].toLowerCase()} ${year}: ${done.join("; ")}`,
      { entityType: "building", entityId: buildingId },
    );
  }
  revalidatePath(`/app/objects/${buildingId}/billing`);
  revalidatePath(`/app/objects/${buildingId}/suppliers`);
  return { applied: done.length };
}
