"use server";

import { revalidatePath } from "next/cache";
import { buildingCompanies } from "@/lib/companies";
import { prisma } from "@/lib/prisma";
import { requireUser, canAccessBuilding, type CurrentUser } from "@/lib/current-user";
import { logAction } from "@/lib/audit";
import { parseBankAmount, parseBankDate, parseBankStatementPdf } from "@/lib/bank/statement-parser";
import { loadPayerMatcher, normalizePayer } from "@/lib/bank/matcher";
import type { ActionResult } from "@/lib/actions/building-actions";
import { createHash } from "crypto";
import { storeFile } from "@/lib/storage/invoice-pdf";
import { b2Config } from "@/lib/storage/b2";
import { baseKeyOf, statementPdfKey } from "@/lib/bank/statements";
import { companyGroup, groupBuildings, type CompanyGroup } from "@/lib/bank/company-group";
import type { Prisma } from "@prisma/client";

const actorOf = (u: CurrentUser) => ({ id: u.id, name: u.name, organizationId: u.organizationId });
const eur = (milli: number) => (milli / 1000).toFixed(2).replace(".", ",");
const MAX_BYTES = 4 * 1024 * 1024;

export type BankRowStatus = "new" | "duplicate" | "ignored" | "possible";

export type BankRow = {
  /** Also the payment's dedupeKey: the same line never comes in twice. */
  key: string;
  date: string; // YYYY-MM-DD
  payer: string;
  amountMilli: number;
  unitId: string | null;
  occupantId: string | null;
  how: "alias" | "name" | null;
  status: BankRowStatus;
  reason: string | null;
};

export type BankPreview = {
  error?: string;
  rows?: BankRow[];
  /** Units of every building the user may act on (a bank account can serve several). */
  units?: Array<{ id: string; label: string; buildingId: string; buildingName: string; rentMilli: number | null }>;
  /** The company writes rent invoices: each line is for utilities or rent. */
  rentEnabled?: boolean;
  account?: string | null;
  skipped?: number;
  /** The uploaded PDF, kept with the statement once recorded. */
  file?: { hash: string; name: string; size: number; stored: boolean };
  /** The same file was uploaded before. */
  already?: { id: string; createdAt: string; by: string } | null;
};

/** One read line as shown at upload, kept with the statement. */
export type StatementRow = {
  key: string;
  date: string;
  payer: string;
  amountMilli: number;
  status: BankRowStatus;
  reason: string | null;
  chosen: boolean;
  unitId: string | null;
};


async function financeGuard(buildingId: string, companyId: string) {
  const user = await requireUser();
  if (!user.permissions.canImportBank || !canAccessBuilding(user, buildingId)) {
    return { error: "Neturite teisės kelti banko išrašų." } as const;
  }
  const company = await prisma.company.findFirst({ where: { id: companyId, ...buildingCompanies(user.organizationId, buildingId) } });
  if (!company) return { error: "Įmonė nerasta." } as const;
  return { user, company } as const;
}

const buildingScope = (user: CurrentUser) => ({
  organizationId: user.organizationId,
  ...(user.accessibleBuildingIds === "all" ? {} : { id: { in: user.accessibleBuildingIds } }),
});
/** The user's buildings in which the statement's company (or the same legal entity) bills. */
const groupScope = (user: CurrentUser, group: CompanyGroup) => {
  const ids = groupBuildings(group, user.accessibleBuildingIds);
  return { organizationId: user.organizationId, ...(ids === "all" ? {} : { id: { in: ids } }) };
};

const monthStart = (iso: string) => new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)) - 1, 1));
const nextMonthStart = (iso: string) => new Date(Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)), 1));
const isoOf = (d: Date) => d.toISOString().slice(0, 10);

/** Reads a statement and shows what would be recorded; nothing is saved yet. */
export async function previewBankStatementAction(formData: FormData): Promise<BankPreview> {
  const buildingId = String(formData.get("buildingId") ?? "");
  const g = await financeGuard(buildingId, String(formData.get("companyId") ?? ""));
  if ("error" in g) return g;
  const { user, company } = g;

  const file = formData.get("file");
  if (!(file instanceof File) || file.size === 0) return { error: "Pasirinkite banko išrašo PDF failą." };
  if (file.size > MAX_BYTES) return { error: "Failas per didelis (iki 4 MB)." };
  const buffer = Buffer.from(await file.arrayBuffer());
  if (buffer.subarray(0, 5).toString("latin1") !== "%PDF-") return { error: "Tai ne PDF failas." };

  let parsed;
  try {
    parsed = await parseBankStatementPdf(buffer);
  } catch (err) {
    console.error("previewBankStatementAction", err);
    return { error: "Nepavyko perskaityti banko išrašo PDF." };
  }

  // The statement's own account tells which company it belongs to.
  const account = parsed.accounts.length === 1 ? parsed.accounts[0] : null;
  if (account && !company.ibans.includes(account)) {
    const owner = await prisma.company.findFirst({
      where: { ...buildingCompanies(user.organizationId, buildingId), ibans: { has: account } },
      select: { name: true },
    });
    if (owner) {
      return { error: `Šis išrašas yra ${owner.name} sąskaitos (${account}). Viršuje pasirinkite „${owner.name}“ ir įkelkite dar kartą.` };
    }
  }

  const group = await companyGroup(user.organizationId, company);
  let skipped = 0;
  const seen = new Map<string, number>();
  const lines: Array<Omit<BankRow, "unitId" | "occupantId" | "how" | "status" | "reason">> = [];
  for (const p of parsed.payments) {
    const date = parseBankDate(p.data);
    const amountMilli = parseBankAmount(p.suma);
    if (!date || amountMilli === null) {
      skipped++; // outgoing payments, bank fees, unreadable lines
      continue;
    }
    const payer = p.moketojas.replace(/\s+/g, " ").trim();
    const base = `bank:${group.canonicalId}:${date}:${amountMilli}:${normalizePayer(payer)}`;
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    lines.push({ key: `${base}:${n}`, date, payer, amountMilli });
  }
  if (lines.length === 0) {
    return { error: parsed.payments.length ? "Išraše nerasta gautų mokėjimų." : "Dokumente nerasta mokėjimų eilučių." };
  }

  const dates = lines.map((l) => l.date).sort();
  const scope = groupScope(user, group);
  const [matcher, known, earlier, buildings] = await Promise.all([
    loadPayerMatcher(user.organizationId, groupBuildings(group, user.accessibleBuildingIds)),
    prisma.payment.findMany({ where: { dedupeKey: { in: lines.map((l) => l.key) } }, select: { dedupeKey: true, ignored: true } }),
    // Payments of the same period that came another way (old app, sheet, by hand).
    prisma.payment.findMany({
      where: {
        companyId: { in: group.members.map((m) => m.id) },
        building: scope,
        dedupeKey: null,
        date: { gte: monthStart(dates[0]), lt: nextMonthStart(dates[dates.length - 1]) },
      },
      select: { id: true, date: true, amountMilli: true, payer: true, unitId: true, source: true },
    }),
    prisma.building.findMany({
      where: scope,
      select: {
        id: true,
        name: true,
        units: { select: { id: true, projectNumber: true, number: true, ownerName: true } },
      },
      orderBy: { name: "asc" },
    }),
  ]);
  const knownKey = new Map(known.map((k) => [k.dedupeKey!, k.ignored]));
  const used = new Set<string>();

  const rows: BankRow[] = lines.map((l) => {
    const m = matcher.match(l.payer, l.date);
    const row: BankRow = {
      ...l,
      unitId: m?.unitId ?? null,
      occupantId: m?.occupantId ?? null,
      how: m?.how ?? null,
      status: "new",
      reason: null,
    };
    if (knownKey.has(l.key)) {
      row.status = knownKey.get(l.key) ? "ignored" : "duplicate";
      row.reason = knownKey.get(l.key) ? "Anksčiau pažymėta „ne mūsų“" : "Jau įkelta iš ankstesnio išrašo";
      return row;
    }
    const norm = normalizePayer(l.payer);
    // The old app kept the bank's date and payer: same day, sum and name = the same payment.
    const same = earlier.find(
      (e) =>
        !used.has(e.id) &&
        e.source === "LEGACY_APP" &&
        isoOf(e.date) === l.date &&
        e.amountMilli === l.amountMilli &&
        (!e.payer || normalizePayer(e.payer) === norm)
    );
    if (same) {
      used.add(same.id);
      row.status = "duplicate";
      row.reason = "Jau yra (perkelta iš senos sistemos)";
      return row;
    }
    // A sheet only knows the month; a hand entry may be this very transfer.
    const maybe = row.unitId
      ? earlier.find(
          (e) =>
            !used.has(e.id) &&
            (e.source === "SHEETS" || e.source === "MANUAL") &&
            e.unitId === row.unitId &&
            e.amountMilli === l.amountMilli &&
            isoOf(e.date).slice(0, 7) === l.date.slice(0, 7)
        )
      : undefined;
    if (maybe) {
      used.add(maybe.id);
      row.status = "possible";
      row.reason =
        maybe.source === "SHEETS"
          ? `Buh lape jau yra ${l.date.slice(0, 7)} mokėjimas ${eur(l.amountMilli)} €`
          : `Ranka jau įvestas ${isoOf(maybe.date)} mokėjimas ${eur(l.amountMilli)} €`;
    }
    return row;
  });

  // Keep the original: it stays viewable next to what was read from it.
  const hash = createHash("sha256").update(buffer).digest("hex");
  let stored = true;
  try {
    await storeFile(statementPdfKey(company.id, hash), buffer, "application/pdf");
  } catch (err) {
    stored = false;
    console.error("bank statement PDF not stored", err);
  }
  const prior = await prisma.bankStatement.findUnique({
    where: { companyId_fileHash: { companyId: company.id, fileHash: hash } },
    select: { id: true, createdAt: true, uploadedByName: true },
  });

  const natural = (a: string, b: string) => a.localeCompare(b, "lt", { numeric: true, sensitivity: "base" });
  // A payment of exactly the monthly rent (with VAT) is suggested as rent.
  const rents = company.rentEnabled
    ? await prisma.rentAgreement.findMany({ where: { companyId: company.id, active: true }, select: { unitId: true, amountMilli: true, vatRate: true } })
    : [];
  const c10 = (m: number) => Math.round(m / 10) * 10;
  const rentOf = new Map(rents.map((r) => [r.unitId, c10(r.amountMilli) + c10((c10(r.amountMilli) * r.vatRate) / 100)]));
  const units = buildings.flatMap((b) =>
    b.units
      .map((u) => ({
        id: u.id,
        label: `${u.projectNumber ?? `Butas ${u.number}`}${u.ownerName ? ` — ${u.ownerName}` : ""}`,
        buildingId: b.id,
        buildingName: b.name,
        rentMilli: rentOf.get(u.id) ?? null,
      }))
      .sort((a, b2) => natural(a.label, b2.label))
  );

  return {
    rows: rows.sort((a, b) => a.date.localeCompare(b.date)),
    units,
    rentEnabled: company.rentEnabled,
    account,
    skipped,
    file: { hash, name: file.name || "israsas.pdf", size: file.size, stored },
    already: prior ? { id: prior.id, createdAt: prior.createdAt.toISOString(), by: prior.uploadedByName } : null,
  };
}

export type BankImportInput = {
  buildingId: string;
  companyId: string;
  account: string | null;
  rows: Array<{
    key: string;
    date: string;
    payer: string;
    amountMilli: number;
    unitId: string | null;
    occupantId: string | null;
    /** Chosen or confirmed by hand / matched by name: remember payer → unit. */
    learn: boolean;
    /** Paid for utilities (default) or rent. */
    kind?: "UTILITIES" | "RENT";
  }>;
  /** The uploaded file and every line read from it (also those not recorded). */
  statement?: { hash: string; stored: boolean; fileName: string; size: number; skipped: number; rows: StatementRow[] };
};

export type BankImportResult = ActionResult & { inserted?: number; assigned?: number; rematched?: number; statementId?: string };

/** Records the chosen statement lines; unrecognised ones wait in "Nepriskirti mokėjimai". */
export async function importBankPaymentsAction(input: BankImportInput): Promise<BankImportResult> {
  const g = await financeGuard(input.buildingId, input.companyId);
  if ("error" in g) return g;
  const { user, company } = g;
  if (input.rows.length === 0 && !input.statement) return { error: "Nepažymėtas nė vienas mokėjimas." };
  const group = await companyGroup(user.organizationId, company);

  for (const r of input.rows) {
    const ok =
      r.key.startsWith(`bank:${group.canonicalId}:${r.date}:${r.amountMilli}:`) &&
      /^\d{4}-\d{2}-\d{2}$/.test(r.date) &&
      Number.isInteger(r.amountMilli) &&
      r.amountMilli > 0;
    if (!ok) return { error: "Neteisingi išrašo duomenys — įkelkite išrašą iš naujo." };
  }
  const unitIds = [...new Set(input.rows.map((r) => r.unitId).filter((x): x is string => !!x))];
  const units = await prisma.unit.findMany({
    where: { id: { in: unitIds }, building: groupScope(user, group) },
    select: { id: true, buildingId: true, occupants: { select: { id: true } } },
  });
  const unitById = new Map(units.map((u) => [u.id, u]));
  if (unitById.size !== unitIds.length) return { error: "Pasirinktas butas nerastas." };

  // The statement itself: the same file again updates its record.
  let statementId: string | null = null;
  const st = input.statement;
  if (st && /^[0-9a-f]{64}$/.test(st.hash)) {
    const all = st.rows.filter((r) => r.key.startsWith(`bank:${group.canonicalId}:`) && /^\d{4}-\d{2}-\d{2}$/.test(r.date));
    const chosenKeys = new Set(input.rows.map((r) => r.key));
    const unitOfKey = new Map(input.rows.map((r) => [r.key, r.unitId]));
    const snapshot: StatementRow[] = all.map((r) => ({
      key: r.key,
      date: r.date,
      payer: String(r.payer ?? "").slice(0, 300),
      amountMilli: Number(r.amountMilli) || 0,
      status: r.status,
      reason: r.reason ? String(r.reason).slice(0, 300) : null,
      chosen: chosenKeys.has(r.key),
      unitId: unitOfKey.get(r.key) ?? null,
    }));
    const dates = snapshot.map((r) => r.date).sort();
    const fields = {
      buildingId: input.buildingId,
      fileName: String(st.fileName).slice(0, 200),
      sizeBytes: Math.max(0, Math.round(Number(st.size) || 0)),
      pdfKey: st.stored ? (b2Config() ? "b2:" : "file:") + statementPdfKey(company.id, st.hash) : "",
      account: input.account,
      dateFrom: dates.length ? new Date(`${dates[0]}T00:00:00Z`) : null,
      dateTo: dates.length ? new Date(`${dates[dates.length - 1]}T00:00:00Z`) : null,
      skipped: Math.max(0, Math.round(Number(st.skipped) || 0)),
      uploadedById: user.id,
      uploadedByName: user.name,
    };
    const prior = await prisma.bankStatement.findUnique({
      where: { companyId_fileHash: { companyId: company.id, fileHash: st.hash } },
      select: { id: true, rows: true },
    });
    if (prior) {
      // Lines recorded earlier stay "chosen".
      const before = new Set(((prior.rows as StatementRow[] | null) ?? []).filter((r) => r.chosen).map((r) => r.key));
      for (const r of snapshot) if (before.has(r.key)) r.chosen = true;
      await prisma.bankStatement.update({
        where: { id: prior.id },
        data: { ...fields, uploadedById: undefined, uploadedByName: undefined, rows: snapshot as unknown as Prisma.InputJsonValue },
      });
      statementId = prior.id;
    } else {
      statementId = (
        await prisma.bankStatement.create({
          data: { ...fields, companyId: company.id, fileHash: st.hash, rows: snapshot as unknown as Prisma.InputJsonValue },
          select: { id: true },
        })
      ).id;
    }
  }

  const data = input.rows.map((r) => {
    const unit = r.unitId ? unitById.get(r.unitId)! : null;
    // The unit's building's company of the same legal entity (Romvista: Monopolio or Fontanų Namai).
    const owner = unit ? (group.companyFor(unit.buildingId) ?? company.id) : company.id;
    return {
      buildingId: unit?.buildingId ?? input.buildingId,
      companyId: owner,
      unitId: unit?.id ?? null,
      occupantId: unit && r.occupantId && unit.occupants.some((o) => o.id === r.occupantId) ? r.occupantId : null,
      date: new Date(`${r.date}T00:00:00Z`),
      amountMilli: r.amountMilli,
      payer: r.payer || null,
      source: "BANK" as const,
      kind: r.kind === "RENT" && company.rentEnabled && owner === company.id ? ("RENT" as const) : ("UTILITIES" as const),
      dedupeKey: r.key,
      bankStatementId: statementId,
    };
  });
  const { count: inserted } = await prisma.payment.createMany({ data, skipDuplicates: true });

  // Learn payer → unit, so the next statement recognises them by itself.
  for (const r of input.rows) {
    if (!r.learn || !r.unitId || !r.payer) continue;
    const unit = unitById.get(r.unitId)!;
    await prisma.payerAlias.upsert({
      where: { buildingId_name: { buildingId: unit.buildingId, name: r.payer } },
      update: { unitId: unit.id },
      create: { buildingId: unit.buildingId, name: r.payer, unitId: unit.id },
    });
  }
  if (input.account && /^LT\d{18}$/.test(input.account)) {
    const taken = await prisma.company.findFirst({
      where: { organizationId: user.organizationId, ibans: { has: input.account } },
      select: { id: true },
    });
    if (!taken) await prisma.company.update({ where: { id: company.id }, data: { ibans: { push: input.account } } });
  }
  const rematched = await rematchUnassigned(user);
  if (statementId) await prisma.bankStatement.update({ where: { id: statementId }, data: { inserted: { increment: inserted } } });

  const assigned = data.filter((d) => d.unitId).length;
  const dates = (input.rows.length ? input.rows : (input.statement?.rows ?? [])).map((r) => r.date).sort();
  await logAction(
    actorOf(user),
    "payment.bank_import",
    `${company.name}: banko išrašas${input.statement ? ` „${input.statement.fileName}“` : ""} ${dates[0] ?? ""} – ${dates[dates.length - 1] ?? ""}${input.account ? ` (${input.account})` : ""} — įrašyta ${inserted} mokėj., priskirta butams ${assigned}${rematched ? `, anksčiau nepriskirtų priskirta ${rematched}` : ""}`,
    { entityType: "building", entityId: input.buildingId }
  );
  for (const b of new Set([input.buildingId, ...data.map((d) => d.buildingId)])) {
    revalidatePath(`/app/objects/${b}/finance`);
    revalidatePath(`/app/objects/${b}/bank`);
  }
  return { success: true, inserted, assigned, rematched, statementId: statementId ?? undefined };
}

/** Earlier unrecognised payments, tried again with what is known now. */
async function rematchUnassigned(user: CurrentUser): Promise<number> {
  const open = await prisma.payment.findMany({
    where: { unitId: null, ignored: false, payer: { not: null }, building: buildingScope(user) },
    select: { id: true, payer: true, date: true, company: { select: { id: true, legalCode: true, buildingId: true } } },
  });
  if (open.length === 0) return 0;
  const matcher = await loadPayerMatcher(user.organizationId, user.accessibleBuildingIds);
  const groups = new Map<string, CompanyGroup>();
  let n = 0;
  for (const p of open) {
    const m = matcher.match(p.payer, isoOf(p.date));
    if (!m) continue;
    // Only into a building where the payment's company (or the same legal entity) bills.
    if (!groups.has(p.company.id)) groups.set(p.company.id, await companyGroup(user.organizationId, p.company));
    const owner = groups.get(p.company.id)!.companyFor(m.buildingId);
    if (!owner) continue;
    await prisma.payment.update({
      where: { id: p.id },
      data: { unitId: m.unitId, buildingId: m.buildingId, occupantId: m.occupantId, companyId: owner },
    });
    n++;
  }
  return n;
}

async function paymentForUser(paymentId: string) {
  const user = await requireUser();
  const payment = await prisma.payment.findFirst({
    where: { id: paymentId, building: { organizationId: user.organizationId } },
    include: { company: { select: { id: true, name: true, legalCode: true, buildingId: true } } },
  });
  if (!payment) return { error: "Mokėjimas nerastas." } as const;
  const may = user.permissions.canManageFinance || user.permissions.canImportBank;
  if (!may || !canAccessBuilding(user, payment.buildingId)) {
    return { error: "Neturite teisės tvarkyti šio objekto finansų." } as const;
  }
  return { user, payment } as const;
}

/** Assigns an unrecognised payment; the payer is remembered and their other open payments follow. */
export async function assignPaymentUnitAction(paymentId: string, unitId: string): Promise<ActionResult & { also?: number }> {
  const g = await paymentForUser(paymentId);
  if ("error" in g) return g;
  const { user, payment } = g;
  const unit = await prisma.unit.findFirst({
    where: { id: unitId, building: buildingScope(user) },
    select: { id: true, buildingId: true, projectNumber: true, number: true },
  });
  if (!unit) return { error: "Pasirinkite butą." };
  const group = await companyGroup(user.organizationId, payment.company);
  const owner = group.companyFor(unit.buildingId);
  if (!owner) return { error: `${payment.company.name} šiame objekte sąskaitų nerašo.` };

  await prisma.payment.update({
    where: { id: paymentId },
    data: { unitId: unit.id, buildingId: unit.buildingId, occupantId: null, ignored: false, companyId: owner },
  });
  let also = 0;
  if (payment.payer) {
    await prisma.payerAlias.upsert({
      where: { buildingId_name: { buildingId: unit.buildingId, name: payment.payer } },
      update: { unitId: unit.id },
      create: { buildingId: unit.buildingId, name: payment.payer, unitId: unit.id },
    });
    also = (
      await prisma.payment.updateMany({
        where: { unitId: null, ignored: false, payer: payment.payer, building: buildingScope(user), companyId: { in: group.members.map((m) => m.id) } },
        data: { unitId: unit.id, buildingId: unit.buildingId, companyId: owner },
      })
    ).count;
  }
  await logAction(
    actorOf(user),
    "payment.assign_unit",
    `${payment.company.name}: mokėjimas ${isoOf(payment.date)} ${eur(payment.amountMilli)} €${payment.payer ? ` (${payment.payer})` : ""} → ${unit.projectNumber ?? unit.number}${also ? `; to paties mokėtojo dar ${also}` : ""}`,
    { entityType: "payment", entityId: paymentId }
  );
  revalidatePath(`/app/objects/${payment.buildingId}/finance`);
  revalidatePath(`/app/objects/${payment.buildingId}/bank`, "layout");
  if (unit.buildingId !== payment.buildingId) revalidatePath(`/app/objects/${unit.buildingId}/finance`);
  return { success: true, also };
}

/** "Ne mūsų": an unassigned line that belongs to no unit (another building, a refund…); not counted. */
export async function ignorePaymentAction(paymentId: string, ignored: boolean): Promise<ActionResult> {
  const g = await paymentForUser(paymentId);
  if ("error" in g) return g;
  const { user, payment } = g;
  if (payment.unitId) return { error: "Mokėjimas jau priskirtas butui." };
  await prisma.payment.update({ where: { id: paymentId }, data: { ignored } });
  await logAction(
    actorOf(user),
    "payment.ignore",
    `${payment.company.name}: mokėjimas ${isoOf(payment.date)} ${eur(payment.amountMilli)} €${payment.payer ? ` (${payment.payer})` : ""} — ${ignored ? "pažymėtas „ne mūsų“" : "grąžintas į nepriskirtus"}`,
    { entityType: "payment", entityId: paymentId }
  );
  revalidatePath(`/app/objects/${payment.buildingId}/finance`);
  revalidatePath(`/app/objects/${payment.buildingId}/bank`, "layout");
  return { success: true };
}

/**
 * Records one line of a saved statement that was not recorded at upload
 * („Neįrašyta“, or its payment deleted later), into the chosen unit — or
 * unassigned, to wait in „Nepriskirti“.
 */
export async function recordStatementRowAction(statementId: string, key: string, unitId: string | null): Promise<ActionResult> {
  const user = await requireUser();
  const st = await prisma.bankStatement.findFirst({
    where: { id: statementId, company: { organizationId: user.organizationId } },
    include: { company: { select: { id: true, name: true, legalCode: true, buildingId: true } } },
  });
  if (!st) return { error: "Išrašas nerastas." };
  const group = await companyGroup(user.organizationId, st.company);
  if (!user.permissions.canImportBank || !canAccessBuilding(user, st.buildingId)) return { error: "Neturite teisės kelti banko išrašų." };
  const rows = (st.rows as unknown as StatementRow[]) ?? [];
  const row = rows.find((r) => r.key === key);
  if (!row || !(row.key.startsWith(`bank:${st.companyId}:`) || row.key.startsWith(`bank:${group.canonicalId}:`)) || !/^\d{4}-\d{2}-\d{2}$/.test(row.date) || !(row.amountMilli > 0)) {
    return { error: "Išrašo eilutė nerasta." };
  }
  if (await prisma.payment.findFirst({ where: { dedupeKey: key }, select: { id: true } })) {
    return { error: "Šis mokėjimas jau įrašytas." };
  }
  const unit = unitId
    ? await prisma.unit.findFirst({
        where: { id: unitId, building: groupScope(user, group) },
        select: { id: true, buildingId: true, projectNumber: true, number: true },
      })
    : null;
  if (unitId && !unit) return { error: "Pasirinktas butas nerastas." };
  const owner = unit ? (group.companyFor(unit.buildingId) ?? st.companyId) : st.companyId;

  const payment = await prisma.payment.create({
    data: {
      buildingId: unit?.buildingId ?? st.buildingId,
      companyId: owner,
      unitId: unit?.id ?? null,
      date: new Date(`${row.date}T00:00:00Z`),
      amountMilli: row.amountMilli,
      payer: row.payer || null,
      source: "BANK",
      dedupeKey: key,
      bankStatementId: st.id,
    },
    select: { id: true },
  });
  if (unit && row.payer) {
    await prisma.payerAlias.upsert({
      where: { buildingId_name: { buildingId: unit.buildingId, name: row.payer } },
      update: { unitId: unit.id },
      create: { buildingId: unit.buildingId, name: row.payer, unitId: unit.id },
    });
  }
  const snapshot = rows.map((r) => (r.key === key ? { ...r, chosen: true, unitId: unit?.id ?? null } : r));
  await prisma.bankStatement.update({
    where: { id: st.id },
    data: { rows: snapshot as unknown as Prisma.InputJsonValue, inserted: { increment: 1 } },
  });
  await logAction(
    actorOf(user),
    "payment.bank_record_row",
    `${st.company.name}: iš išrašo „${st.fileName}“ įrašytas mokėjimas ${row.date} ${eur(row.amountMilli)} €${row.payer ? ` (${row.payer})` : ""}${unit ? ` → ${unit.projectNumber ?? unit.number}` : " (nepriskirtas)"}`,
    { entityType: "payment", entityId: payment.id }
  );
  for (const b of new Set([st.buildingId, unit?.buildingId ?? st.buildingId])) {
    revalidatePath(`/app/objects/${b}/finance`);
    revalidatePath(`/app/objects/${b}/bank`, "layout");
  }
  return { success: true };
}

/**
 * Moves a statement uploaded under the wrong company (tab) to another one.
 * Only before any of its lines were recorded as payments.
 */
export async function moveStatementAction(
  statementId: string,
  companyId: string
): Promise<ActionResult & { buildingId?: string; statementId?: string }> {
  const user = await requireUser();
  if (!user.permissions.canImportBank) return { error: "Neturite teisės kelti banko išrašų." };
  const st = await prisma.bankStatement.findFirst({
    where: { id: statementId, company: { organizationId: user.organizationId } },
    include: { company: { select: { name: true } } },
  });
  if (!st || !canAccessBuilding(user, st.buildingId)) return { error: "Išrašas nerastas." };
  const target = await prisma.company.findFirst({ where: { id: companyId, organizationId: user.organizationId } });
  if (!target) return { error: "Įmonė nerasta." };
  const buildingId = target.buildingId ?? st.buildingId;
  if (!canAccessBuilding(user, buildingId)) return { error: "Neturite prieigos prie šios įmonės objekto." };
  if (target.id === st.companyId) return { success: true, buildingId: st.buildingId, statementId };
  if (await prisma.payment.count({ where: { bankStatementId: st.id } })) {
    return { error: "Iš šio išrašo jau įrašyti mokėjimai — jo perkelti negalima." };
  }

  const group = await companyGroup(user.organizationId, target);
  const moved = ((st.rows as unknown as StatementRow[]) ?? []).map((r) => ({
    ...r,
    key: r.key.replace(/^bank:[^:]+:/, `bank:${group.canonicalId}:`),
    chosen: false,
    unitId: null,
  }));
  // "Already recorded" is now about the new company's payments.
  const recorded = new Set(
    (await prisma.payment.findMany({ where: { dedupeKey: { in: moved.map((r) => r.key) } }, select: { dedupeKey: true } })).map((p) => p.dedupeKey)
  );
  const rows = moved.map((r) => ({
    ...r,
    status: recorded.has(r.key) ? ("duplicate" as const) : r.status === "duplicate" ? ("new" as const) : r.status,
  }));
  const twin = await prisma.bankStatement.findUnique({
    where: { companyId_fileHash: { companyId: target.id, fileHash: st.fileHash } },
    select: { id: true, buildingId: true },
  });
  if (twin) {
    await prisma.bankStatement.delete({ where: { id: st.id } });
  } else {
    await prisma.bankStatement.update({
      where: { id: st.id },
      data: { companyId: target.id, buildingId, rows: rows as unknown as Prisma.InputJsonValue, inserted: 0 },
    });
  }
  await logAction(
    actorOf(user),
    "bank.statement_move",
    `Banko išrašas „${st.fileName}“ perkeltas: ${st.company.name} → ${target.name}${twin ? " (ten jau buvo įkeltas)" : ""}`,
    { entityType: "bankStatement", entityId: twin?.id ?? st.id }
  );
  for (const b of new Set([st.buildingId, buildingId])) revalidatePath(`/app/objects/${b}/bank`, "layout");
  return { success: true, buildingId: twin?.buildingId ?? buildingId, statementId: twin?.id ?? st.id };
}

/** Deletes an uploaded statement together with the payments recorded from it. */
export async function deleteStatementAction(statementId: string): Promise<ActionResult & { buildingId?: string }> {
  const user = await requireUser();
  if (!user.permissions.canImportBank) return { error: "Neturite teisės kelti banko išrašų." };
  const st = await prisma.bankStatement.findFirst({
    where: { id: statementId, company: { organizationId: user.organizationId } },
    include: { company: { select: { name: true } } },
  });
  if (!st || !canAccessBuilding(user, st.buildingId)) return { error: "Išrašas nerastas." };
  const payments = await prisma.payment.findMany({
    where: { bankStatementId: st.id },
    select: { buildingId: true, amountMilli: true },
  });
  if (user.accessibleBuildingIds !== "all") {
    const ids = user.accessibleBuildingIds;
    if (payments.some((p) => !ids.includes(p.buildingId))) return { error: "Mokėjimai iš šio išrašo įrašyti ir objektams, prie kurių neturite prieigos." };
  }
  await prisma.$transaction([
    prisma.payment.deleteMany({ where: { bankStatementId: st.id } }),
    prisma.bankStatement.delete({ where: { id: st.id } }),
  ]);
  await logAction(
    actorOf(user),
    "bank.statement_delete",
    `${st.company.name}: ištrintas banko išrašas „${st.fileName}“${payments.length ? ` ir iš jo įrašyti ${payments.length} mokėj. (${eur(payments.reduce((a, p) => a + p.amountMilli, 0))} €)` : ""}`,
    { entityType: "bankStatement", entityId: st.id, details: { buildingId: st.buildingId } }
  );
  for (const b of new Set([st.buildingId, ...payments.map((p) => p.buildingId)])) {
    revalidatePath(`/app/objects/${b}/bank`, "layout");
    revalidatePath(`/app/objects/${b}/finance`);
  }
  return { success: true, buildingId: st.buildingId };
}

/**
 * Splits one bank line among several units (an owner paying for two flats in
 * one transfer). The line's payments are replaced by one per part; the amounts
 * must add up to the line's. One part — the line goes back to one unit.
 */
export async function splitPaymentAction(paymentId: string, parts: Array<{ unitId: string; amountMilli: number }>): Promise<ActionResult> {
  const g = await paymentForUser(paymentId);
  if ("error" in g) return g;
  const { user, payment } = g;
  if (!payment.dedupeKey || !payment.bankStatementId) return { error: "Padalinti galima tik mokėjimą iš banko išrašo." };
  const base = baseKeyOf(payment.dedupeKey);
  const current = await prisma.payment.findMany({
    where: { OR: [{ dedupeKey: base }, { dedupeKey: { startsWith: `${base}#` } }] },
    orderBy: { dedupeKey: "asc" },
  });
  const total = current.reduce((a, p) => a + p.amountMilli, 0);
  if (parts.length === 0 || parts.length > 10) return { error: "Nurodykite butus." };
  if (parts.some((p) => !Number.isInteger(p.amountMilli) || p.amountMilli <= 0)) return { error: "Kiekvienam butui įrašykite sumą, didesnę už 0." };
  if (parts.reduce((a, p) => a + p.amountMilli, 0) !== total) return { error: `Dalių suma turi būti lygi mokėjimui: ${eur(total)} €.` };
  if (new Set(parts.map((p) => p.unitId)).size !== parts.length) return { error: "Tas pats butas pasirinktas kelis kartus." };
  const group = await companyGroup(user.organizationId, payment.company);
  const units = await prisma.unit.findMany({
    where: { id: { in: parts.map((p) => p.unitId) }, building: groupScope(user, group) },
    select: { id: true, buildingId: true, projectNumber: true, number: true },
  });
  const unitById = new Map(units.map((u) => [u.id, u]));
  if (parts.some((p) => !unitById.has(p.unitId))) return { error: "Pasirinktas butas nerastas." };
  for (const u of units) if (!group.companyFor(u.buildingId)) return { error: `${payment.company.name} objekte, kuriame yra ${u.projectNumber ?? u.number}, sąskaitų nerašo.` };

  const first = current.find((p) => p.dedupeKey === base) ?? current[0];
  await prisma.$transaction([
    prisma.payment.deleteMany({ where: { id: { in: current.filter((p) => p.id !== first.id).map((p) => p.id) } } }),
    ...parts.map((part, i) => {
      const unit = unitById.get(part.unitId)!;
      const data = {
        unitId: unit.id,
        buildingId: unit.buildingId,
        companyId: group.companyFor(unit.buildingId)!,
        amountMilli: part.amountMilli,
        occupantId: null,
        ignored: false,
        invoiceId: null,
      };
      return i === 0
        ? prisma.payment.update({ where: { id: first.id }, data: { ...data, dedupeKey: base } })
        : prisma.payment.create({
            data: {
              ...data,
              date: first.date,
              payer: first.payer,
              purpose: first.purpose,
              source: first.source,
              kind: first.kind,
              verified: first.verified,
              note: first.note,
              bankStatementId: first.bankStatementId,
              dedupeKey: `${base}#${i + 1}`,
            },
          });
    }),
  ]);
  const label = (id: string) => {
    const u = unitById.get(id)!;
    return u.projectNumber ?? u.number;
  };
  await logAction(
    actorOf(user),
    "payment.split",
    `${payment.company.name}: mokėjimas ${isoOf(first.date)} ${eur(total)} €${first.payer ? ` (${first.payer})` : ""} ${
      parts.length === 1 ? `→ ${label(parts[0].unitId)}` : `padalintas: ${parts.map((p) => `${label(p.unitId)} ${eur(p.amountMilli)} €`).join(", ")}`
    }`,
    { entityType: "payment", entityId: first.id }
  );
  for (const b of new Set([...current.map((p) => p.buildingId), ...units.map((u) => u.buildingId)])) {
    revalidatePath(`/app/objects/${b}/finance`);
    revalidatePath(`/app/objects/${b}/bank`, "layout");
  }
  return { success: true };
}
