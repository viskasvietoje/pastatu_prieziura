import { prisma } from "@/lib/prisma";

/** One line of a unit's account, oldest first. amountMilli > 0 increases the debt. */
export type LedgerEntry = {
  kind: "invoice" | "payment" | "adjustment";
  date: string; // YYYY-MM-DD, for ordering
  /** What to show: the day, or just "YYYY-MM" when only the month is known. */
  dateLabel: string;
  label: string;
  note: string | null;
  amountMilli: number;
  balanceMilli: number;
};

export type UnitFinance = {
  id: string;
  number: string;
  projectNumber: string | null;
  ownerName: string | null;
  occupancyStatus: "VACANT" | "RENTED" | "SOLD";
  issueInvoice: boolean;
  invoicedMilli: number;
  paidMilli: number;
  balanceMilli: number;
  /** Part of the balance that is not yet due (invoices with a due date ahead). */
  notDueMilli: number;
  state: FinanceState;
  lastInvoice: { label: string; year: number; month: number; grandTotalMilli: number } | null;
  entries: LedgerEntry[];
};

/** paid: nothing owed · overpaid: credit · waiting: owes only what is not due yet · debt: overdue. */
export type FinanceState = "paid" | "overpaid" | "waiting" | "debt";

export type MonthTotals = { year: number; month: number; invoicedMilli: number; paidMilli: number };

/** Invoices are paid in whole cents; legacy totals carry 0.001 € precision. */
const cents = (milli: number) => Math.round(milli / 10) * 10;

const iso = (d: Date) => d.toISOString().slice(0, 10);

export function invoiceLabel(i: { series: string | null; number: number | null }) {
  return i.series && i.number !== null ? `${i.series}-${i.number}` : "Sąskaita";
}

export function financeState(balanceMilli: number, notDueMilli: number): FinanceState {
  if (balanceMilli < 0) return "overpaid";
  if (balanceMilli === 0) return "paid";
  return balanceMilli <= notDueMilli ? "waiting" : "debt";
}

/**
 * Every unit's account in a building: invoices (grand total, without the
 * carried-over debt) minus payments plus manual/opening adjustments.
 */
export async function buildingFinance(buildingId: string, today = new Date()) {
  const [units, invoices, payments, adjustments] = await Promise.all([
    prisma.unit.findMany({
      where: { buildingId },
      select: {
        id: true,
        number: true,
        projectNumber: true,
        ownerName: true,
        occupancyStatus: true,
        issueInvoice: true,
      },
    }),
    prisma.invoice.findMany({
      where: { buildingId, status: { not: "DRAFT" } },
      select: {
        unitId: true,
        year: true,
        month: true,
        series: true,
        number: true,
        issueDate: true,
        dueDate: true,
        grandTotalMilli: true,
        source: true,
      },
    }),
    prisma.payment.findMany({
      where: { buildingId },
      select: { unitId: true, date: true, amountMilli: true, payer: true, purpose: true, source: true },
    }),
    prisma.ledgerAdjustment.findMany({
      where: { buildingId },
      select: { unitId: true, date: true, amountMilli: true, reason: true },
    }),
  ]);

  const todayIso = iso(today);
  const raw = new Map<string, Array<Omit<LedgerEntry, "balanceMilli"> & { order: number }>>();
  const push = (unitId: string, e: Omit<LedgerEntry, "balanceMilli"> & { order: number }) => {
    const list = raw.get(unitId) ?? [];
    list.push(e);
    raw.set(unitId, list);
  };
  const notDue = new Map<string, number>();
  const lastInvoice = new Map<string, UnitFinance["lastInvoice"]>();
  const months = new Map<number, MonthTotals>();
  const monthOf = (year: number, month: number) => {
    const key = year * 12 + month - 1;
    let m = months.get(key);
    if (!m) months.set(key, (m = { year, month, invoicedMilli: 0, paidMilli: 0 }));
    return m;
  };

  for (const i of invoices) {
    // Without a known issue date (old ledger sums) the invoice is dated the 1st
    // of the month after its period, as it was entered in the sheet.
    const date = i.issueDate ? iso(i.issueDate) : iso(new Date(Date.UTC(i.year, i.month, 1)));
    const label = `${invoiceLabel(i)} · ${String(i.month).padStart(2, "0")}/${i.year}`;
    push(i.unitId, {
      kind: "invoice",
      date,
      dateLabel: i.issueDate ? date : date.slice(0, 7),
      label,
      note: null,
      amountMilli: cents(i.grandTotalMilli),
      order: 0,
    });
    if (i.dueDate && iso(i.dueDate) >= todayIso) notDue.set(i.unitId, (notDue.get(i.unitId) ?? 0) + cents(i.grandTotalMilli));
    const prev = lastInvoice.get(i.unitId);
    if (!prev || prev.year * 12 + prev.month < i.year * 12 + i.month) {
      lastInvoice.set(i.unitId, { label: invoiceLabel(i), year: i.year, month: i.month, grandTotalMilli: cents(i.grandTotalMilli) });
    }
    monthOf(i.year, i.month).invoicedMilli += cents(i.grandTotalMilli);
  }

  let unassignedCount = 0;
  let unassignedMilli = 0;
  for (const p of payments) {
    const d = p.date;
    monthOf(d.getUTCFullYear(), d.getUTCMonth() + 1).paidMilli += p.amountMilli;
    if (!p.unitId) {
      unassignedCount++;
      unassignedMilli += p.amountMilli;
      continue;
    }
    // Sheet payments only know their month.
    const monthOnly = p.source === "SHEETS";
    push(p.unitId, {
      kind: "payment",
      date: iso(d),
      dateLabel: monthOnly ? iso(d).slice(0, 7) : iso(d),
      label: p.payer ? `Mokėjimas · ${p.payer}` : "Mokėjimas",
      note: monthOnly ? null : p.purpose,
      amountMilli: -p.amountMilli,
      order: 1,
    });
  }

  for (const a of adjustments) {
    push(a.unitId, { kind: "adjustment", date: iso(a.date), dateLabel: iso(a.date), label: "Likučio pataisa", note: a.reason, amountMilli: a.amountMilli, order: -1 });
  }

  const result: UnitFinance[] = units.map((u) => {
    const list = (raw.get(u.id) ?? []).sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order);
    let balance = 0;
    let invoiced = 0;
    let paid = 0;
    const entries: LedgerEntry[] = list.map((raw) => {
      const { kind, date, dateLabel, label, note, amountMilli } = raw;
      const e = { kind, date, dateLabel, label, note, amountMilli };
      balance += e.amountMilli;
      if (e.kind === "invoice") invoiced += e.amountMilli;
      if (e.kind === "payment") paid -= e.amountMilli;
      return { ...e, balanceMilli: balance };
    });
    const nd = notDue.get(u.id) ?? 0;
    return {
      ...u,
      invoicedMilli: invoiced,
      paidMilli: paid,
      balanceMilli: balance,
      notDueMilli: nd,
      state: financeState(balance, nd),
      lastInvoice: lastInvoice.get(u.id) ?? null,
      entries,
    };
  });

  return {
    units: result,
    months: [...months.entries()].sort((a, b) => a[0] - b[0]).map(([, m]) => m),
    unassigned: { count: unassignedCount, milli: unassignedMilli },
  };
}
