import { DatabaseSync } from "node:sqlite";

/**
 * Read-only access to the komunalinių sąskaitų sistema's SQLite database
 * (data/app.db in its container). Only what the import needs.
 */

export type LegacyProject = {
  id: number;
  name: string;
  slug: string | null;
  kind: string;
  dataSheetId: string | null;
  paymentsSheetId: string | null;
  driveArchiveFolderId: string | null;
};

export type LegacyApartment = {
  id: number;
  code: string;
  addressNumber: string | null;
  registryNumber: string | null;
  uniqueNumber: string | null;
  esoObjectNumber: string | null;
  area: number | null;
  issueInvoice: boolean;
  status: string; // NUOMOJAMAS | PARDUOTAS | PARDUODAMAS
  invoiceEmail: string | null;
  bccEmails: string[];
  client: { name: string; companyCode: string | null; vatCode: string | null; address: string | null } | null;
};

export type LegacyServiceLine = {
  apartmentId: number;
  sortOrder: number;
  active: boolean;
  name: string;
  unit: string;
  quantity: number | null;
  priceMilli: number | null;
  kind: string; // BENDRAS | INDIVIDUALUS
};

export type LegacyTariff = {
  validFrom: Date;
  meterFeeMicro: number;
  hotWaterPriceMicro: number;
  coldWaterPriceMicro: number;
  heatingPriceMicro: number;
  electricityPriceMicro: number;
};

export type LegacyInvoiceLine = {
  sortOrder: number;
  name: string;
  unit: string;
  quantity: number | null;
  priceMilli: number | null;
  sumMilli: number;
  note: string | null;
};

export type LegacyInvoice = {
  id: number;
  apartmentId: number;
  number: string;
  period: Date;
  issueDate: Date;
  dueDate: Date;
  totalMilli: number;
  vatMilli: number;
  grandTotalMilli: number;
  openingBalanceMilli: number;
  payableMilli: number;
  status: string;
  pdfUrl: string | null;
  sentAt: Date | null;
  sentTo: string | null;
  lines: LegacyInvoiceLine[];
};

export type LegacyPayment = {
  id: number;
  date: Date;
  amountMilli: number;
  payer: string;
  purpose: string | null;
  apartmentId: number | null;
  invoiceId: number | null;
  verified: boolean;
  writtenToSheets: boolean;
};

export type LegacyData = {
  project: LegacyProject;
  apartments: LegacyApartment[];
  serviceLines: LegacyServiceLine[];
  tariffs: LegacyTariff[];
  invoices: LegacyInvoice[];
  payments: LegacyPayment[];
  payerAliases: Array<{ name: string; apartmentId: number }>;
};

/** Prisma stores SQLite DateTime as unix milliseconds; older rows may be ISO text. */
function date(v: unknown): Date {
  if (typeof v === "number" || typeof v === "bigint") return new Date(Number(v));
  if (typeof v === "string") {
    const n = Number(v);
    return Number.isFinite(n) && /^\d+$/.test(v) ? new Date(n) : new Date(v.includes("T") ? v : v.replace(" ", "T") + "Z");
  }
  throw new Error(`Neatpažinta data: ${String(v)}`);
}
const dateOrNull = (v: unknown) => (v === null || v === undefined ? null : date(v));
const str = (v: unknown) => (v === null || v === undefined || v === "" ? null : String(v));
const numOrNull = (v: unknown) => (v === null || v === undefined ? null : Number(v));
const bool = (v: unknown) => v === 1 || v === true || v === "1" || v === "true";

/**
 * A legacy period is stored as the first day of the month; adding 12 hours
 * keeps it in the right month whether it was saved as UTC or Vilnius midnight.
 */
export function yearMonthOf(d: Date) {
  const shifted = new Date(d.getTime() + 12 * 3600 * 1000);
  return { year: shifted.getUTCFullYear(), month: shifted.getUTCMonth() + 1 };
}

export function readLegacyDb(path: string, projectSelector: string): LegacyData {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const projects = db.prepare(`SELECT id, name, slug, kind, dataSheetId, paymentsSheetId, driveArchiveFolderId FROM "Project"`).all() as unknown as LegacyProject[];
    // "monopolio-namai", "Monopolio namai" and "monopolio namai" all match.
    const norm = (v: string | null) => (v ?? "").toLowerCase().replace(/[^a-z0-9ąčęėįšųūž]+/g, " ").trim();
    const wanted = norm(projectSelector);
    const project =
      projects.find((p) => String(p.id) === projectSelector) ??
      projects.find((p) => p.slug && norm(p.slug) === wanted) ??
      projects.find((p) => norm(p.name) === wanted);
    if (!project) {
      throw new Error(
        `Senoje sistemoje projektas „${projectSelector}“ nerastas. Yra: ${projects
          .map((p) => `${p.id} ${p.slug ?? ""} „${p.name}“`)
          .join("; ")}`
      );
    }

    const apartments = db
      .prepare(
        `SELECT a.*, c.name AS clientName, c.companyCode AS clientCompanyCode, c.vatCode AS clientVatCode,
                c.address AS clientAddress
           FROM "Apartment" a LEFT JOIN "Client" c ON c.id = a.clientId
          WHERE a.projectId = ?`
      )
      .all(project.id)
      .map(
        (a): LegacyApartment => ({
          id: Number(a.id),
          code: String(a.code).trim().toUpperCase(),
          addressNumber: str(a.addressNumber),
          registryNumber: str(a.registryNumber),
          uniqueNumber: str(a.uniqueNumber),
          esoObjectNumber: str(a.esoObjectNumber),
          area: numOrNull(a.area),
          issueInvoice: bool(a.issueInvoice),
          status: String(a.status ?? "PARDUODAMAS"),
          invoiceEmail: str(a.invoiceEmail),
          bccEmails: [a.bccEmail1, a.bccEmail2, a.bccEmail3, a.bccEmail4].map(str).filter((e): e is string => !!e),
          client: a.clientName
            ? {
                name: String(a.clientName),
                companyCode: str(a.clientCompanyCode),
                vatCode: str(a.clientVatCode),
                address: str(a.clientAddress),
              }
            : null,
        })
      );
    const aptIds = new Set(apartments.map((a) => a.id));

    const serviceLines = db
      .prepare(`SELECT * FROM "ApartmentServiceLine" ORDER BY apartmentId, sortOrder, id`)
      .all()
      .filter((l) => aptIds.has(Number(l.apartmentId)))
      .map(
        (l): LegacyServiceLine => ({
          apartmentId: Number(l.apartmentId),
          sortOrder: Number(l.sortOrder ?? 0),
          active: bool(l.active),
          name: String(l.name),
          unit: String(l.unit),
          quantity: numOrNull(l.quantity),
          priceMilli: numOrNull(l.priceMilli),
          kind: String(l.kind),
        })
      );

    const tariffs = db
      .prepare(`SELECT * FROM "Tariff" WHERE projectId = ? ORDER BY validFrom`)
      .all(project.id)
      .map(
        (t): LegacyTariff => ({
          validFrom: date(t.validFrom),
          meterFeeMicro: Number(t.meterFeeMicro),
          hotWaterPriceMicro: Number(t.hotWaterPriceMicro),
          coldWaterPriceMicro: Number(t.coldWaterPriceMicro),
          heatingPriceMicro: Number(t.heatingPriceMicro),
          electricityPriceMicro: Number(t.electricityPriceMicro ?? 0),
        })
      );

    const linesByInvoice = new Map<number, LegacyInvoiceLine[]>();
    for (const l of db.prepare(`SELECT * FROM "InvoiceLine" ORDER BY invoiceId, sortOrder, id`).all()) {
      const list = linesByInvoice.get(Number(l.invoiceId)) ?? [];
      list.push({
        sortOrder: Number(l.sortOrder ?? 0),
        name: String(l.name),
        unit: String(l.unit),
        quantity: numOrNull(l.quantity),
        priceMilli: numOrNull(l.priceMilli),
        sumMilli: Number(l.sumMilli),
        note: str(l.note),
      });
      linesByInvoice.set(Number(l.invoiceId), list);
    }

    const invoices = db
      .prepare(`SELECT * FROM "Invoice" WHERE projectId = ? ORDER BY period, number`)
      .all(project.id)
      .map(
        (i): LegacyInvoice => ({
          id: Number(i.id),
          apartmentId: Number(i.apartmentId),
          number: String(i.number),
          period: date(i.period),
          issueDate: date(i.issueDate),
          dueDate: date(i.dueDate),
          totalMilli: Number(i.totalMilli),
          vatMilli: Number(i.vatMilli),
          grandTotalMilli: Number(i.grandTotalMilli),
          openingBalanceMilli: Number(i.openingBalanceMilli ?? 0),
          payableMilli: Number(i.payableMilli),
          status: String(i.status),
          pdfUrl: str(i.pdfUrl),
          sentAt: dateOrNull(i.sentAt),
          sentTo: str(i.sentTo),
          lines: linesByInvoice.get(Number(i.id)) ?? [],
        })
      );

    const payments = db
      .prepare(`SELECT * FROM "Payment" WHERE projectId = ? ORDER BY date, id`)
      .all(project.id)
      .map(
        (p): LegacyPayment => ({
          id: Number(p.id),
          date: date(p.date),
          amountMilli: Number(p.amountMilli),
          payer: String(p.payer),
          purpose: str(p.purpose),
          apartmentId: numOrNull(p.apartmentId),
          invoiceId: numOrNull(p.invoiceId),
          verified: bool(p.verified),
          writtenToSheets: bool(p.writtenToSheets),
        })
      );

    const payerAliases = db
      .prepare(`SELECT name, apartmentId FROM "PayerAlias" WHERE projectId = ?`)
      .all(project.id)
      .map((a) => ({ name: String(a.name), apartmentId: Number(a.apartmentId) }));

    return { project, apartments, serviceLines, tariffs, invoices, payments, payerAliases };
  } finally {
    db.close();
  }
}
