import { prisma } from "@/lib/prisma";
import { spacedPayer } from "@/lib/bank/payer-name";
import { currentCalendarMonth, occupantFor, sortOccupants, ymKey } from "@/lib/occupants";

/** One line of an account, oldest first. amountMilli > 0 increases the debt. */
export type LedgerEntry = {
  kind: "invoice" | "payment" | "adjustment";
  id: string;
  date: string; // YYYY-MM-DD, for ordering
  /** What to show: the day, or just "YYYY-MM" when only the month is known. */
  dateLabel: string;
  label: string;
  note: string | null;
  amountMilli: number;
  balanceMilli: number;
  /** Payment explicitly assigned to an owner/tenant (not by its date). */
  assigned: boolean;
  /** Link to the invoice PDF, when known. */
  pdfUrl: string | null;
  /** Invoices: the number and issue date, for correcting them by hand. */
  invoice?: { number: string; issueDate: string | null };
  /** Payments entered by hand (can be deleted). */
  manual?: boolean;
  /** Bank payments are only hidden („Ne mūsų“) when removed. */
  bank?: boolean;
  /** Current values for the row's edit form. */
  edit: { date: string; amount: string; text: string; note: string; period?: string; occupantId: string | null };
};

/** One owner's or tenant's account within a unit. */
export type OccupantAccount = {
  /** null: the unit has no owner/tenant history — one account for everything. */
  id: string | null;
  name: string | null;
  occupancyStatus: "VACANT" | "RENTED" | "SOLD";
  from: string | null; // "YYYY-MM"; null = from the beginning
  to: string | null; // last month, "YYYY-MM"; null = still responsible
  current: boolean;
  invoicedMilli: number;
  paidMilli: number;
  balanceMilli: number;
  notDueMilli: number;
  state: FinanceState;
  entries: LedgerEntry[];
};

export type UnitFinance = {
  id: string;
  number: string;
  projectNumber: string | null;
  ownerName: string | null;
  occupancyStatus: "VACANT" | "RENTED" | "SOLD";
  issueInvoice: boolean;
  /** The current owner's/tenant's figures (the whole unit without a history). */
  invoicedMilli: number;
  paidMilli: number;
  balanceMilli: number;
  notDueMilli: number;
  state: FinanceState;
  /** Balance left with previous owners/tenants. */
  previousBalanceMilli: number;
  lastInvoice: { label: string; year: number; month: number; grandTotalMilli: number } | null;
  accounts: OccupantAccount[];
};

/** paid: nothing owed · overpaid: credit · waiting: owes only what is not due yet · debt: overdue. */
export type FinanceState = "paid" | "overpaid" | "waiting" | "debt";

export type MonthTotals = { year: number; month: number; invoicedMilli: number; paidMilli: number };

/** 12340 → "12,34" for an input field. */
const euroText = (milli: number) => (milli / 1000).toFixed(2).replace(".", ",");

/** Invoices are paid in whole cents; legacy totals carry 0.001 € precision. */
const cents = (milli: number) => Math.round(milli / 10) * 10;

const iso = (d: Date) => d.toISOString().slice(0, 10);
const ymLabel = (year: number, month: number) => `${year}-${String(month).padStart(2, "0")}`;

export function invoiceLabel(i: { series: string | null; number: number | null }) {
  return i.series && i.number !== null ? `${i.series}-${i.number}` : "Sąskaita";
}

export function financeState(balanceMilli: number, notDueMilli: number): FinanceState {
  if (balanceMilli < 0) return "overpaid";
  if (balanceMilli === 0) return "paid";
  return balanceMilli <= notDueMilli ? "waiting" : "debt";
}

type RawEntry = Omit<LedgerEntry, "balanceMilli"> & { order: number; notDue: number; occupantId: string | null };

/**
 * Every unit's account in a building: invoices (grand total, without the
 * carried-over debt) minus payments plus adjustments — split by owner/tenant
 * when the unit has a history of them. Only one company's invoices, payments
 * and corrections: each company keeps its own account with the unit.
 */
export async function buildingFinance(
  buildingId: string,
  companyId: string,
  today = new Date(),
  /** Utilities and rent are separate accounts: their own invoices, payments and corrections. */
  kind: "UTILITIES" | "RENT" = "UTILITIES"
) {
  const [units, invoices, payments, adjustments] = await Promise.all([
    prisma.unit.findMany({
      // Extra meters of a merged unit are not an account of their own.
      where: { buildingId, meterOfUnitId: null },
      select: {
        id: true,
        number: true,
        projectNumber: true,
        ownerName: true,
        occupancyStatus: true,
        issueInvoice: true,
        occupants: {
          select: { id: true, fromYear: true, fromMonth: true, name: true, occupancyStatus: true },
        },
      },
    }),
    prisma.invoice.findMany({
      where: { buildingId, companyId, status: { not: "DRAFT" }, kind },
      select: {
        id: true,
        unitId: true,
        occupantId: true,
        year: true,
        month: true,
        series: true,
        number: true,
        issueDate: true,
        dueDate: true,
        grandTotalMilli: true,
        pdfKey: true,
      },
    }),
    prisma.payment.findMany({
      where: { buildingId, companyId, ignored: false, kind },
      select: {
        id: true,
        unitId: true,
        occupantId: true,
        invoiceId: true,
        date: true,
        amountMilli: true,
        payer: true,
        purpose: true,
        source: true,
      },
    }),
    prisma.ledgerAdjustment.findMany({
      where: { buildingId, companyId, kind },
      select: { id: true, unitId: true, occupantId: true, date: true, amountMilli: true, reason: true },
    }),
  ]);

  const todayIso = iso(today);
  const now = currentCalendarMonth(today);
  const raw = new Map<string, RawEntry[]>();
  const push = (unitId: string, e: RawEntry) => {
    const list = raw.get(unitId) ?? [];
    list.push(e);
    raw.set(unitId, list);
  };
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
    const amount = cents(i.grandTotalMilli);
    push(i.unitId, {
      kind: "invoice",
      id: i.id,
      date,
      dateLabel: i.issueDate ? date : date.slice(0, 7),
      label: `${invoiceLabel(i)} · ${String(i.month).padStart(2, "0")}/${i.year}`,
      note: null,
      amountMilli: amount,
      assigned: false,
      pdfUrl: i.pdfKey ? `/app/invoices/${i.id}/pdf` : null,
      invoice: {
        number: i.series && i.number !== null ? `${i.series}-${i.number}` : "",
        issueDate: i.issueDate ? iso(i.issueDate) : null,
      },
      edit: {
        date: i.issueDate ? iso(i.issueDate) : "",
        amount: euroText(i.grandTotalMilli),
        text: "",
        note: "",
        period: `${i.year}-${String(i.month).padStart(2, "0")}`,
        occupantId: i.occupantId,
      },
      order: 0,
      notDue: i.dueDate && iso(i.dueDate) >= todayIso ? amount : 0,
      // An invoice belongs to whoever was responsible for its period.
      occupantId: i.occupantId ?? `period:${i.year}-${i.month}`,
    });
    const prev = lastInvoice.get(i.unitId);
    if (!prev || prev.year * 12 + prev.month < i.year * 12 + i.month) {
      lastInvoice.set(i.unitId, { label: invoiceLabel(i), year: i.year, month: i.month, grandTotalMilli: amount });
    }
    monthOf(i.year, i.month).invoicedMilli += amount;
  }

  // A payment of a specific invoice belongs to whoever that invoice was for.
  const invoiceOwner = new Map(invoices.map((i) => [i.id, i.occupantId ?? `period:${i.year}-${i.month}`]));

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
      id: p.id,
      date: iso(d),
      dateLabel: monthOnly ? iso(d).slice(0, 7) : iso(d),
      label: p.payer ? `Mokėjimas · ${spacedPayer(p.payer)}` : "Mokėjimas",
      note: monthOnly ? null : p.purpose,
      amountMilli: -p.amountMilli,
      assigned: p.occupantId !== null,
      pdfUrl: null,
      manual: p.source === "MANUAL",
      bank: p.source === "BANK",
      edit: { date: iso(d), amount: euroText(p.amountMilli), text: p.payer ?? "", note: p.purpose ?? "", occupantId: p.occupantId },
      order: 1,
      notDue: 0,
      occupantId:
        p.occupantId ??
        (p.invoiceId ? invoiceOwner.get(p.invoiceId) : undefined) ??
        `period:${d.getUTCFullYear()}-${d.getUTCMonth() + 1}`,
    });
  }

  for (const a of adjustments) {
    push(a.unitId, {
      kind: "adjustment",
      id: a.id,
      date: iso(a.date),
      dateLabel: iso(a.date),
      label: "Likučio pataisa",
      note: a.reason,
      amountMilli: a.amountMilli,
      assigned: a.occupantId !== null,
      pdfUrl: null,
      edit: { date: iso(a.date), amount: euroText(a.amountMilli), text: a.reason, note: "", occupantId: a.occupantId },
      order: -1,
      notDue: 0,
      occupantId: a.occupantId ?? `period:${a.date.getUTCFullYear()}-${a.date.getUTCMonth() + 1}`,
    });
  }

  const account = (
    base: Pick<OccupantAccount, "id" | "name" | "occupancyStatus" | "from" | "to" | "current">,
    list: RawEntry[]
  ): OccupantAccount => {
    let balance = 0;
    let invoiced = 0;
    let paid = 0;
    let notDue = 0;
    const entries = [...list]
      .sort((a, b) => a.date.localeCompare(b.date) || a.order - b.order)
      .map((r): LedgerEntry => {
        balance += r.amountMilli;
        if (r.kind === "invoice") invoiced += r.amountMilli;
        if (r.kind === "payment") paid -= r.amountMilli;
        notDue += r.notDue;
        return {
          kind: r.kind,
          id: r.id,
          date: r.date,
          dateLabel: r.dateLabel,
          label: r.label,
          note: r.note,
          amountMilli: r.amountMilli,
          assigned: r.assigned,
          pdfUrl: r.pdfUrl,
          invoice: r.invoice,
          manual: r.manual,
          bank: r.bank,
          edit: r.edit,
          balanceMilli: balance,
        };
      });
    return {
      ...base,
      invoicedMilli: invoiced,
      paidMilli: paid,
      balanceMilli: balance,
      notDueMilli: notDue,
      state: financeState(balance, notDue),
      entries,
    };
  };

  const result: UnitFinance[] = units.map((u) => {
    const list = raw.get(u.id) ?? [];
    let accounts: OccupantAccount[];
    if (u.occupants.length === 0) {
      accounts = [
        account(
          { id: null, name: u.ownerName, occupancyStatus: u.occupancyStatus, from: null, to: null, current: true },
          list
        ),
      ];
    } else {
      const sorted = sortOccupants(u.occupants);
      const current = occupantFor(sorted, now.year, now.month)!;
      const ownerOf = (r: RawEntry) => {
        if (!r.occupantId!.startsWith("period:")) return r.occupantId!;
        const [y, m] = r.occupantId!.slice(7).split("-").map(Number);
        return occupantFor(sorted, y, m)!.id;
      };
      accounts = sorted.map((o, i) => {
        const next = sorted[i + 1];
        const lastKey = next ? ymKey(next.fromYear, next.fromMonth) - 1 : null;
        return account(
          {
            id: o.id,
            name: o.name,
            occupancyStatus: o.occupancyStatus,
            from: i === 0 ? null : ymLabel(o.fromYear, o.fromMonth),
            to: lastKey === null ? null : ymLabel(Math.floor(lastKey / 12), (lastKey % 12) + 1),
            current: o.id === current.id,
          },
          list.filter((r) => ownerOf(r) === o.id)
        );
      }).reverse(); // newest first
    }
    const cur = accounts.find((a) => a.current) ?? accounts[0];
    return {
      id: u.id,
      number: u.number,
      projectNumber: u.projectNumber,
      ownerName: u.ownerName,
      occupancyStatus: u.occupancyStatus,
      issueInvoice: u.issueInvoice,
      invoicedMilli: cur.invoicedMilli,
      paidMilli: cur.paidMilli,
      balanceMilli: cur.balanceMilli,
      notDueMilli: cur.notDueMilli,
      state: cur.state,
      previousBalanceMilli: accounts.filter((a) => a !== cur).reduce((s, a) => s + a.balanceMilli, 0),
      lastInvoice: lastInvoice.get(u.id) ?? null,
      accounts,
    };
  });

  return {
    units: result,
    months: [...months.entries()].sort((a, b) => a[0] - b[0]).map(([, m]) => m),
    unassigned: { count: unassignedCount, milli: unassignedMilli },
  };
}
