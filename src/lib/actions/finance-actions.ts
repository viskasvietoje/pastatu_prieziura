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

/** Only payments entered by hand can be deleted (bank and imported ones come back with the next import). */
export async function deletePaymentAction(paymentId: string): Promise<ActionResult> {
  const user = await requireUser();
  const payment = await prisma.payment.findFirst({
    where: { id: paymentId, building: { organizationId: user.organizationId } },
    include: { unit: { select: { projectNumber: true, number: true } }, company: { select: { name: true } } },
  });
  if (!payment) return { error: "Mokėjimas nerastas." };
  const g = await financeUser(payment.buildingId, "canAddPayments");
  if ("error" in g) return g;
  if (payment.source !== "MANUAL") return { error: "Ištrinti galima tik ranka įvestą mokėjimą." };

  await prisma.payment.delete({ where: { id: paymentId } });
  await logAction(
    actorOf(user),
    "payment.delete",
    `${payment.company.name}: ištrintas mokėjimas ${payment.date.toISOString().slice(0, 10)} ${eur(payment.amountMilli)} € — ${payment.unit?.projectNumber ?? payment.unit?.number ?? "be buto"}${payment.payer ? `, ${payment.payer}` : ""}`,
    { entityType: "payment", entityId: paymentId }
  );
  revalidatePath(`/app/objects/${payment.buildingId}/finance`);
  return { success: true };
}

/** Sets an invoice's number („ROM-1641“) and issue date by hand; imports leave it as is. */
export async function updateInvoiceNumberAction(
  invoiceId: string,
  input: { number: string; issueDate: string }
): Promise<ActionResult> {
  const user = await requireUser();
  const invoice = await prisma.invoice.findFirst({
    where: { id: invoiceId, building: { organizationId: user.organizationId } },
    include: { unit: { select: { projectNumber: true, number: true } }, company: { select: { name: true } } },
  });
  if (!invoice) return { error: "Sąskaita nerasta." };
  const g = await financeUser(invoice.buildingId);
  if ("error" in g) return g;

  const raw = input.number.trim().toUpperCase();
  let series: string | null = null;
  let number: number | null = null;
  if (raw) {
    const m = /^([A-ZĄČĘĖĮŠŲŪŽ]{1,6})[\s-]*(\d{1,9})$/.exec(raw);
    if (!m) return { error: "Numeris turi būti serija ir skaičius, pvz. ROM-1641." };
    series = m[1];
    number = Number(m[2]);
  }
  let issueDate: Date | null = invoice.issueDate;
  if (input.issueDate) {
    if (!DATE.test(input.issueDate)) return { error: "Neteisinga išrašymo data." };
    issueDate = new Date(`${input.issueDate}T00:00:00Z`);
  }

  if (series && number !== null) {
    const clash = await prisma.invoice.findFirst({
      where: { buildingId: invoice.buildingId, companyId: invoice.companyId, series, number, NOT: { id: invoiceId } },
      include: { unit: { select: { projectNumber: true, number: true } } },
    });
    if (clash) {
      return {
        error: `Numeris ${series}-${number} jau yra ${clash.unit.projectNumber ?? clash.unit.number} ${clash.year}-${String(clash.month).padStart(2, "0")} sąskaitos.`,
      };
    }
  }

  const before = invoice.series && invoice.number !== null ? `${invoice.series}-${invoice.number}` : "be numerio";
  await prisma.invoice.update({
    where: { id: invoiceId },
    data: { series, number, issueDate, numberManual: true },
  });
  await logAction(
    actorOf(user),
    "payment.invoice_number",
    `${invoice.company.name}: ${invoice.unit.projectNumber ?? invoice.unit.number} ${invoice.year}-${String(invoice.month).padStart(2, "0")} sąskaita ${before} → ${series ? `${series}-${number}` : "be numerio"}${issueDate ? `, išrašyta ${issueDate.toISOString().slice(0, 10)}` : ""}`,
    { entityType: "invoice", entityId: invoiceId }
  );
  revalidatePath(`/app/objects/${invoice.buildingId}/finance`);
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
