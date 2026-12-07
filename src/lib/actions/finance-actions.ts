"use server";

import { revalidatePath } from "next/cache";
import { buildingCompanies } from "@/lib/companies";
import { prisma } from "@/lib/prisma";
import { requireUser, canAccessBuilding, type CurrentUser } from "@/lib/current-user";
import { logAction } from "@/lib/audit";
import { occupantFor, sortOccupants } from "@/lib/occupants";
import type { ActionResult } from "@/lib/actions/building-actions";

const actorOf = (u: CurrentUser) => ({ id: u.id, name: u.name, organizationId: u.organizationId });
const eur = (milli: number) => (milli / 1000).toFixed(2).replace(".", ",");
const DATE = /^\d{4}-\d{2}-\d{2}$/;

async function financeUser(buildingId: string, need: "canManageFinance" | "canAddPayments" = "canManageFinance") {
  const user = await requireUser();
  if (!user.permissions[need] || !canAccessBuilding(user, buildingId)) {
    return {
      error: need === "canAddPayments" ? "Neturite teisės įvesti mokėjimų ranka." : "Neturite teisės tvarkyti šio objekto finansų.",
    } as const;
  }
  return { user } as const;
}

/** "12,5" / "12.50" → 12500 milli-euros. */
function parseAmount(raw: string): number | null {
  const s = raw.replace(/\s/g, "").replace("€", "").replace(",", ".");
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const milli = Math.round(Number(s) * 1000);
  return milli > 0 ? milli : null;
}

export type ManualPaymentInput = {
  buildingId: string;
  companyId: string;
  unitId: string;
  date: string; // YYYY-MM-DD
  amount: string;
  /** Empty: whoever owned/rented the unit that day. */
  payer: string;
  note: string;
  /** Paid for utilities or for rent (separate accounts). */
  kind?: "UTILITIES" | "RENT";
};

/** A payment entered by hand: cash, or paid into another account. */
export async function addPaymentAction(input: ManualPaymentInput): Promise<ActionResult> {
  const g = await financeUser(input.buildingId, "canAddPayments");
  if ("error" in g) return g;
  const { user } = g;

  const amountMilli = parseAmount(input.amount);
  if (amountMilli === null) return { error: "Įveskite teigiamą sumą, pvz. 25,40." };
  if (!DATE.test(input.date)) return { error: "Nurodykite mokėjimo datą." };
  const date = new Date(`${input.date}T00:00:00Z`);
  const today = new Date();
  if (Number.isNaN(date.getTime()) || date.getTime() > Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate() + 1)) {
    return { error: "Mokėjimo data negali būti ateityje." };
  }

  const [unit, company] = await Promise.all([
    prisma.unit.findFirst({
      where: { id: input.unitId, buildingId: input.buildingId, building: { organizationId: user.organizationId } },
      include: { occupants: true },
    }),
    prisma.company.findFirst({ where: { id: input.companyId, ...buildingCompanies(user.organizationId, input.buildingId) } }),
  ]);
  if (!unit) return { error: "Pasirinkite butą." };
  if (!company) return { error: "Įmonė nerasta." };

  // The payer is whoever owned/rented the unit that month, unless typed in.
  const occupant = unit.occupants.length
    ? occupantFor(sortOccupants(unit.occupants), date.getUTCFullYear(), date.getUTCMonth() + 1)
    : null;
  const payer = input.payer.trim() || occupant?.name || unit.ownerName || null;
  const note = input.note.trim() || null;

  const payment = await prisma.payment.create({
    data: {
      buildingId: input.buildingId,
      companyId: company.id,
      unitId: unit.id,
      date,
      amountMilli,
      payer,
      purpose: note,
      source: "MANUAL",
      kind: input.kind === "RENT" ? "RENT" : "UTILITIES",
      verified: true,
      note: `Įvesta ranka (${user.name})`,
    },
  });
  await logAction(
    actorOf(user),
    "payment.manual",
    `${company.name}: ${input.kind === "RENT" ? "nuomos " : ""}mokėjimas ${input.date} ${eur(amountMilli)} € — ${unit.projectNumber ?? unit.number}${payer ? `, ${payer}` : ""}${note ? ` (${note})` : ""}`,
    { entityType: "payment", entityId: payment.id }
  );
  revalidatePath(`/app/objects/${input.buildingId}/finance`);
  return { success: true };
}

/** Moves a payment between the utilities and the rent account. */
export async function setPaymentKindAction(paymentId: string, kind: "UTILITIES" | "RENT"): Promise<ActionResult> {
  const user = await requireUser();
  const payment = await prisma.payment.findFirst({
    where: { id: paymentId, building: { organizationId: user.organizationId } },
    include: { unit: { select: { projectNumber: true, number: true } }, company: { select: { name: true, rentEnabled: true } } },
  });
  if (!payment) return { error: "Mokėjimas nerastas." };
  const can = user.permissions.canManageFinance || user.permissions.canAddPayments || user.permissions.canImportBank;
  if (!can || !canAccessBuilding(user, payment.buildingId)) return { error: "Neturite teisės tvarkyti šio objekto finansų." };
  if (kind === "RENT" && !payment.company.rentEnabled) return { error: "Šiai įmonei nuomos sąskaitos nerašomos." };
  if (payment.kind === kind) return { success: true };
  await prisma.payment.update({ where: { id: paymentId }, data: { kind } });
  await logAction(
    actorOf(user),
    "payment.kind",
    `${payment.company.name}: mokėjimas ${payment.date.toISOString().slice(0, 10)} ${eur(payment.amountMilli)} € — ${payment.unit?.projectNumber ?? payment.unit?.number ?? "be buto"} → ${kind === "RENT" ? "nuoma" : "komunalinės"}`,
    { entityType: "payment", entityId: paymentId }
  );
  revalidatePath(`/app/objects/${payment.buildingId}/finance`);
  revalidatePath(`/app/objects/${payment.buildingId}/billing`);
  return { success: true };
}

/** "-12,5" / "12.50" → signed milli-euros (0 / invalid → null). */
function parseSignedAmount(raw: string): number | null {
  const s = raw.replace(/\s/g, "").replace("€", "").replace(",", ".").replace("−", "-");
  if (!/^-?\d+(\.\d{1,2})?$/.test(s)) return null;
  const milli = Math.round(Number(s) * 1000);
  return milli !== 0 ? milli : null;
}

const parseDate = (raw: string) => (DATE.test(raw) ? new Date(`${raw}T00:00:00Z`) : null);
const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : "—");

export type LedgerKind = "invoice" | "payment" | "adjustment";

export type LedgerEntryInput = {
  date: string; // YYYY-MM-DD (invoice: issue date, may be empty)
  amount: string;
  /** Payment: payer · adjustment: reason. */
  text: string;
  /** Payment: purpose / note. */
  note?: string;
  /** Invoice: „ROM-1641“. */
  number?: string;
  /** Invoice: the month it is for, "YYYY-MM". */
  period?: string;
  /** Whose row it is; null = whoever lived there then. Left out: unchanged. */
  occupantId?: string | null;
};

async function loadEntry(kind: LedgerKind, id: string, organizationId: string) {
  const unitSel = { select: { projectNumber: true, number: true } };
  const companySel = { select: { name: true } };
  const where = { id, building: { organizationId } };
  if (kind === "payment") {
    const p = await prisma.payment.findFirst({ where, include: { unit: unitSel, company: companySel } });
    return p && { buildingId: p.buildingId, companyId: p.companyId, company: p.company.name, unit: p.unit, payment: p };
  }
  if (kind === "adjustment") {
    const a = await prisma.ledgerAdjustment.findFirst({ where, include: { unit: unitSel, company: companySel } });
    return a && { buildingId: a.buildingId, companyId: a.companyId, company: a.company.name, unit: a.unit, adjustment: a };
  }
  const i = await prisma.invoice.findFirst({ where, include: { unit: unitSel, company: companySel } });
  return i && { buildingId: i.buildingId, companyId: i.companyId, company: i.company.name, unit: i.unit, invoice: i };
}

const unitName = (u: { projectNumber: string | null; number: string } | null) => u?.projectNumber ?? u?.number ?? "be buto";

/** The chosen owner/tenant, checked to be of the row's unit: undefined = leave as is. */
async function occupantOf(unitId: string | null, occupantId: string | null | undefined) {
  if (occupantId === undefined) return { ok: true as const, id: undefined, name: "" };
  if (occupantId === null) return { ok: true as const, id: null, name: "automatiškai" };
  const o = unitId ? await prisma.unitOccupant.findFirst({ where: { id: occupantId, unitId }, select: { id: true, name: true } }) : null;
  return o ? { ok: true as const, id: o.id, name: o.name ?? "—" } : { ok: false as const, id: undefined, name: "" };
}

/** Hand corrections of the ledger; import:billing refuses to overwrite them silently. */
async function logLedger(
  user: CurrentUser,
  action: string,
  summary: string,
  e: { buildingId: string; companyId: string },
  entityType: string,
  entityId: string
) {
  await logAction(actorOf(user), action, summary, {
    entityType,
    entityId,
    details: { buildingId: e.buildingId, companyId: e.companyId },
  });
  revalidatePath(`/app/objects/${e.buildingId}/finance`);
  revalidatePath(`/app/objects/${e.buildingId}/billing`);
}

/** Corrects one ledger row: a payment, a balance adjustment or an invoice. */
export async function updateLedgerEntryAction(kind: LedgerKind, id: string, input: LedgerEntryInput): Promise<ActionResult> {
  const user = await requireUser();
  const e = await loadEntry(kind, id, user.organizationId);
  if (!e) return { error: "Įrašas nerastas." };
  const g = await financeUser(e.buildingId);
  if ("error" in g) return g;

  const amountMilli = parseSignedAmount(input.amount);
  if (amountMilli === null) return { error: "Neteisinga suma, pvz. 25,40 arba -10,00." };
  const where = `${e.company}: ${unitName(e.unit)}`;

  if (e.payment) {
    const p = e.payment;
    const date = parseDate(input.date);
    if (!date) return { error: "Nurodykite datą." };
    const payer = input.text.trim() || null;
    const purpose = input.note?.trim() || null;
    const occ = await occupantOf(p.unitId, input.occupantId);
    if (!occ.ok) return { error: "Gyventojas nerastas." };
    const occChanged = occ.id !== undefined && occ.id !== p.occupantId;
    await prisma.payment.update({ where: { id }, data: { date, amountMilli, payer, purpose, ...(occChanged ? { occupantId: occ.id } : {}) } });
    await logLedger(
      user,
      "ledger.payment.update",
      `${where}: mokėjimas ${day(p.date)} ${eur(p.amountMilli)} € (${p.payer ?? "—"}) → ${day(date)} ${eur(amountMilli)} € (${payer ?? "—"})${occChanged ? `, priskirta: ${occ.name}` : ""}`,
      e,
      "payment",
      id
    );
    return { success: true };
  }

  if (e.adjustment) {
    const a = e.adjustment;
    const date = parseDate(input.date);
    if (!date) return { error: "Nurodykite datą." };
    const reason = input.text.trim() || "Likučio pataisa";
    const occ = await occupantOf(a.unitId, input.occupantId);
    if (!occ.ok) return { error: "Gyventojas nerastas." };
    const occChanged = occ.id !== undefined && occ.id !== a.occupantId;
    await prisma.ledgerAdjustment.update({ where: { id }, data: { date, amountMilli, reason, ...(occChanged ? { occupantId: occ.id } : {}) } });
    await logLedger(
      user,
      "ledger.adjustment.update",
      `${where}: likučio pataisa ${day(a.date)} ${eur(a.amountMilli)} € → ${day(date)} ${eur(amountMilli)} € („${reason}“)${occChanged ? `, priskirta: ${occ.name}` : ""}`,
      e,
      "adjustment",
      id
    );
    return { success: true };
  }

  const i = e.invoice!;
  const raw = (input.number ?? "").trim().toUpperCase();
  let series: string | null = null;
  let number: number | null = null;
  if (raw) {
    const m = /^([A-ZĄČĘĖĮŠŲŪŽ0-9]{1,8}?)[\s-]*(\d{1,9})$/.exec(raw);
    if (!m || !/[A-ZĄČĘĖĮŠŲŪŽ]/.test(m[1])) return { error: "Numeris turi būti serija ir skaičius, pvz. ROM-1641." };
    series = m[1];
    number = Number(m[2]);
  }
  let issueDate: Date | null = null;
  if (input.date) {
    issueDate = parseDate(input.date);
    if (!issueDate) return { error: "Neteisinga išrašymo data." };
  }
  const pm = /^(\d{4})-(\d{2})$/.exec(input.period ?? "");
  const year = pm ? Number(pm[1]) : i.year;
  const month = pm ? Number(pm[2]) : i.month;
  if (month < 1 || month > 12) return { error: "Neteisingas mėnuo." };

  if (series && number !== null) {
    const clash = await prisma.invoice.findFirst({
      where: { buildingId: i.buildingId, companyId: i.companyId, series, number, NOT: { id } },
      include: { unit: { select: { projectNumber: true, number: true } } },
    });
    if (clash) {
      return {
        error: `Numeris ${series}-${number} jau yra ${unitName(clash.unit)} ${clash.year}-${String(clash.month).padStart(2, "0")} sąskaitos.`,
      };
    }
  }

  const occ = await occupantOf(i.unitId, input.occupantId);
  if (!occ.ok) return { error: "Gyventojas nerastas." };
  const occChanged = occ.id !== undefined && occ.id !== i.occupantId;

  // The new total keeps the VAT share; the amount to pay follows it.
  const vatMilli = i.grandTotalMilli ? Math.round((i.vatMilli * amountMilli) / i.grandTotalMilli) : 0;
  const label = (s: string | null, n: number | null) => (s && n !== null ? `${s}-${n}` : "be numerio");
  await prisma.invoice.update({
    where: { id },
    data: {
      series,
      number,
      issueDate,
      year,
      month,
      numberManual: true,
      grandTotalMilli: amountMilli,
      vatMilli,
      totalMilli: amountMilli - vatMilli,
      payableMilli: amountMilli + i.openingBalanceMilli,
      ...(occChanged ? { occupantId: occ.id } : {}),
    },
  });
  await logLedger(
    user,
    "ledger.invoice.update",
    `${where}: sąskaita ${label(i.series, i.number)} ${i.year}-${String(i.month).padStart(2, "0")} ${eur(i.grandTotalMilli)} € → ${label(series, number)} ${year}-${String(month).padStart(2, "0")} ${eur(amountMilli)} €${issueDate ? `, išrašyta ${day(issueDate)}` : ""}${occChanged ? `, priskirta: ${occ.name}` : ""}`,
    e,
    "invoice",
    id
  );
  return { success: true };
}

/**
 * Removes a ledger row. A bank payment is only marked „Ne mūsų“, so the same
 * statement uploaded again does not bring it back.
 */
export async function deleteLedgerEntryAction(kind: LedgerKind, id: string): Promise<ActionResult> {
  const user = await requireUser();
  const e = await loadEntry(kind, id, user.organizationId);
  if (!e) return { error: "Įrašas nerastas." };
  // Hand-entered payments may be removed by whoever enters them.
  const manual = e.payment?.source === "MANUAL";
  const g = await financeUser(e.buildingId, manual ? "canAddPayments" : "canManageFinance");
  if ("error" in g) return g;
  const where = `${e.company}: ${unitName(e.unit)}`;

  if (e.payment) {
    const p = e.payment;
    if (p.source === "BANK") await prisma.payment.update({ where: { id }, data: { ignored: true } });
    else await prisma.payment.delete({ where: { id } });
    await logLedger(
      user,
      "ledger.payment.delete",
      `${where}: ${p.source === "BANK" ? "banko mokėjimas pažymėtas „Ne mūsų“" : "ištrintas mokėjimas"} ${day(p.date)} ${eur(p.amountMilli)} €${p.payer ? `, ${p.payer}` : ""}`,
      e,
      "payment",
      id
    );
  } else if (e.adjustment) {
    const a = e.adjustment;
    await prisma.ledgerAdjustment.delete({ where: { id } });
    await logLedger(user, "ledger.adjustment.delete", `${where}: ištrinta likučio pataisa ${day(a.date)} ${eur(a.amountMilli)} € („${a.reason}“)`, e, "adjustment", id);
  } else {
    const i = e.invoice!;
    if (i.sentAt) return { error: "Ši sąskaita jau išsiųsta — jos ištrinti negalima. Pataisykite sumą arba įveskite kreditinę." };
    await prisma.invoice.delete({ where: { id } });
    await logLedger(
      user,
      "ledger.invoice.delete",
      `${where}: ištrinta sąskaita ${i.series && i.number !== null ? `${i.series}-${i.number}` : "be numerio"} ${i.year}-${String(i.month).padStart(2, "0")} ${eur(i.grandTotalMilli)} €`,
      e,
      "invoice",
      id
    );
  }
  return { success: true };
}
