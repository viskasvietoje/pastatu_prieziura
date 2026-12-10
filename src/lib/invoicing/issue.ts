import { prisma } from "@/lib/prisma";
import { logAction } from "@/lib/audit";
import { invoicePdfKey } from "@/lib/storage/b2";
import { loadInvoicePdf, storeInvoicePdf } from "@/lib/storage/invoice-pdf";
import {
  COMPANY_INVOICE_FIELDS,
  blockingReason,
  computeDrafts,
  type InvoiceKind,
  splitEmails,
  bccFor,
  type CompanyForInvoices,
  type InvoiceDraft,
} from "@/lib/invoicing/compute";
import {
  GENITIVE_MONTHS,
  inlineImage,
  invoiceFileName,
  invoiceHtml,
  type InvoiceDocument,
} from "@/lib/invoicing/template";
import { renderPdf } from "@/lib/invoicing/pdf";
import { followDelivery } from "@/lib/invoicing/delivery";
import {
  emailConfigured,
  emailSetupHint,
  sendMail,
  type MailAttachment,
} from "@/lib/invoicing/email";

export type Actor = { id: string; name: string; organizationId: string };

export class InvoiceError extends Error {}

/** Today in Vilnius, YYYY-MM-DD. */
export const todayVilnius = () =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Vilnius" }).format(
    new Date(),
  );
const lastDayOfMonth = (iso: string) => {
  const d = new Date(
    Date.UTC(Number(iso.slice(0, 4)), Number(iso.slice(5, 7)), 0),
  );
  return d.toISOString().slice(0, 10);
};
/** Series whose numbers are printed zero-padded (UAB E47: „NME47 - 0001“). */
const NUMBER_DIGITS: Record<string, number> = { NME47: 4, NMKE47: 4 };
export const numberLabel = (series: string, number: number) =>
  `${series} - ${String(number).padStart(NUMBER_DIGITS[series] ?? 0, "0")}`;
const ym = (y: number, m: number) => `${y}-${String(m).padStart(2, "0")}`;

// Numbers are handed out one at a time (one server process).
let chain: Promise<unknown> = Promise.resolve();
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.catch(() => {});
  return run;
}

export async function loadCompany(
  organizationId: string,
  companyId: string,
  buildingId: string,
): Promise<CompanyForInvoices | null> {
  return prisma.company.findFirst({
    where: { id: companyId, organizationId, OR: [{ buildingId: null }, { buildingId }] },
    select: COMPANY_INVOICE_FIELDS,
  });
}

/** The document for a draft (preview: no number, today's date). */
export function documentFor(
  company: CompanyForInvoices,
  d: InvoiceDraft,
  year: number,
  month: number,
  opts: { numberLabel: string | null; issueDate: string; watermark?: string },
): InvoiceDocument {
  return {
    kind: d.kind,
    company,
    numberLabel: opts.numberLabel,
    year,
    month,
    issueDate: opts.issueDate,
    dueDate: lastDayOfMonth(opts.issueDate),
    code: d.code,
    area: d.area,
    payerName: d.payerName,
    payerCompany: d.payerCompany,
    lines: d.lines,
    vatRate: d.vatRate,
    totalMilli: d.totalMilli,
    vatMilli: d.vatMilli,
    grandTotalMilli: d.grandTotalMilli,
    openingBalanceMilli: d.openingBalanceMilli,
    payableMilli: d.payableMilli,
    watermark: opts.watermark,
  };
}

/** The last number used in a series: the highest written invoice, or the one carried over (InvoiceSeriesStart). */
export async function lastNumber(companyId: string, series: string): Promise<{ written: number | null; carried: number | null }> {
  const [max, start] = await Promise.all([
    prisma.invoice.aggregate({ where: { companyId, series }, _max: { number: true } }),
    prisma.invoiceSeriesStart.findUnique({ where: { companyId_series: { companyId, series } } }),
  ]);
  return { written: max._max.number ?? null, carried: start?.lastNumber ?? null };
}

export async function nextNumber(companyId: string, series: string) {
  const l = await lastNumber(companyId, series);
  return Math.max(l.written ?? 0, l.carried ?? 0) + 1;
}

/**
 * The numbers the not yet written drafts would get, written in this order
 * (as „Išrašyti visas“ does): for the preview, nothing is reserved.
 */
export async function expectedNumbers(companyId: string, drafts: InvoiceDraft[]): Promise<Map<string, string>> {
  const next = new Map<string, number>();
  const out = new Map<string, string>();
  for (const d of drafts) {
    if (d.existing || !d.series) continue;
    const n = next.get(d.series) ?? (await nextNumber(companyId, d.series));
    next.set(d.series, n + 1);
    out.set(d.unitId, numberLabel(d.series, n));
  }
  return out;
}

/**
 * Writes one unit's invoice for the service month: gives the next number of
 * its series, prints the PDF, stores it and records the invoice with its
 * lines. An invoice already written is left as it is unless `rewrite`
 * (same number, fresh figures); old-system invoices are never rewritten.
 */
export async function issueInvoice(p: {
  actor: Actor;
  buildingId: string;
  company: CompanyForInvoices;
  unitId: string;
  year: number;
  month: number;
  kind?: InvoiceKind;
  rewrite?: boolean;
  draft?: InvoiceDraft;
}): Promise<{ invoiceId: string; label: string; created: boolean }> {
  const kind = p.draft?.kind ?? p.kind ?? "UTILITIES";
  return serial(async () => {
    const draft =
      p.draft ??
      (
        await computeDrafts(kind, p.buildingId, p.company, p.year, p.month)
      ).find((d) => d.unitId === p.unitId);
    if (!draft)
      throw new InvoiceError("Šiam butui šį mėnesį sąskaita nerašoma.");
    const existing = await prisma.invoice.findFirst({
      where: {
        buildingId: p.buildingId,
        companyId: p.company.id,
        unitId: p.unitId,
        year: p.year,
        month: p.month,
        kind,
      },
      orderBy: { createdAt: "desc" },
    });
    if (existing && !p.rewrite) {
      return {
        invoiceId: existing.id,
        label:
          existing.series && existing.number !== null
            ? numberLabel(existing.series, existing.number)
            : "be numerio",
        created: false,
      };
    }
    if (existing && existing.source !== "APP") {
      throw new InvoiceError(
        "Ši sąskaita išrašyta senoje sistemoje — čia jos perrašyti negalima.",
      );
    }
    const blocked = blockingReason(draft);
    if (blocked) throw new InvoiceError(`Sąskaita neišrašyta: ${blocked}`);

    let series = existing?.series ?? draft.series!;
    let number = existing?.number ?? null;
    if (number === null) {
      series = draft.series!;
      number = await nextNumber(p.company.id, series);
    }
    const label = numberLabel(series, number);
    const issueDate = todayVilnius();
    const doc = documentFor(p.company, draft, p.year, p.month, {
      numberLabel: label,
      issueDate,
    });
    const pdf = await renderPdf(await invoiceHtml(doc));
    const key = invoicePdfKey({
      buildingId: p.buildingId,
      year: p.year,
      month: p.month,
      unitCode: draft.code,
      series,
      number,
      id: "",
    });
    const pdfKey = await storeInvoicePdf(key, pdf);

    const data = {
      occupantId: draft.occupantId,
      series,
      number,
      issueDate: new Date(`${issueDate}T00:00:00Z`),
      dueDate: new Date(`${doc.dueDate}T00:00:00Z`),
      vatRate: draft.vatRate,
      totalMilli: doc.totalMilli!,
      vatMilli: doc.vatMilli!,
      grandTotalMilli: doc.grandTotalMilli!,
      openingBalanceMilli: doc.openingBalanceMilli!,
      payableMilli: doc.payableMilli!,
      pdfKey,
      source: "APP" as const,
      kind,
    };
    const lines = draft.lines.map((l, i) => ({
      sortOrder: i,
      name: l.name,
      unitLabel: l.unitLabel,
      service: l.service,
      quantity: l.quantity,
      priceMicro: l.priceMicro,
      sumMilli: l.sumMilli ?? 0,
      note: l.note,
    }));
    const invoice = await prisma.$transaction(async (tx) => {
      if (existing) {
        await tx.invoiceLine.deleteMany({ where: { invoiceId: existing.id } });
        return tx.invoice.update({
          where: { id: existing.id },
          data: {
            ...data,
            status: existing.sentAt ? "SENT" : "ISSUED",
            lines: { create: lines },
          },
        });
      }
      return tx.invoice.create({
        data: {
          ...data,
          buildingId: p.buildingId,
          companyId: p.company.id,
          unitId: p.unitId,
          year: p.year,
          month: p.month,
          status: "ISSUED",
          lines: { create: lines },
        },
      });
    });
    await logAction(
      p.actor,
      "invoice.issue",
      `${p.company.name}${kind === "RENT" ? " (nuoma)" : ""}: ${draft.code} ${ym(p.year, p.month)} — ${label}${existing ? " (perrašyta)" : ""}, ${(doc.grandTotalMilli! / 1000).toFixed(2)} €, mokėti ${(doc.payableMilli! / 1000).toFixed(2)} €`,
      { entityType: "invoice", entityId: invoice.id },
    );
    return { invoiceId: invoice.id, label, created: !existing };
  });
}

/** E-mails a written invoice (its stored PDF) to the payer, with the unit's copies (BCC). */
export async function sendInvoice(p: {
  actor: Actor;
  invoiceId: string;
}): Promise<{ to: string }> {
  const inv = await prisma.invoice.findFirst({
    where: {
      id: p.invoiceId,
      building: { organizationId: p.actor.organizationId },
    },
    include: {
      company: { select: COMPANY_INVOICE_FIELDS },
      unit: {
        select: {
          projectNumber: true,
          number: true,
          invoiceEmail: true,
          bccEmails: true,
          bccCompanies: true,
        },
      },
      occupant: { select: { invoiceEmail: true, bccEmails: true } },
    },
  });
  if (!inv) throw new InvoiceError("Sąskaita nerasta.");
  if (!inv.pdfKey)
    throw new InvoiceError("Sąskaitos PDF nėra — pirmiausia ją išrašykite.");
  const company = inv.company;
  if (!company.senderEmail)
    throw new InvoiceError(`${company.name}: nenurodytas siuntėjo el. paštas.`);
  if (!emailConfigured(company.senderEmail))
    throw new InvoiceError(
      `El. pašto siuntimas nesukonfigūruotas: ${emailSetupHint(company.senderEmail)}.`,
    );
  const code = inv.unit.projectNumber ?? inv.unit.number;
  const to = splitEmails(inv.occupant?.invoiceEmail ?? inv.unit.invoiceEmail);
  if (to.length === 0)
    throw new InvoiceError("Nenurodytas gavėjo el. paštas (buto nustatymai).");
  const bcc = bccFor(inv.occupant?.bccEmails ?? inv.unit.bccEmails, inv.unit.bccCompanies, inv.companyId)
    .filter((e) => !to.includes(e));

  const pdf = await loadInvoicePdf(inv.pdfKey);
  if (!pdf)
    throw new InvoiceError("Sąskaitos PDF nepavyko gauti iš saugyklos.");

  const attachments: MailAttachment[] = [
    {
      filename: invoiceFileName(inv.kind === "RENT" ? `SF ${inv.series ?? "NUOMA"}` : company.filePrefix, code, inv.year, inv.month),
      mimetype: "application/pdf",
      content: pdf,
    },
  ];
  // Mail clients don't show SVG: a logo "x.svg" goes as its "x-email.png".
  const logo =
    (company.logoUrl?.endsWith(".svg") ? await inlineImage(company.logoUrl.replace(/\.svg$/, "-email.png")) : null) ??
    (await inlineImage(company.logoUrl));
  let signature = "";
  if (logo) {
    const m = /^data:([^;]+);base64,(.*)$/.exec(logo);
    if (m) {
      attachments.push({
        filename: "logo",
        mimetype: m[1],
        content: Buffer.from(m[2], "base64"),
        cid: "company-logo",
      });
      signature = `<br>---<br><div style="background-color:white;padding:10px"><img src="cid:company-logo" width="150" alt="Logo"></div>`;
    }
  }
  const when = `${inv.year} m. ${GENITIVE_MONTHS[inv.month - 1]} mėn.`;
  const what = inv.kind === "RENT" ? "nuomą" : "paslaugas";
  const subject = `Sąskaita ${code}`;
  // Sent from a no-reply address (Romvista): say where to write instead, as the old system did.
  const contact = company.email && company.email !== company.senderEmail ? company.email : null;
  const disclaimer = contact
    ? `<br><small>Šis laiškas yra automatiškai sugeneruotas. Prašome į jį neatsakynėti. Esant klausimams kreiptis <em><a href="mailto:${contact}">${contact}</a></em></small>`
    : "";
  const html = `Sveiki,<br><br>Siunčiame sąskaitą už ${when} ${what}.<br><br><br>Geros dienos.<br><br>${signature}${disclaimer}`;
  const text = `Sveiki,\n\nSiunčiame sąskaitą už ${when} ${what}.\n\n\nGeros dienos.${
    contact ? `\n\nŠis laiškas yra automatiškai sugeneruotas. Prašome į jį neatsakynėti. Esant klausimams kreiptis ${contact}` : ""
  }`;

  let sent: { emailId: string | null } = { emailId: null };
  try {
    sent = await sendMail({
      sender: company.senderEmail,
      to,
      bcc,
      subject,
      html,
      text,
      attachments,
    });
  } catch (err) {
    const message = (err instanceof Error ? err.message : String(err)).slice(
      0,
      500,
    );
    await prisma.invoice.update({
      where: { id: inv.id },
      data: { sentError: message },
    });
    throw new InvoiceError(message);
  }
  const sentTo = to.join(", ");
  followDelivery();
  await prisma.invoice.update({
    where: { id: inv.id },
    data: {
      status: "SENT",
      sentAt: new Date(),
      sentTo,
      sentError: null,
      emailId: sent.emailId,
      deliveryStatus: "pending",
      deliveryDetail: null,
      deliveryRecipients: [...to.map((email) => ({ email, bcc: false, status: "pending" })), ...bcc.map((email) => ({ email, bcc: true, status: "pending" }))],
      deliveryCheckedAt: null,
    },
  });
  await logAction(
    p.actor,
    "invoice.send",
    `${company.name}: ${code} ${ym(inv.year, inv.month)} ${inv.series && inv.number !== null ? numberLabel(inv.series, inv.number) : ""} → ${sentTo}${bcc.length ? ` (BCC ${bcc.join(", ")})` : ""}`,
    { entityType: "invoice", entityId: inv.id },
  );
  return { to: sentTo };
}
