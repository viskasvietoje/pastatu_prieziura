import nodemailer from "nodemailer";

/**
 * Sends an invoice e-mail. Two ways, as in the old system:
 *  - a sender with its own SMTP login (SMTP_HOST/SMTP_PORT + SMTP_ROMVISTA_USER/
 *    SMTP_ROMVISTA_PASSWORD for SMTP_ROMVISTA_FROM, default saskaitos@romvista.lt):
 *    straight SMTP — its domain is verified on that SMTP2GO account, not the API one;
 *  - everyone else: the SMTP2GO REST API (SMTP2GO_API_KEY). The sender must be verified there.
 */
export type MailAttachment = { filename: string; mimetype: string; content: Buffer; cid?: string };

type SmtpLogin = { host: string; port: number; user: string; password: string };

/** Senders that go out by their own SMTP login (never through the API). */
const smtpAccounts = () => [
  {
    from: process.env.SMTP_ROMVISTA_FROM || "saskaitos@romvista.lt",
    user: process.env.SMTP_ROMVISTA_USER,
    password: process.env.SMTP_ROMVISTA_PASSWORD,
    // That SMTP2GO account's API key: only to read the delivery of its mail.
    apiKey: process.env.SMTP_ROMVISTA_API_KEY,
  },
];
const accountOf = (sender: string | null | undefined) =>
  sender ? smtpAccounts().find((a) => a.from.toLowerCase() === sender.toLowerCase()) : undefined;

/** The SMTP login of a sender, if it has one. */
function smtpLoginFor(sender: string | null | undefined): SmtpLogin | null {
  const host = process.env.SMTP_HOST;
  const port = Number(process.env.SMTP_PORT);
  const a = accountOf(sender);
  return a?.user && a.password && host && port ? { host, port, user: a.user, password: a.password } : null;
}

/** The SMTP2GO API key of the account the sender's mail goes out through (to read its delivery). */
export function apiKeyFor(sender: string | null | undefined): string | null {
  const a = accountOf(sender);
  return (a ? a.apiKey : process.env.SMTP2GO_API_KEY) || null;
}

/** Whether mail from this sender (or, without one, through the API) can go out. */
export const emailConfigured = (sender?: string | null) =>
  accountOf(sender) ? smtpLoginFor(sender) !== null : Boolean(process.env.SMTP2GO_API_KEY);

/** What is missing to send from this sender — for the error message. */
export const emailSetupHint = (sender?: string | null) =>
  accountOf(sender)
    ? "serverio .env trūksta SMTP_HOST / SMTP_PORT / SMTP_ROMVISTA_USER / SMTP_ROMVISTA_PASSWORD"
    : "serverio .env trūksta SMTP2GO_API_KEY";

export async function sendMail(p: {
  sender: string;
  to: string[];
  bcc: string[];
  subject: string;
  html: string;
  text: string;
  attachments: MailAttachment[];
}): Promise<{ emailId: string | null }> {
  if (p.to.length === 0) throw new Error("Nenurodytas gavėjo el. paštas.");
  const smtp = smtpLoginFor(p.sender);
  if (smtp) {
    const transport = nodemailer.createTransport({
      host: smtp.host,
      port: smtp.port,
      secure: smtp.port === 465,
      auth: { user: smtp.user, pass: smtp.password },
    });
    try {
      const info = await transport.sendMail({
        from: p.sender,
        to: p.to,
        bcc: p.bcc.length ? p.bcc : undefined,
        subject: p.subject,
        html: p.html,
        text: p.text,
        attachments: p.attachments.map((a) => ({ filename: a.filename, content: a.content, contentType: a.mimetype, cid: a.cid })),
      });
      // SMTP2GO answers „250 OK id=1abcDe-…“.
      return { emailId: /\bid=([\w.-]+)/.exec(String(info.response ?? ""))?.[1] ?? null };
    } catch (err) {
      throw new Error(`SMTP: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      transport.close();
    }
  }
  if (accountOf(p.sender)) throw new Error(`${p.sender}: ${emailSetupHint(p.sender)}.`);
  const apiKey = process.env.SMTP2GO_API_KEY;
  if (!apiKey) throw new Error("SMTP2GO_API_KEY nenustatytas serverio .env faile.");
  // Inline images go in "inlines", where the file name is the cid.
  const inline = p.attachments.filter((a) => a.cid);
  const files = p.attachments.filter((a) => !a.cid);
  const res = await fetch("https://api.smtp2go.com/v3/email/send", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      api_key: apiKey,
      sender: p.sender,
      to: p.to,
      bcc: p.bcc.length ? p.bcc : undefined,
      subject: p.subject,
      html_body: p.html,
      text_body: p.text,
      attachments: files.length
        ? files.map((a) => ({ filename: a.filename, fileblob: a.content.toString("base64"), mimetype: a.mimetype }))
        : undefined,
      inlines: inline.length
        ? inline.map((a) => ({ filename: a.cid, fileblob: a.content.toString("base64"), mimetype: a.mimetype }))
        : undefined,
    }),
    signal: AbortSignal.timeout(60_000),
  });
  const json = (await res.json().catch(() => null)) as { data?: { succeeded?: number; failed?: number; failures?: string[]; error?: string; email_id?: string } } | null;
  if (!res.ok || !json || (json.data?.failed ?? 0) > 0 || (json.data?.succeeded ?? 0) === 0) {
    const why = json?.data?.error ?? json?.data?.failures?.join("; ") ?? JSON.stringify(json ?? {}).slice(0, 200);
    throw new Error(`SMTP2GO: HTTP ${res.status} — ${why}`);
  }
  return { emailId: json.data?.email_id ?? null };
}
