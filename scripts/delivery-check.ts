/**
 * Asks SMTP2GO whether a month's invoice mails were delivered and stores it,
 * as the Sąskaitos page does, printing what came back:
 *
 *   npm run delivery:check -- --building "Monopolio Namai" --month 2026-11 [--raw]
 *
 * --month is the invoices' period (October's invoices, sent in November: 2026-10).
 * Any month can be checked, as far back as SMTP2GO keeps the activity.
 *
 * --raw prints the first SMTP2GO events as they came (to check the fields).
 */
import { prisma } from "../src/lib/prisma";
import { syncDelivery } from "../src/lib/invoicing/delivery";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 ? process.argv[i + 1] : undefined;
}

async function main() {
  const buildingName = arg("building");
  const m = /^(\d{4})-(\d{2})$/.exec(arg("month") ?? "");
  if (!buildingName || !m) throw new Error('Naudojimas: npm run delivery:check -- --building "Monopolio Namai" --month 2026-11 [--raw]');
  const building = await prisma.building.findFirst({ where: { name: buildingName } });
  if (!building) throw new Error(`Objektas „${buildingName}“ nerastas.`);
  const year = Number(m[1]);
  const month = Number(m[2]);
  const where = { buildingId: building.id, year, month, sentAt: { not: null } };
  // Asked again from scratch (also the ones already settled).
  await prisma.invoice.updateMany({ where, data: { deliveryStatus: "pending", deliveryCheckedAt: null } });
  const r = await syncDelivery(where, {
    force: true,
    onEvents: (key, res) => {
      console.log(`SMTP2GO paskyra (raktas ${key}): ${res.error ? `KLAIDA — ${res.error}` : `įvykių ${res.events.length}`}`);
      if (process.argv.includes("--raw")) for (const e of res.events.slice(0, 5)) console.log(JSON.stringify(e.raw));
    },
  });
  console.log(`Patikrinta sąskaitų: ${r.checked}, atnaujinta: ${r.updated}${r.errors.length ? `, klaidos: ${r.errors.join(" | ")}` : ""}`);
  const rows = await prisma.invoice.findMany({
    where,
    select: { deliveryStatus: true, deliveryDetail: true, deliveryRecipients: true, company: { select: { name: true } }, unit: { select: { projectNumber: true, number: true } } },
  });
  const count = new Map<string, number>();
  for (const i of rows) count.set(`${i.company.name}: ${i.deliveryStatus ?? "—"}`, (count.get(`${i.company.name}: ${i.deliveryStatus ?? "—"}`) ?? 0) + 1);
  for (const [k, n] of [...count].sort()) console.log(`  ${k} — ${n}`);
  const natural = (a: string, b: string) => a.localeCompare(b, "lt", { numeric: true });
  for (const i of rows.sort((a, b) => natural(a.unit.projectNumber ?? a.unit.number, b.unit.projectNumber ?? b.unit.number))) {
    const rec = Array.isArray(i.deliveryRecipients) ? (i.deliveryRecipients as Array<{ email: string; bcc: boolean; status: string }>) : [];
    const bad = i.deliveryStatus !== "delivered" || rec.some((x) => x.status !== "delivered");
    if (bad) console.log(`  ${i.unit.projectNumber ?? i.unit.number}: ${i.deliveryStatus} — ${rec.map((x) => `${x.bcc ? "BCC " : ""}${x.email} ${x.status}`).join(", ")}${i.deliveryDetail ? ` (${i.deliveryDetail})` : ""}`);
  }
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
