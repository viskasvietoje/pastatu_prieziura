"use server";

import { revalidatePath } from "next/cache";
import {
  requireUser,
  canAccessBuilding,
  type CurrentUser,
} from "@/lib/current-user";
import { emailConfigured, emailSetupHint } from "@/lib/invoicing/email";
import {
  InvoiceError,
  issueInvoice,
  loadCompany,
  sendInvoice,
} from "@/lib/invoicing/issue";
import {
  bulkKey,
  bulkProgress,
  startBulk,
  stopBulk,
  type BulkProgress,
} from "@/lib/invoicing/bulk";
import { prisma } from "@/lib/prisma";
import { logAction } from "@/lib/audit";
import type { InvoiceKind, RentTerms } from "@/lib/invoicing/compute";
import { splitEmails } from "@/lib/invoicing/compute";
import { lastNumber } from "@/lib/invoicing/issue";

const actorOf = (u: CurrentUser) => ({
  id: u.id,
  name: u.name,
  organizationId: u.organizationId,
});

type Target = {
  buildingId: string;
  companyId: string;
  year: number;
  month: number;
  kind?: InvoiceKind;
};
const kindOf = (t: Target): InvoiceKind => (t.kind === "RENT" ? "RENT" : "UTILITIES");

async function guard(t: Target, manage: boolean) {
  const user = await requireUser();
  const allowed = manage
    ? user.permissions.canManageFinance
    : user.permissions.canViewFinance;
  if (!allowed || !canAccessBuilding(user, t.buildingId))
    return { error: "Neturite teisės išrašyti ir siųsti sąskaitų." } as const;
  if (
    !Number.isInteger(t.year) ||
    !Number.isInteger(t.month) ||
    t.month < 1 ||
    t.month > 12
  ) {
    return { error: "Neteisingas mėnuo." } as const;
  }
  const company = await loadCompany(user.organizationId, t.companyId, t.buildingId);
  if (!company) return { error: "Įmonė nerasta." } as const;
  if (kindOf(t) === "RENT" && !company.rentEnabled) return { error: "Šiai įmonei nuomos sąskaitos nerašomos." } as const;
  return { user, company } as const;
}

const message = (err: unknown) => {
  if (err instanceof InvoiceError) return err.message;
  console.error("[invoicing]", err);
  return "Nepavyko: " + (err instanceof Error ? err.message : String(err));
};
const refresh = (buildingId: string) => {
  revalidatePath(`/app/objects/${buildingId}/billing`);
  revalidatePath(`/app/objects/${buildingId}/finance`);
};

export async function issueInvoiceAction(
  t: Target & { unitId: string; rewrite?: boolean },
): Promise<{ error?: string; label?: string }> {
  const g = await guard(t, true);
  if ("error" in g) return g;
  try {
    const r = await issueInvoice({
      actor: actorOf(g.user),
      buildingId: t.buildingId,
      company: g.company,
      unitId: t.unitId,
      year: t.year,
      month: t.month,
      kind: kindOf(t),
      rewrite: t.rewrite,
    });
    refresh(t.buildingId);
    return { label: r.label };
  } catch (err) {
    return { error: message(err) };
  }
}

export async function sendInvoiceAction(
  t: Target & { unitId: string },
): Promise<{ error?: string; to?: string; label?: string }> {
  const g = await guard(t, true);
  if ("error" in g) return g;
  try {
    const existing = await prisma.invoice.findFirst({
      where: {
        buildingId: t.buildingId,
        companyId: g.company.id,
        unitId: t.unitId,
        year: t.year,
        month: t.month,
        kind: kindOf(t),
      },
      orderBy: { createdAt: "desc" },
      select: { id: true, source: true, pdfKey: true },
    });
    if (existing && existing.source !== "APP" && !existing.pdfKey) {
      return { error: "Senos sistemos sąskaita be PDF — išsiųsti negalima." };
    }
    let invoiceId = existing?.id;
    let label: string | undefined;
    if (!invoiceId) {
      const r = await issueInvoice({
        actor: actorOf(g.user),
        buildingId: t.buildingId,
        company: g.company,
        unitId: t.unitId,
        year: t.year,
        month: t.month,
        kind: kindOf(t),
      });
      invoiceId = r.invoiceId;
      label = r.label;
    }
    const s = await sendInvoice({ actor: actorOf(g.user), invoiceId });
    refresh(t.buildingId);
    return { to: s.to, label };
  } catch (err) {
    refresh(t.buildingId);
    return { error: message(err) };
  }
}

export async function startBulkAction(
  t: Target & { send: boolean },
): Promise<{ error?: string; progress?: BulkProgress }> {
  const g = await guard(t, true);
  if ("error" in g) return g;
  if (t.send && !emailConfigured(g.company.senderEmail))
    return {
      error: `El. pašto siuntimas nesukonfigūruotas: ${emailSetupHint(g.company.senderEmail)}.`,
    };
  const progress = await startBulk({
    actor: actorOf(g.user),
    buildingId: t.buildingId,
    company: g.company,
    year: t.year,
    month: t.month,
    kind: kindOf(t),
    send: t.send,
  });
  return { progress };
}

export async function bulkProgressAction(
  t: Target,
): Promise<{ error?: string; progress?: BulkProgress | null }> {
  const g = await guard(t, false);
  if ("error" in g) return g;
  const progress = bulkProgress(
    bulkKey(t.buildingId, g.company.id, t.year, t.month, kindOf(t)),
  );
  if (progress?.finishedAt) refresh(t.buildingId);
  return { progress };
}

export async function stopBulkAction(t: Target): Promise<{ error?: string }> {
  const g = await guard(t, true);
  if ("error" in g) return g;
  stopBulk(bulkKey(t.buildingId, g.company.id, t.year, t.month, kindOf(t)));
  return {};
}

const MONTH = /^\d{4}-(0[1-9]|1[0-2])$/;

/** Saves a unit's rent terms (Sąskaitos → Nuoma → „Nuomos sąlygos“). */
export async function saveRentTermsAction(
  t: { buildingId: string; companyId: string; unitId: string },
  terms: Omit<RentTerms, "id">,
): Promise<{ error?: string }> {
  const g = await guard({ ...t, year: 2000, month: 1, kind: "RENT" }, true);
  if ("error" in g) return g;
  const unit = await prisma.unit.findFirst({ where: { id: t.unitId, buildingId: t.buildingId }, select: { id: true, projectNumber: true, number: true } });
  if (!unit) return { error: "Butas nerastas." };
  const name = terms.name.trim();
  const payerName = terms.payerName.trim();
  if (!name) return { error: "Nurodykite eilutės pavadinimą." };
  if (!payerName) return { error: "Nurodykite nuomininką." };
  if (terms.amountMilli === null || !Number.isInteger(terms.amountMilli) || terms.amountMilli <= 0) return { error: "Nurodykite nuomos kainą." };
  if (terms.vatRate !== 0 && terms.vatRate !== 21) return { error: "PVM gali būti 0 % arba 21 %." };
  if ((terms.fromMonth && !MONTH.test(terms.fromMonth)) || (terms.toMonth && !MONTH.test(terms.toMonth))) return { error: "Neteisingas mėnuo." };
  if (terms.fromMonth && terms.toMonth && terms.fromMonth > terms.toMonth) return { error: "„Iki“ ankstesnis nei „nuo“." };
  const isCompany = terms.payerType === "COMPANY";
  const clean = (v: string | null) => (v && v.trim() ? v.trim() : null);
  const emails = splitEmails(terms.invoiceEmail);
  if (emails.some((e) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e))) return { error: "Neteisingas el. pašto adresas." };
  const data = {
    active: terms.active,
    name,
    amountMilli: terms.amountMilli,
    vatRate: terms.vatRate,
    fromMonth: clean(terms.fromMonth),
    toMonth: clean(terms.toMonth),
    payerType: isCompany ? ("COMPANY" as const) : ("INDIVIDUAL" as const),
    payerName,
    payerCode: isCompany ? clean(terms.payerCode) : null,
    payerVatCode: isCompany ? clean(terms.payerVatCode) : null,
    payerAddress: isCompany ? clean(terms.payerAddress) : null,
    invoiceEmail: emails.join(", ") || null,
    bccEmails: terms.bccEmails.flatMap((e) => splitEmails(e)),
  };
  await prisma.rentAgreement.upsert({
    where: { unitId_companyId: { unitId: unit.id, companyId: g.company.id } },
    update: data,
    create: { ...data, buildingId: t.buildingId, unitId: unit.id, companyId: g.company.id },
  });
  await logAction(
    actorOf(g.user),
    "rent.terms",
    `${g.company.name}: ${unit.projectNumber ?? unit.number} nuoma — ${payerName}, ${(terms.amountMilli / 1000).toFixed(2)} € + ${terms.vatRate} % PVM${data.active ? "" : " (išjungta)"}`,
    { entityType: "unit", entityId: unit.id },
  );
  refresh(t.buildingId);
  return {};
}

export type SeriesInfo = { series: string; written: number | null; carried: number | null };

/** The company's series with their last numbers (the „Numeracija“ dialog). */
export type UtilitiesSetup = { seriesRented: string | null; seriesSold: string | null; vatRented: number | null; vatSold: number | null; onlyTicked: boolean };

export async function numberingAction(t: { buildingId: string; companyId: string; kind: InvoiceKind }): Promise<{ error?: string; series?: SeriesInfo[]; rentSeriesNoVat?: string | null; rentSeriesVat?: string | null; utilities?: UtilitiesSetup }> {
  const g = await guard({ ...t, year: 2000, month: 1 }, false);
  if ("error" in g) return g;
  const c = g.company;
  const names = (t.kind === "RENT" ? [c.rentSeriesNoVat, c.rentSeriesVat] : [c.seriesRented, c.seriesSold]).filter((x): x is string => !!x);
  const series = await Promise.all([...new Set(names)].map(async (n) => ({ series: n, ...(await lastNumber(c.id, n)) })));
  return {
    series,
    rentSeriesNoVat: c.rentSeriesNoVat,
    rentSeriesVat: c.rentSeriesVat,
    utilities: { seriesRented: c.seriesRented, seriesSold: c.seriesSold, vatRented: c.vatRented, vatSold: c.vatSold, onlyTicked: c.utilitiesRentedOnly },
  };
}

/**
 * Sets where numbering goes on: the last number already used in each series
 * (the next invoice gets the higher of it and the last written + 1); for rent
 * also the two series names (0 % and 21 % PVM).
 */
export async function saveNumberingAction(
  t: { buildingId: string; companyId: string; kind: InvoiceKind },
  input: { last: Record<string, number | null>; rentSeriesNoVat?: string | null; rentSeriesVat?: string | null; utilities?: UtilitiesSetup },
): Promise<{ error?: string }> {
  const g = await guard({ ...t, year: 2000, month: 1 }, true);
  if ("error" in g) return g;
  const c = g.company;
  const SERIES = /^[A-ZĄČĘĖĮŠŲŪŽ0-9]{1,12}$/;
  let names: string[];
  if (t.kind === "RENT") {
    const a = (input.rentSeriesNoVat ?? "").trim().toUpperCase() || null;
    const b = (input.rentSeriesVat ?? "").trim().toUpperCase() || null;
    if ((a && !SERIES.test(a)) || (b && !SERIES.test(b))) return { error: "Serija — tik raidės ir skaičiai (iki 12)." };
    const taken = [c.seriesRented, c.seriesSold].filter(Boolean);
    if ((a && taken.includes(a)) || (b && taken.includes(b))) return { error: "Ši serija jau naudojama komunalinėms sąskaitoms." };
    if (a && b && a === b) return { error: "Abi nuomos serijos turi skirtis." };
    // A series with invoices already written keeps its name.
    for (const [old, now] of [[c.rentSeriesNoVat, a], [c.rentSeriesVat, b]] as const) {
      if (old && old !== now && (await prisma.invoice.count({ where: { companyId: c.id, series: old } })) > 0)
        return { error: `Serija ${old} jau turi sąskaitų — jos pakeisti negalima.` };
    }
    await prisma.company.update({ where: { id: c.id }, data: { rentSeriesNoVat: a, rentSeriesVat: b } });
    names = [a, b].filter((x): x is string => !!x);
  } else if (input.utilities) {
    // Utilities series and VAT (for units rented out / sold), and whether the
    // company writes only for units ticked for it in their settings.
    const u = input.utilities;
    const a = (u.seriesRented ?? "").trim().toUpperCase() || null;
    const b = (u.seriesSold ?? "").trim().toUpperCase() || null;
    if ((a && !SERIES.test(a)) || (b && !SERIES.test(b))) return { error: "Serija — tik raidės ir skaičiai (iki 12)." };
    const rentTaken = [c.rentSeriesNoVat, c.rentSeriesVat].filter(Boolean);
    if ((a && rentTaken.includes(a)) || (b && rentTaken.includes(b))) return { error: "Ši serija jau naudojama nuomos sąskaitoms." };
    const vatOk = (v: number | null) => v === null || v === 0 || v === 21;
    if (!vatOk(u.vatRented) || !vatOk(u.vatSold)) return { error: "PVM — 0 arba 21 %." };
    if ((a && u.vatRented === null) || (b && u.vatSold === null)) return { error: "Nurodykite serijos PVM." };
    for (const [old, now] of [[c.seriesRented, a], [c.seriesSold, b]] as const) {
      if (old && old !== now && (await prisma.invoice.count({ where: { companyId: c.id, series: old } })) > 0)
        return { error: `Serija ${old} jau turi sąskaitų — jos pakeisti negalima.` };
    }
    await prisma.company.update({
      where: { id: c.id },
      data: { seriesRented: a, seriesSold: b, vatRented: a ? u.vatRented : null, vatSold: b ? u.vatSold : null, utilitiesRentedOnly: u.onlyTicked },
    });
    names = [...new Set([a, b].filter((x): x is string => !!x))];
  } else {
    names = [c.seriesRented, c.seriesSold].filter((x): x is string => !!x);
  }
  const changes: string[] = [];
  for (const n of names) {
    const v = input.last[n];
    if (v === undefined) continue;
    if (v === null) {
      await prisma.invoiceSeriesStart.deleteMany({ where: { companyId: c.id, series: n } });
      changes.push(`${n}: —`);
      continue;
    }
    if (!Number.isInteger(v) || v < 0 || v > 99_999_999) return { error: `${n}: neteisingas numeris.` };
    await prisma.invoiceSeriesStart.upsert({
      where: { companyId_series: { companyId: c.id, series: n } },
      update: { lastNumber: v, updatedByName: g.user.name },
      create: { companyId: c.id, series: n, lastNumber: v, updatedByName: g.user.name },
    });
    changes.push(`${n}: paskutinis ${v}`);
  }
  await logAction(
    actorOf(g.user),
    "invoice.numbering",
    `${c.name}${t.kind === "RENT" ? " (nuoma)" : ""}: numeracija — ${changes.join(", ") || "serijos pakeistos"}${t.kind === "RENT" ? ` (0 % PVM: ${input.rentSeriesNoVat || "—"}, 21 % PVM: ${input.rentSeriesVat || "—"})` : ""}${
      input.utilities
        ? ` (nuomojami: ${input.utilities.seriesRented || "—"} ${input.utilities.vatRented ?? "—"} %, parduoti: ${input.utilities.seriesSold || "—"} ${input.utilities.vatSold ?? "—"} %${input.utilities.onlyTicked ? ", tik pažymėtiems butams" : ""})`
        : ""
    }`,
    { entityType: "building", entityId: t.buildingId },
  );
  refresh(t.buildingId);
  return {};
}
