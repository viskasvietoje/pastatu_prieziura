import type { Prisma } from "@prisma/client";
import { prisma } from "@/lib/prisma";
import { apiKeyFor } from "@/lib/invoicing/email";

/**
 * Whether the invoice e-mails reached their recipients, from the SMTP2GO
 * account each went out through, by its Activity (POST /v3/activity/search,
 * events „processed“, „delivered“, „soft-bounced“, „hard-bounced“,
 * „rejected“, „spam“). The API key: SMTP2GO_API_KEY, or
 * SMTP_ROMVISTA_API_KEY for Romvista's own account). The server is not
 * reachable from the internet, so the app asks; SMTP2GO is never called back.
 *
 * A mail is found by its email id (kept since sending), else by its subject
 * („Sąskaita C5-09“) a few minutes after it was sent — that also finds its
 * BCC copies and the mails sent before the id was kept.
 */
export type DeliveryStatus = "pending" | "delivered" | "soft_bounce" | "hard_bounce" | "spam";
export type RecipientDelivery = { email: string; bcc: boolean; status: DeliveryStatus; detail?: string | null; at?: string | null };

/** One SMTP2GO event, whatever the endpoint calls its fields. */
export type MailEvent = { emailId: string | null; recipient: string; subject: string; status: DeliveryStatus | null; detail: string | null; at: Date | null; raw: unknown };

const FINAL: DeliveryStatus[] = ["delivered", "hard_bounce", "spam"];
/** How long after sending the delivery is still followed. */
const FOLLOW_DAYS = 14;
/** A mail's events come within this of its sending (when matched by subject). */
const MATCH_MS = 20 * 60_000;

const str = (o: Record<string, unknown>, ...keys: string[]): string | null => {
  for (const k of keys) {
    const v = o[k];
    if (typeof v === "string" && v.trim()) return v.trim();
    if (typeof v === "number") return String(v);
  }
  return null;
};

/** „delivered“, „hard_bounce“, „Soft Bounce“, „rejected“, „spam“… → our status (null: not about delivery). */
export function statusOf(raw: string | null): DeliveryStatus | null {
  const s = (raw ?? "").toLowerCase();
  if (!s) return null;
  if (s.includes("spam")) return "spam";
  if (s.includes("soft") || s.includes("defer") || s.includes("delay")) return "soft_bounce";
  if (s.includes("hard") || s.includes("bounce") || s.includes("reject") || s.includes("fail") || s.includes("invalid")) return "hard_bounce";
  if (s.includes("deliver") || s.includes("open") || s.includes("click")) return "delivered";
  if (s.includes("process") || s.includes("queue") || s.includes("sent") || s.includes("request")) return "pending";
  return null;
}

function dateOf(v: unknown): Date | null {
  if (typeof v === "number") return new Date(v > 1e12 ? v : v * 1000);
  if (typeof v !== "string" || !v) return null;
  const d = new Date(/^\d{4}-\d{2}-\d{2} \d/.test(v) && !/[zZ]|[+-]\d{2}:?\d{2}$/.test(v) ? `${v.replace(" ", "T")}Z` : v);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function eventOf(raw: unknown): MailEvent | null {
  if (!raw || typeof raw !== "object") return null;
  const o = raw as Record<string, unknown>;
  const recipient = (str(o, "recipient") ?? "").toLowerCase();
  if (!recipient) return null;
  return {
    emailId: str(o, "email_id"),
    recipient,
    subject: str(o, "subject") ?? "",
    status: statusOf(str(o, "event")),
    detail: str(o, "smtp_response"),
    at: dateOf(o.date),
    raw,
  };
}

const isoNoMs = (d: Date) => `${d.toISOString().slice(0, 19)}Z`;

/** The delivery events of the account's invoice mails between the two times (POST /v3/activity/search). */
export async function fetchEvents(apiKey: string, from: Date, to: Date): Promise<{ events: MailEvent[]; error: string | null; endpoint: string | null }> {
  let lastError: string | null = null;
  for (const endpoint of ["activity/search"]) {
    const events: MailEvent[] = [];
    let token: string | undefined;
    let ok = true;
    for (let page = 0; page < 20; page++) {
      const res = await fetch(`https://api.smtp2go.com/v3/${endpoint}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Smtp2go-Api-Key": apiKey, accept: "application/json" },
        body: JSON.stringify({
          start_date: isoNoMs(from),
          end_date: isoNoMs(to),
          search_subject: "Sąskaita",
          event_types: ["processed", "soft-bounced", "hard-bounced", "rejected", "spam", "delivered"],
          limit: 1000,
          ...(token ? { continue_token: token } : {}),
        }),
        signal: AbortSignal.timeout(30_000),
      }).catch((err: unknown) => err as Error);
      if (res instanceof Error) {
        lastError = `${endpoint}: ${res.message}`;
        ok = false;
        break;
      }
      const json = (await res.json().catch(() => null)) as { data?: Record<string, unknown> } | null;
      const data = json?.data ?? {};
      const list = Array.isArray(data.events) ? (data.events as unknown[]) : undefined;
      if (!res.ok || !list) {
        lastError = `${endpoint}: HTTP ${res.status} ${typeof data.error === "string" ? data.error : JSON.stringify(json ?? {}).slice(0, 300)}`;
        ok = false;
        break;
      }
      for (const raw of list) {
        const e = eventOf(raw);
        if (e) events.push(e);
      }
      token = typeof data.continue_token === "string" && data.continue_token ? data.continue_token : undefined;
      if (!token || list.length === 0) break;
    }
    if (ok) return { events, error: null, endpoint };
  }
  return { events: [], error: lastError, endpoint: null };
}

type InvoiceForDelivery = {
  id: string;
  sentAt: Date | null;
  sentTo: string | null;
  emailId: string | null;
  deliveryRecipients: Prisma.JsonValue;
  unit: { projectNumber: string | null; number: string };
};

/** The invoice's recipients and their status from the events, and the invoice's own status. */
export function deliveryOf(inv: InvoiceForDelivery, events: MailEvent[]) {
  const sentAt = inv.sentAt!.getTime();
  const subject = `Sąskaita ${inv.unit.projectNumber ?? inv.unit.number}`;
  const mine = events.filter(
    (e) =>
      (inv.emailId && e.emailId === inv.emailId) ||
      (e.subject === subject && e.at !== null && e.at.getTime() >= sentAt - 60_000 && e.at.getTime() <= sentAt + MATCH_MS)
  );
  const main = (inv.sentTo ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  const known = Array.isArray(inv.deliveryRecipients) ? (inv.deliveryRecipients as RecipientDelivery[]) : [];
  const byEmail = new Map<string, RecipientDelivery>();
  for (const r of known) byEmail.set(r.email.toLowerCase(), { ...r, email: r.email.toLowerCase() });
  for (const email of main) if (!byEmail.has(email)) byEmail.set(email, { email, bcc: false, status: "pending" });
  // Per recipient: a final event wins over a pending one, the latest among equals.
  const rank = (s: DeliveryStatus) => (FINAL.includes(s) ? 2 : s === "soft_bounce" ? 1 : 0);
  const best = new Map<string, MailEvent>();
  for (const e of mine) {
    if (!e.status) continue;
    const b = best.get(e.recipient);
    if (!b || rank(e.status) > rank(b.status!) || (rank(e.status) === rank(b.status!) && (e.at?.getTime() ?? 0) >= (b.at?.getTime() ?? 0))) best.set(e.recipient, e);
  }
  for (const [email, e] of best) {
    const r = byEmail.get(email) ?? { email, bcc: !main.includes(email), status: "pending" as DeliveryStatus };
    byEmail.set(email, { ...r, status: e.status!, detail: e.status === "delivered" ? null : e.detail, at: e.at?.toISOString() ?? null });
  }
  const recipients = [...byEmail.values()].sort((a, b) => Number(a.bcc) - Number(b.bcc));
  const mainOnes = recipients.filter((r) => !r.bcc);
  const status: DeliveryStatus = mainOnes.some((r) => r.status === "hard_bounce")
    ? "hard_bounce"
    : mainOnes.some((r) => r.status === "spam")
      ? "spam"
      : mainOnes.length > 0 && mainOnes.every((r) => r.status === "delivered")
        ? "delivered"
        : mainOnes.some((r) => r.status === "soft_bounce")
          ? "soft_bounce"
          : "pending";
  const failing = recipients.filter((r) => r.status !== "delivered" && r.status !== "pending");
  const detail = failing.length ? failing.map((r) => `${r.email}${r.bcc ? " (BCC)" : ""}: ${r.detail ?? r.status}`).join("; ") : null;
  return { status, detail, recipients, matched: mine.length };
}

/**
 * Brings the delivery of the sent, not yet settled invoices among `where` up
 * to date (at most every 2 minutes each, unless `force`). Errors are returned,
 * never thrown: the page shows what it has.
 */
export async function syncDelivery(where: Prisma.InvoiceWhereInput, opts: { force?: boolean; onEvents?: (key: string, r: Awaited<ReturnType<typeof fetchEvents>>) => void } = {}) {
  const now = new Date();
  const invoices = await prisma.invoice.findMany({
    where: {
      AND: [
        where,
        // The page follows the last two weeks; a forced check (delivery:check) any month.
        opts.force ? { sentAt: { not: null } } : { sentAt: { gte: new Date(now.getTime() - FOLLOW_DAYS * 86_400_000) } },
        { OR: [{ deliveryStatus: null }, { deliveryStatus: { in: ["pending", "soft_bounce"] } }] },
        ...(opts.force ? [] : [{ OR: [{ deliveryCheckedAt: null }, { deliveryCheckedAt: { lt: new Date(now.getTime() - 2 * 60_000) } }] }]),
      ],
    },
    select: {
      id: true,
      sentAt: true,
      sentTo: true,
      emailId: true,
      deliveryRecipients: true,
      unit: { select: { projectNumber: true, number: true } },
      company: { select: { senderEmail: true } },
    },
  });
  const groups = new Map<string, typeof invoices>();
  const noKey = new Map<string, number>();
  for (const inv of invoices) {
    const key = apiKeyFor(inv.company.senderEmail);
    if (!inv.sentAt) continue;
    if (!key) {
      const s = inv.company.senderEmail ?? "—";
      noKey.set(s, (noKey.get(s) ?? 0) + 1);
      continue;
    }
    groups.set(key, [...(groups.get(key) ?? []), inv]);
  }
  const errors: string[] = [...noKey].map(
    ([sender, n]) => `${sender}: nėra SMTP2GO API rakto pristatymui tikrinti (${n} sąsk.) — serverio .env: ${sender.toLowerCase() === (process.env.SMTP_ROMVISTA_FROM || "saskaitos@romvista.lt").toLowerCase() ? "SMTP_ROMVISTA_API_KEY" : "SMTP2GO_API_KEY"}`,
  );
  let updated = 0;
  for (const [key, list] of groups) {
    const from = new Date(Math.min(...list.map((i) => i.sentAt!.getTime())) - 5 * 60_000);
    const r = await fetchEvents(key, from, now);
    opts.onEvents?.(`…${key.slice(-4)}`, r);
    if (r.error) {
      errors.push(r.error);
      continue;
    }
    for (const inv of list) {
      const d = deliveryOf(inv, r.events);
      await prisma.invoice.update({
        where: { id: inv.id },
        data: { deliveryStatus: d.status, deliveryDetail: d.detail, deliveryRecipients: d.recipients, deliveryCheckedAt: now },
      });
      updated++;
    }
  }
  return { checked: invoices.length, updated, errors };
}

const g = globalThis as unknown as { __deliveryChecks?: Set<number> };
const planned = (g.__deliveryChecks ??= new Set());

/**
 * Follows fresh sends: every followed invoice is asked about 2, 10 and 60
 * minutes later, in one request per account for all of them (a bulk run of
 * 75 mails plans 3 checks, not 225). The server process keeps running.
 */
export function followDelivery() {
  const now = Date.now();
  for (const minutes of [2, 10, 60]) {
    // One check per minute slot: the sends of the same minute share it.
    const slot = Math.ceil((now + minutes * 60_000) / 60_000);
    if (planned.has(slot)) continue;
    planned.add(slot);
    const t = setTimeout(() => {
      planned.delete(slot);
      void syncDelivery({}, { force: true }).catch((err) => console.error("Delivery check failed", err));
    }, slot * 60_000 - now);
    t.unref?.();
  }
}
