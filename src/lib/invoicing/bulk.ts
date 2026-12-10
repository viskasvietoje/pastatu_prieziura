import {
  blockingReason,
  computeDrafts,
  type InvoiceKind,
  type CompanyForInvoices,
} from "@/lib/invoicing/compute";
import {
  InvoiceError,
  issueInvoice,
  sendInvoice,
  type Actor,
} from "@/lib/invoicing/issue";
import { logAction } from "@/lib/audit";
import { settleCommonTariffsIfDone } from "@/lib/tariffs/common-month";

/**
 * "Išrašyti ir siųsti visas": runs in the background of the server process,
 * one unit after another (writes the invoice if missing, then e-mails it),
 * with a pause between e-mails. The page polls its progress.
 */
export type BulkProgress = {
  key: string;
  startedAt: string;
  finishedAt: string | null;
  total: number;
  done: number;
  current: string | null;
  issued: number;
  sent: number;
  skipped: number;
  failed: Array<{ code: string; error: string }>;
  stopped: boolean;
  send: boolean;
};

type Job = BulkProgress & { abort: boolean };
const g = globalThis as unknown as { __invoiceBulk?: Map<string, Job> };
const jobs = (g.__invoiceBulk ??= new Map());

export const bulkKey = (
  buildingId: string,
  companyId: string,
  year: number,
  month: number,
  kind: InvoiceKind = "UTILITIES",
) => `${buildingId}|${companyId}|${year}-${month}|${kind}`;

const PAUSE_MS = 2500;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const publicOf = (j: Job): BulkProgress => {
  const { abort: _abort, ...rest } = j;
  void _abort;
  return { ...rest, failed: [...rest.failed] };
};

export function bulkProgress(key: string): BulkProgress | null {
  const j = jobs.get(key);
  return j ? publicOf(j) : null;
}

export function stopBulk(key: string) {
  const j = jobs.get(key);
  if (j && !j.finishedAt) j.abort = true;
}

export async function startBulk(p: {
  actor: Actor;
  buildingId: string;
  company: CompanyForInvoices;
  year: number;
  month: number;
  kind?: InvoiceKind;
  send: boolean;
  unitIds?: string[];
}): Promise<BulkProgress> {
  const kind = p.kind ?? "UTILITIES";
  const key = bulkKey(p.buildingId, p.company.id, p.year, p.month, kind);
  const running = jobs.get(key);
  if (running && !running.finishedAt) return publicOf(running);

  const drafts = (
    await computeDrafts(kind, p.buildingId, p.company, p.year, p.month)
  ).filter((d) => !p.unitIds || p.unitIds.includes(d.unitId));
  const job: Job = {
    key,
    startedAt: new Date().toISOString(),
    finishedAt: null,
    total: drafts.length,
    done: 0,
    current: null,
    issued: 0,
    sent: 0,
    skipped: 0,
    failed: [],
    stopped: false,
    send: p.send,
    abort: false,
  };
  jobs.set(key, job);

  void (async () => {
    let lastMail = 0;
    for (const d of drafts) {
      if (job.abort) {
        job.stopped = true;
        break;
      }
      job.current = d.code;
      try {
        const ex = d.existing;
        if (ex?.sentAt) {
          job.skipped++;
        } else if (!p.send && ex) {
          job.skipped++;
        } else {
          let invoiceId = ex?.id ?? null;
          if (ex && !ex.pdfKey) throw new InvoiceError("senos sistemos sąskaita be PDF");
          if (!invoiceId) {
            const blocked = blockingReason(d);
            if (blocked) throw new InvoiceError(blocked);
            const r = await issueInvoice({ ...p, unitId: d.unitId, draft: d });
            invoiceId = r.invoiceId;
            job.issued++;
          }
          if (p.send) {
            if (d.emails.length === 0) throw new InvoiceError("nenurodytas el. paštas");
            const wait = lastMail + PAUSE_MS - Date.now();
            if (wait > 0) await sleep(wait);
            lastMail = Date.now();
            await sendInvoice({ actor: p.actor, invoiceId });
            job.sent++;
          }
        }
      } catch (err) {
        job.failed.push({
          code: d.code,
          error: err instanceof Error ? err.message : String(err),
        });
      }
      job.done++;
    }
    job.current = null;
    job.finishedAt = new Date().toISOString();
    await logAction(
      p.actor,
      "invoice.bulk",
      `${p.company.name}${kind === "RENT" ? " (nuoma)" : ""}: ${p.year}-${String(p.month).padStart(2, "0")} — išrašyta ${job.issued}, išsiųsta ${job.sent}, praleista ${job.skipped}, klaidų ${job.failed.length}${job.stopped ? " (sustabdyta)" : ""}`,
      { entityType: "building", entityId: p.buildingId },
    ).catch(() => {});
    // The utilities company done: the month's common tariffs take effect.
    if (kind === "UTILITIES") await settleCommonTariffsIfDone(p.actor, p.buildingId, p.year, p.month).catch((err) => console.error("Common tariffs not stored", err));
  })().catch((err) => {
    job.failed.push({
      code: job.current ?? "—",
      error: err instanceof Error ? err.message : String(err),
    });
    job.finishedAt = new Date().toISOString();
  });

  return publicOf(job);
}
