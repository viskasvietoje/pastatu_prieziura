/**
 * Moves one building's billing history out of the komunalinių sąskaitų sistema
 * (its SQLite app.db) and the A/B/C Buh ledger tabs into this database.
 *
 *   npm run import:billing -- --building "Monopolio Namai" \
 *     --legacy-db /app/import/app.db [--legacy-project monopolio-namai] \
 *     [--buh-sheet <spreadsheetId arba nuoroda>] [--tabs "A Buh,B Buh,C Buh"] \
 *     [--inspect] [--apply] [--opening-balance]
 *
 * Without --apply nothing is written: it prints what would be imported and a
 * reconciliation (legacy app ↔ Buh sheet ↔ balance in column K).
 *
 * Everything goes to one company (--company, default „UAB Ka29“: the utilities).
 * UAB Romvista (common services and administration) has its own ledger tab:
 *
 *   npm run import:billing -- --building "Monopolio Namai" --company "UAB Romvista" \
 *     --legacy-db /app/import/app.db --legacy-project romvista-ka29 \
 *     --buh-sheet 1aajonVnUcbtJpMnDxY445RRdIIwfarZgNX_tvNaN_K8 --tabs Romvista --only-sheets \
 *     --payments-month-from 2025-09 --invoices-month-from 2026-10 [--inspect] [--apply]
 *
 * Fontanų Namai (UAB Romvista, FON): the ledger sheet's first tab — code in
 * „Butas“, balance in „Skolos“, the starting debt in „Likučiai“ (booked as an
 * opening balance); invoices in the month they were issued, payments in the
 * month they came in:
 *
 *   npm run import:billing -- --building "Fontanų Namai" --company "UAB Romvista" \
 *     --legacy-db /app/import/app.db --legacy-project romvista --buh-sheet <id> --only-sheets \
 *     --invoices-month-from 2026-03 --payments-month-from 2026-03 --opening-balance \
 *     --residents scripts/data/fontanu-gyventojai.json [--apply]
 *
 * --residents scripts/data/fontanu-gyventojai.json: units whose residents
 * changed — each gets an owner/tenant record from their month, and their
 * account is evened up to the balance they have now; credit notes missing
 * from the sheet are added.
 *
 * --create-units: units in the sheet that are not here yet are created from
 * their row (area, owner, e-mail; a neighbour's invoice lines, parking with „Yes“).
 *
 * Payments already entered here from a bank statement or by hand (same unit,
 * amount and month) are not imported again.
 *
 * Another company's import writes only its invoices, payments and corrections
 * (--finance-only): the units' settings, service lines, tariffs and payer
 * aliases come from the utilities import. Re-running replaces only that
 * company's imported rows. In the Romvista tab payments are in the month they
 * came in, and from 2026-10 the invoices in their issue month (2026-09 is empty).
 * VISO and the balance are read from the columns
 * headed „VISO“ and „Skola“ (Romvista: C and D), else J and K; --total-col /
 * --balance-col <letter> override that.
 *
 * What it does:
 * - legacy apartments are matched to units by code = Projektinis nr.;
 *   invoice settings (rašoma sąskaita, el. paštai, adreso nr.) and the
 *   service lines are taken from the legacy app, owner details only fill gaps;
 * - tariffs become one TariffMonth per month from the first validFrom on;
 * - legacy invoices (with lines) and payments are copied as they are;
 * - with --only-sheets an issued invoice whose amount differs from the sheet by
 *   up to 1 € is kept with its lines, the difference booked as a correction;
 *   when the sheet holds more, the rest is a second invoice issued outside the
 *   legacy app (a sheet invoice); when it holds less, the sheet's amount is taken;
 * - Buh months the legacy app has no invoice for become SHEETS invoices
 *   (amount only, for the month before the column); Buh payment terms the
 *   legacy app does not have become SHEETS payments in the month the money came
 *   in (hand-filled columns: the month after; see --payments-month-from);
 * - with --opening-balance the difference between the imported history and
 *   column K is booked as an opening LedgerAdjustment.
 *
 * Re-running replaces everything a previous run imported (LEGACY_APP / SHEETS
 * invoices and payments, imported adjustments, payer aliases, service lines).
 */
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { GoogleAuth } from "google-auth-library";
import {
  PrismaClient,
  type BillingService,
  type InvoiceStatus,
  type Prisma,
  type UnitOccupancyStatus,
} from "@prisma/client";
import { parseBuhTab, type BuhApartment, type BuhColumns, type BuhTab } from "../src/lib/billing-import/buh-parser";
import { readLegacyDb, yearMonthOf, type LegacyData } from "../src/lib/billing-import/legacy-db";
import { driveFileId } from "../src/lib/storage/drive";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 ? process.argv[i + 1] : undefined;
}
const flag = (name: string) => process.argv.includes(`--${name}`);

const eur = (milli: number) => (milli / 1000).toFixed(2);
/** Invoices are paid and written to the ledger sheet in whole cents. */
const cents = (milli: number) => Math.round(milli / 10) * 10;
/** --only-sheets: up to this much between the sheet and the issued invoice is rounding (the invoice is kept). */
const ROUNDING_MILLI = 1000;
/** The company the units' utilities (and this import, by default) belong to. */
const DEFAULT_COMPANY = "UAB Ka29";
/** "K" → 10. */
const colIndex = (letter: string) => {
  const l = letter.trim().toUpperCase();
  if (!/^[A-Z]$/.test(l)) {
    console.error(`Stulpelis turi būti raidė (A–Z), gauta „${letter}“.`);
    process.exit(1);
  }
  return l.charCodeAt(0) - 65;
};
const ymKey = (year: number, month: number) => year * 12 + (month - 1);
const ymLabel = (key: number) => `${Math.floor(key / 12)}-${String((key % 12) + 1).padStart(2, "0")}`;
const normCode = (s: string | null | undefined) => (s ?? "").trim().toUpperCase();

/** Calendar day of a stored timestamp, as a @db.Date value. */
function dayOf(d: Date) {
  const s = new Date(d.getTime() + 12 * 3600 * 1000);
  return new Date(Date.UTC(s.getUTCFullYear(), s.getUTCMonth(), s.getUTCDate()));
}
const isoDay = (d: Date) => d.toISOString().slice(0, 10);

const STATUS: Record<string, UnitOccupancyStatus> = {
  NUOMOJAMAS: "RENTED",
  PARDUOTAS: "SOLD",
  PARDUODAMAS: "VACANT",
};

export function serviceOf(name: string): BillingService {
  const n = name.toLowerCase();
  if (n.includes("galios")) return "POWER_FEE";
  if (n.includes("elektr")) return "ELECTRICITY";
  if (n.includes("karšt") || n.includes("karst")) return "HOT_WATER";
  if (n.includes("šalt") || n.includes("salt")) return "COLD_WATER";
  if (n.includes("skaitikl") || n.includes("skaitlik")) return "METER_FEE";
  if (n.includes("šild") || n.includes("sild")) return "HEATING";
  if (n.includes("administr")) return "ADMINISTRATION";
  if (n.includes("parkavim")) return "PARKING";
  return "OTHER";
}

function parseNumber(raw: string): { series: string | null; number: number | null } {
  const m = /^\s*([A-ZĄČĘĖĮŠŲŪŽ]+)[\s-]*(\d+)\s*$/i.exec(raw);
  return m ? { series: m[1].toUpperCase(), number: Number(m[2]) } : { series: null, number: null };
}

/** Removes each of `take` from `from` once (multiset difference); returns what was not found. */
/** First rows of each tab as displayed, for --inspect. */
const buhPreview = new Map<string, unknown[][]>();

async function sheetsClient() {
  const keyFile = process.env.GOOGLE_APPLICATION_CREDENTIALS ?? "/app/secrets/google-service-account.json";
  const auth = new GoogleAuth({
    credentials: JSON.parse(readFileSync(keyFile, "utf8")),
    scopes: ["https://www.googleapis.com/auth/spreadsheets.readonly"],
  });
  return auth.getClient();
}

async function tabNames(sheetId: string): Promise<string[]> {
  const client = await sheetsClient();
  const res = await client.request<{ sheets: Array<{ properties: { title: string } }> }>({
    url: `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}?fields=sheets.properties.title`,
  });
  return res.data.sheets.map((s) => s.properties.title);
}

/** Prints the spreadsheet's title and tab names (for --inspect). */
async function listTabs(sheetId: string) {
  const client = await sheetsClient();
  const res = await client.request<{ properties: { title: string }; sheets: Array<{ properties: { title: string } }> }>({
    url: `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}?fields=properties.title,sheets.properties.title`,
  });
  console.log(`Lentelė „${res.data.properties.title}“, lapai: ${res.data.sheets.map((s) => s.properties.title).join(", ")}`);
}

async function readBuhTabs(sheetId: string, tabs: string[], columns: Partial<BuhColumns>): Promise<BuhTab[]> {
  const client = await sheetsClient();
  const ranges = tabs.map((t) => `ranges=${encodeURIComponent(`'${t.replace(/'/g, "''")}'`)}`).join("&");
  const get = async (render: string) => {
    const res = await client.request<{ valueRanges: Array<{ values?: unknown[][] }> }>({
      url: `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}/values:batchGet?${ranges}&valueRenderOption=${render}`,
    });
    return res.data.valueRanges.map((r) => r.values ?? []);
  };
  const [values, formulas, formatted] = await Promise.all([
    get("UNFORMATTED_VALUE"),
    get("FORMULA"),
    get("FORMATTED_VALUE"),
  ]);
  tabs.forEach((t, i) => buhPreview.set(t, formatted[i].slice(0, 6)));
  return tabs.map((t, i) => parseBuhTab(t, values[i], formulas[i], formatted[i], columns));
}

const BEGIN_KEY = 2000 * 12;

/**
 * scripts/data/*.json for --residents: per unit code its residents oldest first
 * (the first without "from"), each with the balance they have now (EUR, positive
 * = debt, negative = overpayment); credit notes (amount in EUR, positive).
 */
type ResidentsFile = {
  units: Record<string, Array<{ name: string; from?: string; balance: number }>>;
  credits?: Array<{ unit: string; date: string; amount: number; note?: string }>;
};

async function main() {
  const buildingName = arg("building");
  const legacyPath = arg("legacy-db");
  const legacyProject = arg("legacy-project") ?? "monopolio-namai";
  // Accepts the spreadsheet ID or its full link.
  const sheetArg = arg("buh-sheet");
  let sheetId = sheetArg ? (/\/d\/([\w-]+)/.exec(sheetArg)?.[1] ?? sheetArg.trim()) : undefined;
  let tabs = (arg("tabs") ?? "A Buh,B Buh,C Buh").split(",").map((t) => t.trim()).filter(Boolean);
  const apply = flag("apply");
  const inspect = flag("inspect");
  const openingBalance = flag("opening-balance");
  // --residents <json>: who lived in a unit when, with what each owes now, and credit notes.
  const residentsArg = arg("residents");
  const residents: ResidentsFile = residentsArg ? JSON.parse(readFileSync(residentsArg, "utf8")) : { units: {}, credits: [] };
  // The Buh sheet is the only source of amounts; the legacy app only adds
  // details (invoice documents, exact payment dates and payers) where they agree.
  const onlySheets = flag("only-sheets");
  // Whose invoices and payments these are. The utilities company's legacy project
  // also carries the units' invoice settings, service lines and tariffs; another
  // company's (e.g. UAB Romvista's administration) brings only its own ledger.
  const companyName = arg("company") ?? DEFAULT_COMPANY;
  const financeOnly = flag("finance-only") || companyName !== DEFAULT_COMPANY;
  // Found from the header („VISO“, „Skola“), J and K when it has no such labels.
  const columns = {
    total: arg("total-col") ? colIndex(arg("total-col")!) : undefined,
    balance: arg("balance-col") ? colIndex(arg("balance-col")!) : undefined,
  };
  const letter = (i: number) => String.fromCharCode(65 + i);

  if (sheetArg && /drive\.google\.com\/.*folders\//.test(sheetArg)) {
    console.error("--buh-sheet turi būti Buh lentelės (Google Sheets) nuoroda, o ne Drive aplanko.");
    process.exit(1);
  }
  if (!buildingName || (!legacyPath && !sheetId && !arg("buh-json")) || (sheetId && !/^[\w-]{20,}$/.test(sheetId))) {
    console.error(
      'Naudojimas: --building "<objektas>" --legacy-db <app.db> [--legacy-project <slug>] --buh-sheet <spreadsheetId> [--tabs "A Buh,B Buh,C Buh"] [--only-sheets] [--payments-month-from YYYY-MM] [--invoices-month-from YYYY-MM] [--company "UAB Romvista"] [--total-col J] [--balance-col K] [--inspect] [--apply] [--opening-balance]'
    );
    process.exit(1);
  }

  const legacy: LegacyData | null = legacyPath ? readLegacyDb(legacyPath, legacyProject) : null;
  if (!sheetId && legacy?.project.paymentsSheetId && !arg("buh-json")) {
    sheetId = legacy.project.paymentsSheetId;
    console.log(`Buh lentelė paimta iš senos sistemos projekto nustatymų: ${sheetId}`);
  }
  if (sheetId && inspect) await listTabs(sheetId);
  // Without --tabs a sheet that has no Buh tabs is read from every tab that has
  // units in it („C Korpusas“, „D Korpusas“…).
  let everyTab = false;
  if (sheetId && !arg("tabs")) {
    const names = await tabNames(sheetId);
    const buhTabs = tabs.filter((t) => names.includes(t));
    everyTab = !buhTabs.length;
    tabs = buhTabs.length ? buhTabs : names;
  }
  // --buh-json: {"A Buh": {"values": [...], "formulas": [...]}} — the same data offline (tests).
  const buhJson = arg("buh-json");
  const buh: BuhTab[] = buhJson
    ? Object.entries(JSON.parse(readFileSync(buhJson, "utf8")) as Record<string, { values: unknown[][]; formulas: unknown[][] }>).map(
        ([tab, d]) => parseBuhTab(tab, d.values, d.formulas, undefined, columns)
      )
    : sheetId
      ? (await readBuhTabs(sheetId, tabs, columns)).filter((t) => !everyTab || t.apartments.length > 0)
      : [];
  if (everyTab) console.log(`Skaitomi lapai su butais: ${buh.map((t) => `„${t.tab}“ (${t.apartments.length})`).join(", ") || "—"}.`);

  if (inspect) {
    if (legacy) {
      console.log(`Sena sistema: projektas ${legacy.project.id} „${legacy.project.name}“ (${legacy.project.kind})`);
      console.log(`  rodmenų lentelė: ${legacy.project.dataSheetId ?? "—"}, mokėjimų (Buh) lentelė: ${legacy.project.paymentsSheetId ?? "—"}`);
      console.log(`  sąskaitų archyvas Drive: ${legacy.project.driveArchiveFolderId ?? "—"}`);
      console.log(
        `  butų ${legacy.apartments.length}, paslaugų eilučių ${legacy.serviceLines.length}, tarifų ${legacy.tariffs.length}, ` +
          `sąskaitų ${legacy.invoices.length}, mokėjimų ${legacy.payments.length}, mokėtojų sinonimų ${legacy.payerAliases.length}`
      );
      const byStatus = new Map<string, number>();
      for (const i of legacy.invoices) byStatus.set(i.status, (byStatus.get(i.status) ?? 0) + 1);
      console.log(`  sąskaitos pagal būseną: ${[...byStatus].map(([k, v]) => `${k} ${v}`).join(", ")}`);
      for (const t of legacy.tariffs) {
        console.log(
          `  tarifas nuo ${isoDay(t.validFrom)}: šalt ${t.coldWaterPriceMicro / 1e6}, karšt ${t.hotWaterPriceMicro / 1e6}, ` +
            `šild ${t.heatingPriceMicro / 1e6}, elektra ${t.electricityPriceMicro / 1e6}, skaitiklis ${t.meterFeeMicro / 1e6}`
        );
      }
    }
    for (const t of buh) {
      const first = t.monthColumns[0];
      const last = t.monthColumns[t.monthColumns.length - 1];
      console.log(
        `Lapas „${t.tab}“: ${t.monthColumns.length} mėnesių stulpelių (${first?.label ?? "—"} … ${last?.label ?? "—"}), butų ${t.apartments.length}, ` +
          `VISO ${letter(t.columns.total)}, likutis ${letter(t.columns.balance)}`
      );
      for (const row of buhPreview.get(t.tab) ?? []) {
        console.log(`  | ${row.slice(0, 14).map((c) => String(c ?? "")).join(" | ")}`);
      }
      for (const a of t.apartments.slice(0, 3)) {
        const m = a.months.slice(-2).map((x) => `${x.year}-${x.month}: sąsk. ${x.invoicedMilli === null ? "—" : eur(x.invoicedMilli)}, mok. [${x.paymentsMilli.map(eur).join(" + ")}]`);
        console.log(`  ${a.code}: likutis ${a.balanceMilli === null ? "—" : eur(a.balanceMilli)} · ${m.join(" · ")}`);
      }
    }
    return;
  }

  const prisma = new PrismaClient();
  try {
    const buildings = await prisma.building.findMany({ where: { name: buildingName } });
    if (buildings.length !== 1) {
      console.error(`Rasta ${buildings.length} objektų pavadinimu „${buildingName}“ — reikia lygiai vieno.`);
      process.exit(1);
    }
    const building = buildings[0];
    const company = await prisma.company.findFirst({
      where: { organizationId: building.organizationId, name: companyName, OR: [{ buildingId: null }, { buildingId: building.id }] },
      orderBy: { buildingId: { sort: "asc", nulls: "last" } },
    });
    if (!company) {
      const names = (await prisma.company.findMany({ where: { organizationId: building.organizationId, OR: [{ buildingId: null }, { buildingId: building.id }] } })).map((c) => c.name);
      console.error(`Įmonės „${companyName}“ nėra. Yra: ${names.join(", ") || "—"}.`);
      process.exit(1);
    }
    const units = await prisma.unit.findMany({ where: { buildingId: building.id } });
    const unitByCode = new Map(units.filter((u) => u.projectNumber).map((u) => [normCode(u.projectNumber), u]));

    const notes: string[] = [];
    const note = (s: string) => notes.push(s);

    // ---------- legacy app ----------
    const unitByLegacyApt = new Map<number, (typeof units)[number]>();
    const unitUpdates: Array<{ id: string; data: Prisma.UnitUpdateInput }> = [];
    const serviceLines: Prisma.UnitServiceLineCreateManyInput[] = [];
    const tariffRows: Array<Omit<Prisma.TariffMonthCreateManyInput, "buildingId">> = [];
    const invoices: Prisma.InvoiceCreateManyInput[] = [];
    const invoiceLines: Prisma.InvoiceLineCreateManyInput[] = [];
    const payments: Prisma.PaymentCreateManyInput[] = [];
    const aliases: Prisma.PayerAliasCreateManyInput[] = [];
    const invoiceIdByLegacy = new Map<number, string>();

    /** Per unit and issue month (key) — what the legacy app invoiced / received. */
    const legacyInvoiced = new Map<string, number>();
    // The first month the old app issued invoices. Before it the Buh sheet was
    // filled by hand per service month; the app writes an invoice to the
    // column of the month it was issued in (the month after the service).
    let appStartKey = Number.POSITIVE_INFINITY;
    const legacyPaid = new Map<string, number[]>();
    const cell = (unitId: string, key: number) => `${unitId}|${key}`;

    const nowKey = (() => {
      const p = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Vilnius", year: "numeric", month: "2-digit" }).formatToParts(new Date());
      return ymKey(Number(p.find((x) => x.type === "year")!.value), Number(p.find((x) => x.type === "month")!.value));
    })();

    const statusFromVacant = new Map<UnitOccupancyStatus, number>();
    /** Legacy payments per unit and month, for explaining ones missing from the sheet. */
    const legacyPaidInfo = new Map<string, Array<{ amount: number; text: string }>>();
    /** --only-sheets: legacy documents waiting to be confirmed by the sheet. */
    const legacyInvoiceDocs = new Map<
      string,
      Array<{ invoice: Prisma.InvoiceCreateManyInput; lines: Prisma.InvoiceLineCreateManyInput[] }>
    >();
    const legacyPaymentDocs = new Map<string, Prisma.PaymentCreateManyInput[]>();
    let enrichedPayments = 0;
    /** --only-sheets: legacy payments without an apartment (assigned by hand in the sheet). */
    const unassignedLegacy: Prisma.PaymentCreateManyInput[] = [];
    if (legacy) {
      for (const a of legacy.apartments) {
        const unit = unitByCode.get(a.code);
        if (!unit) {
          note(`Senos sistemos butas ${a.code} neturi patalpos su tokiu Projektiniu nr. — praleidžiamas.`);
          continue;
        }
        unitByLegacyApt.set(a.id, unit);
        const status = STATUS[a.status] ?? unit.occupancyStatus;
        if (!financeOnly && status !== unit.occupancyStatus) {
          if (unit.occupancyStatus === "VACANT") statusFromVacant.set(status, (statusFromVacant.get(status) ?? 0) + 1);
          else note(`${a.code}: būsena ${unit.occupancyStatus} → ${status} (pagal seną sistemą).`);
        }
        const data: Prisma.UnitUpdateInput = {
          legacyApartmentId: a.id,
          issueInvoice: a.issueInvoice,
          addressNumber: a.addressNumber,
          invoiceEmail: a.invoiceEmail,
          bccEmails: a.bccEmails,
          occupancyStatus: status,
        };
        if (a.client && !financeOnly) {
          if (!unit.ownerName) data.ownerName = a.client.name;
          else if (unit.ownerName.trim().toLowerCase() !== a.client.name.trim().toLowerCase())
            note(`${a.code}: savininkas „${unit.ownerName}“, senoje sistemoje „${a.client.name}“ — paliekama kaip yra.`);
          if (!unit.ownerCompanyCode && a.client.companyCode) {
            data.ownerCompanyCode = a.client.companyCode;
            data.ownerType = "COMPANY";
          }
          if (!unit.ownerVatCode && a.client.vatCode) data.ownerVatCode = a.client.vatCode;
          if (!unit.ownerAddress && a.client.address) data.ownerAddress = a.client.address;
        }
        if (!unit.registryNumber && a.registryNumber) data.registryNumber = a.registryNumber;
        if (!unit.uniqueNumber && a.uniqueNumber) data.uniqueNumber = a.uniqueNumber;
        if (!financeOnly) unitUpdates.push({ id: unit.id, data });
      }

      for (const l of financeOnly ? [] : legacy.serviceLines) {
        const unit = unitByLegacyApt.get(l.apartmentId);
        if (!unit) continue;
        serviceLines.push({
          unitId: unit.id,
          sortOrder: l.sortOrder,
          active: l.active,
          name: l.name,
          unitLabel: l.unit,
          service: serviceOf(l.name),
          kind: l.kind === "BENDRAS" ? "COMMON" : "INDIVIDUAL",
          quantity: l.quantity,
          priceMicro: l.priceMilli === null ? null : l.priceMilli * 1000,
        });
      }

      if (!financeOnly && legacy.tariffs.length > 0) {
        const tariffs = legacy.tariffs.map((t) => ({ ...t, key: ymKey(yearMonthOf(t.validFrom).year, yearMonthOf(t.validFrom).month) }));
        // Up to the month just gone: the current one gets Miesto gijos' preliminary price, not the last legacy one.
        for (let key = tariffs[0].key; key < nowKey; key++) {
          const t = [...tariffs].reverse().find((x) => x.key <= key)!;
          tariffRows.push({
            year: Math.floor(key / 12),
            month: (key % 12) + 1,
            coldWaterMicro: t.coldWaterPriceMicro,
            hotWaterMicro: t.hotWaterPriceMicro,
            heatingMicro: t.heatingPriceMicro,
            electricityMicro: t.electricityPriceMicro || null,
            meterFeeMicro: t.meterFeeMicro,
            note: `Iš senos sistemos (galioja nuo ${isoDay(t.validFrom)})`,
          });
        }
      }

      for (const inv of legacy.invoices) {
        if (inv.status === "JUODRASTIS") continue;
        const unit = unitByLegacyApt.get(inv.apartmentId);
        if (!unit) {
          note(`Sąskaita ${inv.number}: butas nepriskirtas — praleidžiama.`);
          continue;
        }
        const { year, month } = yearMonthOf(inv.period);
        const { series, number } = parseNumber(inv.number);
        const id = randomUUID();
        invoiceIdByLegacy.set(inv.id, id);
        const status: InvoiceStatus = inv.sentAt ? "SENT" : "ISSUED";
        const issued = yearMonthOf(inv.issueDate);
        const k = cell(unit.id, ymKey(issued.year, issued.month));
        appStartKey = Math.min(appStartKey, ymKey(issued.year, issued.month));
        const target: Prisma.InvoiceCreateManyInput[] = [];
        const targetLines: Prisma.InvoiceLineCreateManyInput[] = [];
        target.push({
          id,
          buildingId: building.id,
          companyId: company.id,
          unitId: unit.id,
          year,
          month,
          series,
          number,
          issueDate: inv.issueDate,
          dueDate: inv.dueDate,
          vatRate: inv.totalMilli ? Math.round((inv.vatMilli / inv.totalMilli) * 100) : series === "KMN" ? 21 : 0,
          totalMilli: inv.totalMilli,
          vatMilli: inv.vatMilli,
          grandTotalMilli: inv.grandTotalMilli,
          openingBalanceMilli: inv.openingBalanceMilli,
          payableMilli: inv.payableMilli,
          status,
          source: "LEGACY_APP",
          // The old app kept PDFs as files on its own server (a relative path):
          // nothing this system can open. Drive links are kept; import:drive-invoices
          // attaches the PDFs from the Drive archive.
          pdfKey: driveFileId(inv.pdfUrl) ? inv.pdfUrl : null,
          sentAt: inv.sentAt,
          sentTo: inv.sentTo,
          legacyId: inv.id,
        });
        inv.lines.forEach((l) =>
          targetLines.push({
            invoiceId: id,
            sortOrder: l.sortOrder,
            name: l.name,
            unitLabel: l.unit,
            service: serviceOf(l.name),
            quantity: l.quantity,
            priceMicro: l.priceMilli === null ? null : l.priceMilli * 1000,
            sumMilli: l.sumMilli,
            note: l.note,
          })
        );
        if (onlySheets) {
          legacyInvoiceDocs.set(k, [...(legacyInvoiceDocs.get(k) ?? []), { invoice: target[0], lines: targetLines }]);
        } else {
          invoices.push(...target);
          invoiceLines.push(...targetLines);
        }
        legacyInvoiced.set(k, (legacyInvoiced.get(k) ?? 0) + cents(inv.grandTotalMilli));
      }

      for (const p of legacy.payments) {
        const unit = p.apartmentId !== null ? unitByLegacyApt.get(p.apartmentId) : undefined;
        const date = dayOf(p.date);
        const record: Prisma.PaymentCreateManyInput = {
          buildingId: building.id,
          companyId: company.id,
          unitId: unit?.id ?? null,
          invoiceId: p.invoiceId !== null ? invoiceIdByLegacy.get(p.invoiceId) ?? null : null,
          date,
          amountMilli: p.amountMilli,
          payer: p.payer,
          purpose: p.purpose,
          source: "LEGACY_APP",
          verified: p.verified,
          dedupeKey: `${building.id}|${isoDay(date)}|${p.payer}|${p.amountMilli}${companyName === DEFAULT_COMPANY ? "" : `|${company.id}`}`,
          legacyId: p.id,
        };
        if (!onlySheets) payments.push(record);
        if (unit) {
          const k = cell(unit.id, ymKey(date.getUTCFullYear(), date.getUTCMonth() + 1));
          legacyPaid.set(k, [...(legacyPaid.get(k) ?? []), p.amountMilli]);
          legacyPaymentDocs.set(k, [...(legacyPaymentDocs.get(k) ?? []), record]);
          legacyPaidInfo.set(k, [
            ...(legacyPaidInfo.get(k) ?? []),
            {
              amount: p.amountMilli,
              text: `${isoDay(date)} ${eur(p.amountMilli)} € „${p.payer}“${p.purpose ? ` (${p.purpose})` : ""}${p.writtenToSheets ? "" : " — senoje sistemoje pažymėtas kaip neįrašytas į lapą"}`,
            },
          ]);
        } else if (onlySheets) {
          unassignedLegacy.push(record);
        } else {
          note(`Mokėjimas ${isoDay(date)} ${p.payer} ${eur(p.amountMilli)} € nepriskirtas butui — importuojamas be buto.`);
        }
      }

      for (const a of legacy.payerAliases) {
        const unit = unitByLegacyApt.get(a.apartmentId);
        if (unit && !financeOnly) aliases.push({ buildingId: building.id, name: a.name, unitId: unit.id });
      }
    }

    // ---------- Buh tabs ----------
    const adjustments: Prisma.LedgerAdjustmentCreateManyInput[] = [];
    const missingPayments: string[] = [];
    const describeMissing = (code: string, k: string, missing: number[]) => {
      const info = [...(legacyPaidInfo.get(k) ?? [])];
      for (const amount of missing) {
        const i = info.findIndex((x) => x.amount === amount);
        const text = i === -1 ? `${eur(amount)} €` : info.splice(i, 1)[0].text;
        missingPayments.push(`${code}: ${text}`);
      }
    };
    const seenBuh = new Set<string>();
    const buhByUnit = new Map<string, BuhApartment>();
    let sheetInvoices = 0;
    let sheetPayments = 0;
    let invoiceMismatches = 0;

    // Payments: hand-filled columns hold the money received the month after
    // (September's invoice, issued and paid in October, both under September);
    // app-era columns the month the money came in. The column just before the
    // app may already be either way: the legacy app's bank payments decide.
    let payShiftUntil = Number.isFinite(appStartKey) ? appStartKey : Number.NEGATIVE_INFINITY;
    // Invoices: hand-filled columns are the service month, app-era ones the issue
    // month (the invoice is for the month before). A tab may switch earlier than
    // the app (Romvista: from 2026-10, with 2026-09 left empty) — --invoices-month-from.
    let issueFrom = appStartKey;
    const issueFromArg = arg("invoices-month-from");
    if (issueFromArg) {
      const m = /^(\d{4})-(\d{2})$/.exec(issueFromArg);
      if (!m) {
        console.error("--invoices-month-from turi būti YYYY-MM");
        process.exit(1);
      }
      issueFrom = ymKey(Number(m[1]), Number(m[2]));
    }
    const payFromArg = arg("payments-month-from");
    if (payFromArg) {
      const m = /^(\d{4})-(\d{2})$/.exec(payFromArg);
      if (!m) {
        console.error("--payments-month-from turi būti YYYY-MM");
        process.exit(1);
      }
      payShiftUntil = ymKey(Number(m[1]), Number(m[2]));
    } else if (Number.isFinite(appStartKey) && legacyPaid.size > 0) {
      const edge = appStartKey - 1;
      let same = 0;
      let next = 0;
      for (const tab of buh)
        for (const a of tab.apartments) {
          const unit = unitByCode.get(a.code);
          const m = unit && a.months.find((x) => ymKey(x.year, x.month) === edge);
          if (!unit || !m) continue;
          for (const amount of m.paymentsMilli) {
            if ((legacyPaid.get(cell(unit.id, edge)) ?? []).includes(amount)) same++;
            if ((legacyPaid.get(cell(unit.id, edge + 1)) ?? []).includes(amount)) next++;
          }
        }
      if (same > next) payShiftUntil = edge;
      console.log(
        `Stulpelio ${ymLabel(edge)} mokėjimai senoje sistemoje rasti tą patį mėnesį: ${same}, kitą mėnesį: ${next} — ` +
          (same > next ? "laikomi gautais tą patį mėnesį." : "laikomi gautais kitą mėnesį.")
      );
    }
    const payKeyOf = (key: number) => (key < payShiftUntil ? key + 1 : key);
    /** Exact day unknown: the last day of the month the money came in (not in the future). */
    const unknownPayDate = (payKey: number) => {
      const end = new Date(Date.UTC(Math.floor(payKey / 12), (payKey % 12) + 1, 0));
      const today = new Date();
      const todayDay = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), today.getUTCDate()));
      return end < todayDay ? end : todayDay;
    };

    // --create-units: a unit in the sheet but not here (no invoices were written
    // for it so far) is created from the sheet row — area, owner, e-mail; its
    // invoice lines are a neighbour's, the parking line only with „Yes“.
    if (flag("create-units")) {
      const lines = await prisma.unitServiceLine.findMany({ where: { unit: { buildingId: building.id } }, orderBy: { sortOrder: "asc" } });
      const linesOf = new Map<string, typeof lines>();
      for (const l of lines) linesOf.set(l.unitId, [...(linesOf.get(l.unitId) ?? []), l]);
      const statuses = new Map<UnitOccupancyStatus, number>();
      for (const u of units) statuses.set(u.occupancyStatus, (statuses.get(u.occupancyStatus) ?? 0) + 1);
      const status = [...statuses].sort((x, y) => y[1] - x[1])[0]?.[0] ?? "RENTED";
      for (const tab of buh) {
        for (const a of tab.apartments) {
          if (unitByCode.get(a.code)) continue;
          // The closest code with invoice lines: C1-12 → C1-11, C1-13…
          const neighbour = units
            .filter((u) => u.projectNumber && linesOf.has(u.id))
            .sort((x, y) => x.projectNumber!.localeCompare(y.projectNumber!, "lt", { numeric: true }))
            .reduce<(typeof units)[number] | null>((best, u) => {
              const prefix = (c: string) => c.replace(/\d+$/, "");
              if (prefix(u.projectNumber!) !== prefix(a.code) && best) return best;
              const dist = (c: string) => Math.abs(Number(/\d+$/.exec(c)?.[0] ?? 0) - Number(/\d+$/.exec(a.code)?.[0] ?? 0));
              return !best || prefix(best.projectNumber!) !== prefix(a.code) || dist(u.projectNumber!) < dist(best.projectNumber!) ? u : best;
            }, null);
          const parking = /^(yes|taip)$/i.test(a.details.parking ?? "");
          const template = lines.find((l) => l.service === "PARKING");
          const newLines = (neighbour ? linesOf.get(neighbour.id)! : [])
            .filter((l) => l.service !== "PARKING")
            .concat(parking && template ? [template] : [])
            .map(({ id: _id, unitId: _u, ...l }) => (l.service === "ADMINISTRATION" && l.quantity !== null ? { ...l, quantity: a.details.area ?? 0 } : l));
          console.log(
            `Nauja patalpa ${a.code} iš lapo „${tab.tab}“: ${a.details.area ?? "?"} m², ${a.details.owner ?? "—"}, ${a.details.email ?? "be el. pašto"}` +
              `${parking ? ", parkavimo vieta" : ""}; eilutės kaip ${neighbour?.projectNumber ?? "—"} (${newLines.map((l) => l.name).join("; ") || "nėra"})`
          );
          const data = {
            buildingId: building.id,
            number: a.code,
            projectNumber: a.code,
            floor: Number(/-(\d)/.exec(a.code)?.[1] ?? 0),
            area: a.details.area ?? 0,
            type: /^K/i.test(a.code) ? ("COMMERCIAL" as const) : ("RESIDENTIAL" as const),
            occupancyStatus: status,
            issueInvoice: true,
            trackElectricity: false,
            ownerName: a.details.owner,
            invoiceEmail: a.details.email,
          };
          const unit = apply
            ? await prisma.unit.create({ data: { ...data, serviceLines: { createMany: { data: newLines } } } })
            : ({ ...units[0], ...data, id: `new:${a.code}` } as (typeof units)[number]);
          units.push(unit);
          unitByCode.set(normCode(a.code), unit);
        }
      }
    }

    for (const tab of buh) {
      for (const a of tab.apartments) {
        if (seenBuh.has(a.code)) {
          note(`${a.code} rastas keliuose lapuose — naudojamas pirmasis.`);
          continue;
        }
        seenBuh.add(a.code);
        const unit = unitByCode.get(a.code);
        if (!unit) {
          note(`Lapo „${tab.tab}“ butas ${a.code} neturi patalpos su tokiu Projektiniu nr. — praleidžiamas.`);
          continue;
        }
        buhByUnit.set(unit.id, a);
        for (const m of a.months) {
          const key = ymKey(m.year, m.month);
          if (key > nowKey) {
            note(`${a.code} ${ymLabel(key)}: ateities mėnesio stulpelyje yra sumų — neimportuojama.`);
            continue;
          }
          const k = cell(unit.id, key);

          if (m.invoicedMilli !== null && m.invoicedMilli !== 0) {
            const fromApp = legacyInvoiced.get(k);
            if (onlySheets && fromApp === cents(m.invoicedMilli)) {
              // Same amount as the issued invoice(s): keep the documents.
              for (const d of legacyInvoiceDocs.get(k) ?? []) {
                invoices.push(d.invoice);
                invoiceLines.push(...d.lines);
              }
            } else if (onlySheets && fromApp !== undefined && Math.abs(cents(m.invoicedMilli) - fromApp) <= ROUNDING_MILLI) {
              // A rounding difference: keep the issued invoice with its lines (heating
              // etc. are needed for the common tariffs). One cent: the invoice takes the
              // sheet's (= the PDF's) amount; more: the difference is booked as a correction.
              for (const d of legacyInvoiceDocs.get(k) ?? []) {
                invoices.push(d.invoice);
                invoiceLines.push(...d.lines);
              }
              const diff = cents(m.invoicedMilli) - fromApp;
              const docs = legacyInvoiceDocs.get(k) ?? [];
              const numbers = docs.map((d) => `${d.invoice.series}-${d.invoice.number}`).join(", ");
              if (Math.abs(diff) <= 10 && docs.length === 1) {
                // One cent: the old app kept 0.001 € and rounded the other way than
                // the PDF's „Bendra suma“, which the sheet has. Take the PDF's amount.
                const inv = docs[0].invoice;
                inv.payableMilli = inv.payableMilli + cents(m.invoicedMilli) - inv.grandTotalMilli;
                inv.grandTotalMilli = cents(m.invoicedMilli);
                note(`${a.code} ${ymLabel(key)}: ${numbers} — senoje sistemoje ${eur(fromApp)} €, PDF ir lape ${eur(m.invoicedMilli)} € (centų apvalinimas) — imama ${eur(m.invoicedMilli)} €.`);
              } else {
                adjustments.push({
                  buildingId: building.id,
                  companyId: company.id,
                  unitId: unit.id,
                  date: new Date(Date.UTC(m.year, m.month - 1, 1)),
                  amountMilli: diff,
                  reason: `Pataisa pagal „${tab.tab}“ ${ymLabel(key)}: lape ${eur(m.invoicedMilli)} €, sąskaitoje ${eur(fromApp)} €`,
                  imported: true,
                });
                invoiceMismatches++;
                note(`${a.code} ${ymLabel(key)}: lape ${eur(m.invoicedMilli)} €, išrašyta ${eur(fromApp)} € (${numbers}) — sąskaita perkelta su eilutėmis, skirtumas ${eur(diff)} € – pataisa.`);
              }
            } else if (onlySheets && fromApp !== undefined && cents(m.invoicedMilli) > fromApp) {
              // The sheet sums this invoice and another one issued outside the legacy
              // app: keep the issued invoice with its lines, the rest becomes a
              // sheet invoice of its own.
              for (const d of legacyInvoiceDocs.get(k) ?? []) {
                invoices.push(d.invoice);
                invoiceLines.push(...d.lines);
              }
              const rest = cents(m.invoicedMilli) - fromApp;
              const numbers = (legacyInvoiceDocs.get(k) ?? []).map((d) => `${d.invoice.series}-${d.invoice.number}`).join(", ");
              const period = key >= issueFrom ? key - 1 : key;
              invoices.push({
                id: randomUUID(),
                buildingId: building.id,
                companyId: company.id,
                unitId: unit.id,
                year: Math.floor(period / 12),
                month: (period % 12) + 1,
                totalMilli: rest,
                vatMilli: 0,
                grandTotalMilli: rest,
                payableMilli: rest,
                status: "ISSUED",
                source: "SHEETS",
              });
              sheetInvoices++;
              note(`${a.code} ${ymLabel(key)}: lape ${eur(m.invoicedMilli)} €, išrašyta ${eur(fromApp)} € (${numbers}) — sąskaita perkelta su eilutėmis, likę ${eur(rest)} € – atskira sąskaita iš lapo.`);
            } else if (fromApp === undefined || onlySheets) {
              if (fromApp !== undefined) {
                invoiceMismatches++;
                const numbers = (legacyInvoiceDocs.get(k) ?? []).map((d) => `${d.invoice.series}-${d.invoice.number}`).join(", ");
                note(`${a.code} ${ymLabel(key)}: lape ${eur(m.invoicedMilli)} €, išrašyta ${eur(fromApp)} € (${numbers}) — imama lapo suma.`);
              }
              // Hand-filled columns are the service month; app-era columns the issue month.
              const period = key >= issueFrom ? key - 1 : key;
              const clash = invoices.find(
                (i) => i.unitId === unit.id && i.source === "SHEETS" && ymKey(i.year, i.month) === period
              );
              if (clash) note(`${a.code} ${ymLabel(key)}: už ${ymLabel(period)} sąskaita lape įrašyta du kartus — patikrinkite.`);
              invoices.push({
                id: randomUUID(),
                buildingId: building.id,
                companyId: company.id,
                unitId: unit.id,
                year: Math.floor(period / 12),
                month: (period % 12) + 1,
                totalMilli: m.invoicedMilli,
                vatMilli: 0,
                grandTotalMilli: m.invoicedMilli,
                payableMilli: m.invoicedMilli,
                status: "ISSUED",
                source: "SHEETS",
              });
              sheetInvoices++;
            } else if (fromApp !== cents(m.invoicedMilli)) {
              // The sheet (and so column K) holds a different amount than the
              // issued invoice: keep the invoice, book the difference so the
              // balance stays what the sheet says.
              invoiceMismatches++;
              const diff = cents(m.invoicedMilli) - fromApp;
              adjustments.push({
                buildingId: building.id,
                companyId: company.id,
                unitId: unit.id,
                date: new Date(Date.UTC(m.year, m.month - 1, 1)),
                amountMilli: diff,
                reason: `Pataisa pagal „${tab.tab}“ ${ymLabel(key)}: lape ${eur(m.invoicedMilli)} €, sąskaitoje ${eur(fromApp)} €`,
                imported: true,
              });
              note(`${a.code} ${ymLabel(key)}: lape sąskaita ${eur(m.invoicedMilli)} €, išrašyta ${eur(fromApp)} € — skirtumas ${eur(diff)} € įrašomas kaip pataisa.`);
            }
          }

          // Sheet amounts the legacy app also has are taken from its pool; what
          // stays in the pool is reported as missing from the sheet at the end.
          const payKey = payKeyOf(key);
          const pk = cell(unit.id, payKey);
          const pool = legacyPaid.get(pk) ?? [];
          const left: number[] = [];
          for (const amount of m.paymentsMilli) {
            const i = pool.indexOf(amount);
            if (i === -1) left.push(amount);
            else pool.splice(i, 1);
          }
          const payNote = `Iš lapo „${tab.tab}“ (${ymLabel(key)}${payKey !== key ? `, gauta ${ymLabel(payKey)}` : ""}), tiksli data nežinoma`;
          if (m.paymentsFormulaComplex) {
            note(`${a.code} ${ymLabel(key)}: mokėjimų langelis nėra paprasta suma — paimta reikšmė kaip vienas mokėjimas.`);
          }
          if (onlySheets) {
            // Every sheet term is a payment; take date and payer from the
            // legacy app where it has the same amount that month.
            const docs = legacyPaymentDocs.get(pk) ?? [];
            for (const amount of m.paymentsMilli) {
              const i = docs.findIndex((d) => d.amountMilli === amount);
              if (i !== -1) {
                payments.push(docs.splice(i, 1)[0]);
                enrichedPayments++;
                continue;
              }
              payments.push({
                buildingId: building.id,
                companyId: company.id,
                unitId: unit.id,
                date: unknownPayDate(payKey),
                amountMilli: amount,
                source: "SHEETS",
                verified: true,
                note: payNote,
              });
              sheetPayments++;
            }
            continue;
          }
          for (const amount of left) {
            payments.push({
              buildingId: building.id,
              companyId: company.id,
              unitId: unit.id,
              date: unknownPayDate(payKey),
              amountMilli: amount,
              source: "SHEETS",
              verified: true,
              note: payNote,
            });
            sheetPayments++;
          }
        }
      }
    }
    if (buh.length > 0) {
      for (const [k, amounts] of legacyPaid) {
        if (amounts.length === 0) continue;
        const [unitId] = k.split("|");
        const unit = units.find((u) => u.id === unitId)!;
        if (buhByUnit.has(unitId)) describeMissing(unit.projectNumber ?? unit.number, k, amounts);
      }
      for (const [k] of legacyInvoiced) {
        const [unitId, key] = k.split("|");
        const a = buhByUnit.get(unitId);
        if (a && !a.months.some((m) => ymKey(m.year, m.month) === Number(key) && m.invoicedMilli))
          note(`${a.code} ${ymLabel(Number(key))}: senos sistemos sąskaitos nėra lape${onlySheets ? " — neimportuojama" : ""}.`);
      }
    }

    // Payments the legacy app never assigned were put on an apartment by hand in
    // the sheet: find that sheet entry to get the date and payer. The same amount
    // that month (or the next/previous, when only one unit fits there), or — for
    // several payments of one payer on one day — their sum written as one entry.
    const sameMonth = (a: Date, b: Date, shift = 0) =>
      ymKey(a.getUTCFullYear(), a.getUTCMonth() + 1) === ymKey(b.getUTCFullYear(), b.getUTCMonth() + 1) + shift;
    const sheetPaymentsFor = (amount: number, d: Date) => {
      for (const shift of [0, 1, -1]) {
        const c = payments.filter((p) => p.source === "SHEETS" && p.amountMilli === amount && sameMonth(p.date as Date, d, shift));
        if (c.length > 0 || shift === -1) return { candidates: c, shift };
      }
      return { candidates: [], shift: 0 };
    };
    const fromLegacy = (lp: Prisma.PaymentCreateManyInput, unitId: string, note: string): Prisma.PaymentCreateManyInput => ({
      ...lp,
      unitId,
      note,
    });
    const groups = new Map<string, Prisma.PaymentCreateManyInput[]>();
    for (const lp of unassignedLegacy) {
      const k = `${lp.payer ?? ""}|${isoDay(lp.date as Date)}`;
      groups.set(k, [...(groups.get(k) ?? []), lp]);
    }
    for (const group of groups.values()) {
      const left: Prisma.PaymentCreateManyInput[] = [];
      for (const lp of group) {
        const d = lp.date as Date;
        const what = `Mokėjimas ${isoDay(d)} ${lp.payer} ${eur(lp.amountMilli)} € (senoje sistemoje be buto)`;
        const { candidates, shift } = sheetPaymentsFor(lp.amountMilli, d);
        if (candidates.length === 1) {
          const target = candidates[0];
          const unit = units.find((u) => u.id === target.unitId);
          Object.assign(target, {
            date: lp.date,
            payer: lp.payer,
            purpose: lp.purpose,
            dedupeKey: lp.dedupeKey,
            legacyId: lp.legacyId,
            source: "LEGACY_APP",
            note: "Butas priskirtas Buh lape",
          });
          sheetPayments--;
          enrichedPayments++;
          note(`${what} — lape rastas prie ${unit?.projectNumber ?? "?"}${shift ? ` (${shift > 0 ? "kito" : "ankstesnio"} mėnesio stulpelyje)` : ""}, data ir mokėtojas paimti iš senos sistemos.`);
        } else {
          left.push(lp);
          if (candidates.length > 1) note(`${what} — lape tinka ${candidates.length} butams, palikta pagal lapą.`);
        }
      }
      if (left.length === 0) continue;
      // Several payments of one day, written in the sheet as their sum.
      const total = left.reduce((s, p) => s + p.amountMilli, 0);
      const d = left[0].date as Date;
      const { candidates, shift } = left.length > 1 ? sheetPaymentsFor(total, d) : { candidates: [], shift: 0 };
      if (candidates.length === 1) {
        const target = candidates[0];
        payments.splice(payments.indexOf(target), 1, ...left.map((lp) => fromLegacy(lp, target.unitId!, "Butas priskirtas Buh lape (lape — viena suma)")));
        sheetPayments--;
        enrichedPayments += left.length;
        const unit = units.find((u) => u.id === target.unitId);
        note(
          `Mokėjimai ${isoDay(d)} ${left[0].payer} ${left.map((p) => eur(p.amountMilli)).join(" + ")} € (senoje sistemoje be buto) — lape viena suma ${eur(total)} € prie ${unit?.projectNumber ?? "?"}${shift ? ` (${shift > 0 ? "kito" : "ankstesnio"} mėnesio stulpelyje)` : ""}, įrašyti atskirai su data ir mokėtoju.`
        );
        continue;
      }
      for (const lp of left) {
        if (sheetPaymentsFor(lp.amountMilli, lp.date as Date).candidates.length > 1) continue;
        note(
          `Mokėjimas ${isoDay(lp.date as Date)} ${lp.payer} ${eur(lp.amountMilli)} € (senoje sistemoje be buto) — lape tokios sumos nerasta; ` +
            `jei jis lape įvestas kartu su kitais, pinigai istorijoje jau yra (iš lapo), tik be tikslios datos ir mokėtojo.`
        );
      }
    }

    // A payment may point at a legacy invoice that was not imported (--only-sheets).
    const importedInvoiceIds = new Set(invoices.map((i) => i.id));
    for (const p of payments) if (p.invoiceId && !importedInvoiceIds.has(p.invoiceId)) p.invoiceId = null;

    // ---------- the sheet's own totals (column J) ----------
    const totalsOff: string[] = [];
    for (const a of buhByUnit.values()) {
      const inv = a.months.reduce((s, m) => s + (m.invoicedMilli ?? 0), 0);
      const paid = a.months.reduce((s, m) => s + m.paymentsMilli.reduce((x, y) => x + y, 0), 0);
      const parts: string[] = [];
      if (a.totalInvoicedMilli !== null && cents(a.totalInvoicedMilli) !== cents(inv))
        parts.push(`sąskaitų suma ${eur(inv)} €, J ${eur(a.totalInvoicedMilli)} €`);
      if (a.totalPaidMilli !== null && cents(a.totalPaidMilli) !== cents(paid))
        parts.push(`mokėjimų suma ${eur(paid)} €, J ${eur(a.totalPaidMilli)} €`);
      if (parts.length > 0) totalsOff.push(`${a.code}: ${parts.join("; ")}`);
    }

    // ---------- credit notes the sheet does not show (--residents) ----------
    for (const c of residents.credits ?? []) {
      const unit = unitByCode.get(normCode(c.unit));
      const amount = -Math.round(c.amount * 1000);
      const d = /^(\d{4})-(\d{2})-(\d{2})$/.exec(c.date);
      if (!unit || !d) {
        note(`Kreditinė sąskaita ${c.unit} ${c.date}: ${unit ? "neteisinga data" : "tokios patalpos nėra"} — praleidžiama.`);
        continue;
      }
      if (invoices.some((i) => i.unitId === unit.id && cents(i.grandTotalMilli) === cents(amount))) {
        note(`Kreditinė sąskaita ${c.unit} ${eur(amount)} € jau yra lape — antrą kartą neįrašoma.`);
        continue;
      }
      invoices.push({
        id: randomUUID(),
        buildingId: building.id,
        companyId: company.id,
        unitId: unit.id,
        year: Number(d[1]),
        month: Number(d[2]),
        issueDate: new Date(`${c.date}T00:00:00Z`),
        totalMilli: amount,
        vatMilli: 0,
        grandTotalMilli: amount,
        payableMilli: amount,
        status: "ISSUED",
        source: "SHEETS",
      });
      console.log(`Kreditinė sąskaita ${c.unit} ${c.date}: ${eur(amount)} €${c.note ? ` (${c.note})` : ""}.`);
    }
    const residentUnits = new Set(Object.keys(residents.units).map((c) => unitByCode.get(normCode(c))?.id).filter(Boolean));

    // ---------- „Likučiai“: the debt the ledger started with ----------
    let openings = 0;
    for (const [unitId, a] of buhByUnit) {
      if (!a.openingMilli) continue;
      const first = buh.find((t) => t.tab === a.tab)?.monthColumns[0] ?? a.months[0];
      adjustments.push({
        buildingId: building.id,
        companyId: company.id,
        unitId,
        date: first ? new Date(Date.UTC(first.year, first.month - 1, 1)) : new Date(Date.UTC(2000, 0, 1)),
        amountMilli: cents(a.openingMilli),
        reason: `Pradinis likutis (lapo „${a.tab}“ Likučiai)`,
        imported: true,
      });
      openings++;
    }
    if (openings) console.log(`Pradiniai likučiai iš „Likučiai“ stulpelio: ${openings} butams.`);

    // ---------- balance check against column K ----------
    const balanceRows: Array<{ code: string; computed: number; sheet: number; diff: number }> = [];
    for (const [unitId, a] of buhByUnit) {
      if (a.balanceMilli === null) continue;
      const invoiced = invoices.filter((i) => i.unitId === unitId).reduce((s, i) => s + cents(i.grandTotalMilli), 0);
      const paid = payments.filter((p) => p.unitId === unitId).reduce((s, p) => s + p.amountMilli, 0);
      const adjusted = adjustments.filter((x) => x.unitId === unitId).reduce((s, x) => s + x.amountMilli, 0);
      const computed = invoiced - paid + adjusted;
      const diff = cents(a.balanceMilli) - computed;
      balanceRows.push({ code: a.code, computed, sheet: a.balanceMilli, diff });
      if (diff !== 0 && openingBalance && !residentUnits.has(unitId)) {
        const first = a.months[0];
        adjustments.push({
          buildingId: building.id,
          companyId: company.id,
          unitId,
          date: first ? new Date(Date.UTC(first.year, first.month - 1, 1)) : new Date(Date.UTC(2000, 0, 1)),
          amountMilli: diff,
          reason: `Pradinis likutis (skirtumas iki „${a.tab}“ likučio stulpelio)`,
          imported: true,
        });
      }
    }

    // ---------- report ----------
    console.log(`Objektas: ${building.name}; įmonė: ${company.name}${financeOnly ? " (tik sąskaitos, mokėjimai ir likučiai — butų nustatymai, paslaugos ir tarifai nekeičiami)" : ""}`);
    if (legacy) {
      console.log(
        `Sena sistema „${legacy.project.name}“: priskirta butų ${unitByLegacyApt.size}/${legacy.apartments.length}, ` +
          `paslaugų eilučių ${serviceLines.length}, tarifų mėnesių ${tariffRows.length}, ` +
          `sąskaitų ${invoices.filter((i) => i.source === "LEGACY_APP").length} (eilučių ${invoiceLines.length}), ` +
          `mokėjimų ${payments.filter((p) => p.source === "LEGACY_APP").length}, sinonimų ${aliases.length}`
      );
    }
    if (buh.length > 0) {
      console.log(
        `Buh lapai: butų ${buhByUnit.size}, papildomų sąskaitų iš lapo ${sheetInvoices}, papildomų mokėjimų iš lapo ${sheetPayments}, ` +
          `sąskaitų sumų neatitikimų ${invoiceMismatches}`
      );
      if (Number.isFinite(issueFrom)) {
        console.log(
          `Lapo stulpeliai iki ${ymLabel(issueFrom - 1)} laikomi paslaugų mėnesiu, nuo ${ymLabel(issueFrom)} — išrašymo mėnesiu (sąskaita už praėjusį mėnesį).`
        );
        console.log(
          Number.isFinite(payShiftUntil)
            ? `Mokėjimai iš stulpelių iki ${ymLabel(payShiftUntil - 1)} perkelti į kitą mėnesį (gauti tada, kai išrašyta sąskaita); nuo ${ymLabel(payShiftUntil)} — tas pats mėnuo.`
            : "Mokėjimai paliekami stulpelio mėnesyje."
        );
      }
      const off = balanceRows.filter((r) => r.diff !== 0);
      console.log(`Likučio patikra (${buh.map((t) => `${t.tab}: ${letter(t.columns.balance)}`).join(", ")} stulpelis): sutampa ${balanceRows.length - off.length}/${balanceRows.length}`);
      for (const r of off) {
        console.log(`  ${r.code}: istorija ${eur(r.computed)} €, lape ${eur(r.sheet)} €, skirtumas ${eur(r.diff)} €`);
      }
      if (off.length > 0 && !openingBalance) console.log("  (su --opening-balance skirtumai būtų įrašyti kaip pradiniai likučiai)");
    }
    if (buh.some((t) => t.columns.total >= 0)) {
      console.log(
        totalsOff.length === 0
          ? `VISO (${buh.map((t) => `${t.tab}: ${letter(t.columns.total)}`).join(", ")} stulpelis): visų butų sąskaitų ir mokėjimų sumos sutampa su mėnesių stulpeliais`
          : `VISO (${buh.map((t) => `${t.tab}: ${letter(t.columns.total)}`).join(", ")} stulpelis) nesutampa su visų mėnesių stulpelių suma ${totalsOff.length} butams — tik informacija, VISO apima ne visus mėnesius${flag("show-viso") ? ":" : " (sąrašas: --show-viso)"}`
      );
      if (flag("show-viso")) for (const t of totalsOff) console.log(`  ${t}`);
    }
    if (onlySheets && legacy) {
      console.log(`Mokėjimai iš lapo: ${enrichedPayments} su tikslia data ir mokėtoju iš senos sistemos, ${sheetPayments} tik su mėnesiu`);
    }
    if (missingPayments.length > 0) {
      console.log(
        `\nSenos sistemos mokėjimai, kurių nėra Buh lape (${missingPayments.length}) — ${onlySheets ? "neimportuojami" : "importuojami, bet K stulpelis jų neįskaičiuoja"}:`
      );
      for (const m of missingPayments) console.log(`  - ${m}`);
    }
    if (statusFromVacant.size > 0) {
      console.log(
        `\nBūsena nustatoma pagal seną sistemą (dabar „laisvas“): ${[...statusFromVacant]
          .map(([st, n]) => `${st === "SOLD" ? "parduotas" : st === "RENTED" ? "nuomojamas" : "laisvas"} ${n}`)
          .join(", ")}`
      );
    }
    if (notes.length > 0) {
      console.log(`\nPastabos (${notes.length}):`);
      for (const n of notes) console.log(`  - ${n}`);
    }

    // Money already entered here (bank statements, by hand) is not taken twice:
    // an imported payment of the same unit, amount and month is left out.
    const entered = await prisma.payment.findMany({
      where: { buildingId: building.id, companyId: company.id, source: { in: ["BANK", "MANUAL"] }, unitId: { not: null } },
      select: { unitId: true, amountMilli: true, date: true },
    });
    const monthOf = (d: Date | string) => new Date(d).toISOString().slice(0, 7);
    const pool = entered.map((p) => `${p.unitId}|${p.amountMilli}|${monthOf(p.date)}`);
    let twice = 0;
    for (let i = payments.length - 1; i >= 0; i--) {
      const p = payments[i];
      const j = pool.indexOf(`${p.unitId}|${p.amountMilli}|${monthOf(p.date as Date)}`);
      if (j === -1) continue;
      pool.splice(j, 1);
      payments.splice(i, 1);
      twice++;
    }
    if (twice) console.log(`Mokėjimų, jau įvestų iš banko išrašo ar ranka, neimportuojama: ${twice}.`);

    // ---------- residents who moved out (--residents) ----------
    // Each keeps their own account; what is booked by period (invoices of their
    // months, payments in their months) is evened up to the balance they have now.
    for (const [code, list] of Object.entries(residents.units)) {
      const unit = unitByCode.get(normCode(code));
      if (!unit) {
        console.log(`Gyventojai: ${code} — tokios patalpos nėra, praleidžiama.`);
        continue;
      }
      const froms = list.map((r, i) => {
        if (i === 0) return BEGIN_KEY;
        const m = /^(\d{4})-(\d{2})$/.exec(r.from ?? "");
        if (!m) throw new Error(`${code}: ${r.name} — „from“ turi būti YYYY-MM`);
        return ymKey(Number(m[1]), Number(m[2]));
      });
      // The unit's records: existing ones (entered by hand) are kept, missing ones created.
      const existing = await prisma.unitOccupant.findMany({ where: { unitId: unit.id } });
      const recordId: string[] = [];
      for (let i = 0; i < list.length; i++) {
        const key = froms[i];
        // The first resident is the unit's oldest record, whatever month it starts.
        const oldest = [...existing].sort((x, y) => ymKey(x.fromYear, x.fromMonth) - ymKey(y.fromYear, y.fromMonth))[0];
        const found =
          i === 0
            ? oldest && !froms.slice(1).includes(ymKey(oldest.fromYear, oldest.fromMonth))
              ? oldest
              : undefined
            : existing.find((o) => ymKey(o.fromYear, o.fromMonth) === key);
        if (found) {
          recordId.push(found.id);
          continue;
        }
        const current = i === list.length - 1;
        const data = {
          unitId: unit.id,
          fromYear: Math.floor(key / 12),
          fromMonth: (key % 12) + 1,
          occupancyStatus: unit.occupancyStatus === "VACANT" ? ("RENTED" as const) : unit.occupancyStatus,
          name: list[i].name,
          ownerType: current ? unit.ownerType : ("INDIVIDUAL" as const),
          companyCode: current ? unit.ownerCompanyCode : null,
          vatCode: current ? unit.ownerVatCode : null,
          address: current ? unit.ownerAddress : null,
          invoiceEmail: current ? unit.invoiceEmail : null,
          bccEmails: current ? unit.bccEmails : [],
          note: "import:billing (--residents)",
        };
        recordId.push(apply ? (await prisma.unitOccupant.create({ data })).id : `new:${i}`);
      }
      const ownerAt = (key: number) => {
        let k = 0;
        for (let i = 0; i < froms.length; i++) if (froms[i] <= key) k = i;
        return k;
      };
      const periodOf = (d: Date) => ymKey(d.getUTCFullYear(), d.getUTCMonth() + 1);
      const balance = list.map(() => 0);
      const mineInv = invoices.filter((i) => i.unitId === unit.id);
      const invPeriod = new Map(mineInv.map((i) => [i.id!, ymKey(i.year, i.month)]));
      for (const i of mineInv) balance[ownerAt(ymKey(i.year, i.month))] += cents(i.grandTotalMilli);
      for (const p of payments.filter((x) => x.unitId === unit.id)) {
        const key = p.invoiceId && invPeriod.has(p.invoiceId) ? invPeriod.get(p.invoiceId)! : periodOf(p.date as Date);
        balance[ownerAt(key)] -= p.amountMilli;
      }
      for (const a of adjustments.filter((x) => x.unitId === unit.id)) balance[ownerAt(periodOf(a.date as Date))] += a.amountMilli;
      // What stays after the import: invoices written here, bank and manual payments, own corrections.
      const [ownInvoices, ownPayments, ownAdjustments] = await Promise.all([
        prisma.invoice.findMany({ where: { unitId: unit.id, companyId: company.id, source: { notIn: ["LEGACY_APP", "SHEETS"] } } }),
        prisma.payment.findMany({ where: { unitId: unit.id, companyId: company.id, source: { in: ["BANK", "MANUAL"] } } }),
        prisma.ledgerAdjustment.findMany({ where: { unitId: unit.id, companyId: company.id, imported: false } }),
      ]);
      const idx = (occupantId: string | null, key: number) => (occupantId && recordId.includes(occupantId) ? recordId.indexOf(occupantId) : ownerAt(key));
      for (const i of ownInvoices) balance[idx(i.occupantId, ymKey(i.year, i.month))] += cents(i.grandTotalMilli);
      for (const p of ownPayments) balance[idx(p.occupantId, periodOf(p.date))] -= p.amountMilli;
      for (const a of ownAdjustments) balance[idx(a.occupantId, periodOf(a.date))] += a.amountMilli;

      const parts: string[] = [];
      list.forEach((r, i) => {
        const want = Math.round(r.balance * 1000);
        const diff = want - balance[i];
        parts.push(`${r.name} ${eur(want)} €${diff ? ` (pagal istoriją ${eur(balance[i])}, pataisa ${eur(diff)})` : ""}`);
        if (!diff) return;
        // In their own months: the last one for whoever left, the first for the others.
        const key = i < list.length - 1 ? froms[i + 1] - 1 : froms[i] === BEGIN_KEY ? periodOf(new Date()) : froms[i];
        adjustments.push({
          buildingId: building.id,
          companyId: company.id,
          unitId: unit.id,
          occupantId: apply ? recordId[i] : null,
          date: new Date(Date.UTC(Math.floor(key / 12), key % 12, 1)),
          amountMilli: diff,
          reason: `Likutis pagal lapą: ${r.name} ${want > 0 ? "skola" : want < 0 ? "permoka" : "atsiskaityta"} ${eur(Math.abs(want))} €`,
          imported: true,
        });
      });
      console.log(`Gyventojai ${code}: ${parts.join("; ")}`);
    }

    // Rows corrected or deleted by hand in the app would come back as imported.
    const lastImport = await prisma.auditLog.findFirst({
      where: { action: "import.billing", entityId: building.id },
      orderBy: { createdAt: "desc" },
      select: { createdAt: true },
    });
    const handEdits = await prisma.auditLog.findMany({
      where: {
        organizationId: building.organizationId,
        action: { startsWith: "ledger." },
        AND: [{ details: { path: ["buildingId"], equals: building.id } }, { details: { path: ["companyId"], equals: company.id } }],
        ...(lastImport ? { createdAt: { gt: lastImport.createdAt } } : {}),
      },
      orderBy: { createdAt: "asc" },
      select: { createdAt: true, actorName: true, summary: true },
    });
    if (handEdits.length && !flag("overwrite-edits")) {
      console.log(`\n${handEdits.length} eilučių pataisyta / ištrinta ranka po paskutinio importo:`);
      for (const h of handEdits.slice(0, 20)) console.log(`  ${h.createdAt.toISOString().slice(0, 16)} ${h.actorName}: ${h.summary}`);
      if (handEdits.length > 20) console.log(`  … ir dar ${handEdits.length - 20}`);
      console.log("Importas jas perrašytų (ištrinti įrašai atsirastų vėl). Jei tikrai norite perrašyti: pridėkite --overwrite-edits.");
      if (apply) {
        console.log("Nieko neįrašyta.");
        process.exitCode = 1;
        return;
      }
    }

    if (!apply) {
      console.log("\nNieko neįrašyta (bandomasis paleidimas). Įrašyti: pridėkite --apply.");
      return;
    }

    const unitIds = [...new Set([...unitByLegacyApt.values()].map((u) => u.id))];

    // Numbers and PDF links added later (import:drive-invoices) survive a re-import.
    const kept = await prisma.invoice.findMany({
      where: { buildingId: building.id, companyId: company.id, source: "SHEETS", OR: [{ number: { not: null } }, { pdfKey: { not: null } }, { numberManual: true }] },
      select: { unitId: true, year: true, month: true, grandTotalMilli: true, series: true, number: true, issueDate: true, pdfKey: true, numberManual: true },
    });
    const keptBy = new Map(kept.map((k) => [`${k.unitId}|${k.year}|${k.month}|${cents(k.grandTotalMilli)}`, k]));
    // So do the PDFs of old-app invoices (attached from Drive, moved to B2).
    const keptPdf = new Map(
      (
        await prisma.invoice.findMany({
          where: { buildingId: building.id, companyId: company.id, source: "LEGACY_APP", legacyId: { not: null }, pdfKey: { not: null } },
          select: { legacyId: true, pdfKey: true },
        })
      )
        .filter((k) => k.pdfKey!.startsWith("b2:") || driveFileId(k.pdfKey))
        .map((k) => [k.legacyId!, k.pdfKey!])
    );
    for (const inv of invoices) {
      const pdf = inv.source === "LEGACY_APP" && inv.legacyId != null ? keptPdf.get(inv.legacyId) : undefined;
      if (pdf) inv.pdfKey = pdf;
    }
    for (const inv of invoices) {
      if (inv.source !== "SHEETS") continue;
      const k = keptBy.get(`${inv.unitId}|${inv.year}|${inv.month}|${cents(inv.grandTotalMilli)}`);
      if (k) Object.assign(inv, { series: k.series, number: k.number, issueDate: k.issueDate, pdfKey: k.pdfKey, numberManual: k.numberManual });
    }
    await prisma.$transaction(
      async (tx) => {
        const mine = { buildingId: building.id, companyId: company.id };
        await tx.payment.deleteMany({ where: { ...mine, source: { in: ["LEGACY_APP", "SHEETS"] } } });
        await tx.invoice.deleteMany({ where: { ...mine, source: { in: ["LEGACY_APP", "SHEETS"] } } });
        await tx.ledgerAdjustment.deleteMany({ where: { ...mine, imported: true } });
        if (legacy && !financeOnly) {
          // Aliases learnt here (bank imports, hand assignments) stay; old ones only fill gaps.
          await tx.unitServiceLine.deleteMany({ where: { unitId: { in: unitIds } } });
          for (const u of unitUpdates) await tx.unit.update({ where: { id: u.id }, data: u.data });
          await tx.unitServiceLine.createMany({ data: serviceLines });
          const existing = new Set(
            (await tx.tariffMonth.findMany({ where: { buildingId: building.id }, select: { year: true, month: true } })).map(
              (t) => ymKey(t.year, t.month)
            )
          );
          await tx.tariffMonth.createMany({
            data: tariffRows
              .filter((t) => !existing.has(ymKey(t.year, t.month)))
              .map((t) => ({ ...t, buildingId: building.id })),
          });
          await tx.payerAlias.createMany({ data: aliases, skipDuplicates: true });
        }
        await tx.invoice.createMany({ data: invoices });
        await tx.invoiceLine.createMany({ data: invoiceLines });
        await tx.payment.createMany({ data: payments });
        await tx.ledgerAdjustment.createMany({ data: adjustments });
        await tx.auditLog.create({
          data: {
            organizationId: building.organizationId,
            actorName: "Importas (komunalinės sąskaitos)",
            action: "import.billing",
            entityType: "building",
            entityId: building.id,
            summary: `${building.name}, ${company.name}: sąskaitų ${invoices.length}, mokėjimų ${payments.length}, likučių pataisų ${adjustments.length}`,
            details: {
              legacyProject: legacy?.project.name ?? null,
              tabs: buh.map((t) => t.tab),
              invoices: invoices.length,
              sheetInvoices,
              payments: payments.length,
              sheetPayments,
              tariffMonths: tariffRows.length,
              serviceLines: serviceLines.length,
              adjustments: adjustments.length,
              notes: notes.length,
            },
          },
        });
      },
      { timeout: 300_000, maxWait: 30_000 }
    );
    console.log("\nĮrašyta.");
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
