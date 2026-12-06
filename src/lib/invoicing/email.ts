/**
 * Sends an invoice through the SMTP2GO REST API (SMTP2GO_API_KEY), as the old
 * system did for Monopolio namai. The sender must be verified in SMTP2GO.
 */
export type MailAttachment = { filename: string; mimetype: string; content: Buffer; cid?: string };

export const emailConfigured = () => Boolean(process.env.SMTP2GO_API_KEY);

export async function sendMail(p: {
  sender: string;
  to: string[];
  bcc: string[];
  subject: string;
  html: string;
  text: string;
  attachments: MailAttachment[];
}): Promise<void> {
  const apiKey = process.env.SMTP2GO_API_KEY;
  if (!apiKey) throw new Error("SMTP2GO_API_KEY nenustatytas serverio .env faile.");
  if (p.to.length === 0) throw new Error("Nenurodytas gavėjo el. paštas.");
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
  const json = (await res.json().catch(() => null)) as { data?: { succeeded?: number; failed?: number; failures?: string[]; error?: string } } | null;
  if (!res.ok || !json || (json.data?.failed ?? 0) > 0 || (json.data?.succeeded ?? 0) === 0) {
    const why = json?.data?.error ?? json?.data?.failures?.join("; ") ?? JSON.stringify(json ?? {}).slice(0, 200);
    throw new Error(`SMTP2GO: HTTP ${res.status} — ${why}`);
  }
}
