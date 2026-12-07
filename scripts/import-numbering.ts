/**
 * Carries invoice numbering over from the komunalinių sąskaitų sistema: per
 * series (MNK, KMN, ROM…) the last number of an invoice that was actually
 * sent there, so numbering here goes on from it (InvoiceSeriesStart —
 * Sąskaitos → „Numeracija“ shows and edits the same value).
 *
 *   npm run import:numbering -- --legacy-db /app/import/app.db           (shows what it would set)
 *   npm run import:numbering -- --legacy-db /app/import/app.db --apply
 *
 * Numbers given out there but never sent (drafts of the current month) are
 * shown, not used. A value set here never lowers one already set by hand.
 */
import { DatabaseSync } from "node:sqlite";
import { PrismaClient } from "@prisma/client";

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const SENT = new Set(["ISSIUSTA", "APMOKETA", "DALINAI_APMOKETA"]);

function parseNumber(raw: string): { series: string; number: number } | null {
  const m = /^\s*([A-ZĄČĘĖĮŠŲŪŽ0-9]*?[A-ZĄČĘĖĮŠŲŪŽ])[\s-]*(\d+)\s*$/i.exec(raw);
  return m ? { series: m[1].toUpperCase(), number: Number(m[2]) } : null;
}
const monthOf = (v: unknown) => {
  const n = typeof v === "number" || typeof v === "bigint" ? Number(v) : /^\d+$/.test(String(v)) ? Number(v) : NaN;
  const d = Number.isFinite(n) ? new Date(n) : new Date(String(v));
  const s = new Date(d.getTime() + 12 * 3600 * 1000);
  return `${s.getUTCFullYear()}-${String(s.getUTCMonth() + 1).padStart(2, "0")}`;
};

async function main() {
  const path = arg("legacy-db");
  if (!path) {
    console.error("Naudojimas: --legacy-db <app.db> [--apply]");
    process.exit(1);
  }
  const apply = process.argv.includes("--apply");
  const db = new DatabaseSync(path, { readOnly: true });
  const rows = db
    .prepare(`SELECT i.number, i.status, i.sentAt, i.period, p.name AS project FROM "Invoice" i JOIN "Project" p ON p.id = i.projectId`)
    .all() as Array<{ number: string; status: string; sentAt: unknown; period: unknown; project: string }>;
  db.close();

  type Seen = { project: string; sent: number | null; sentMonth: string | null; any: number; anyMonth: string };
  const bySeries = new Map<string, Seen>();
  for (const r of rows) {
    const n = parseNumber(String(r.number));
    if (!n) continue;
    const s = bySeries.get(n.series) ?? { project: r.project, sent: null, sentMonth: null, any: 0, anyMonth: "" };
    const month = monthOf(r.period);
    if (n.number > s.any) Object.assign(s, { any: n.number, anyMonth: month });
    const sent = r.sentAt !== null && r.sentAt !== undefined ? true : SENT.has(String(r.status));
    if (sent && n.number > (s.sent ?? 0)) Object.assign(s, { sent: n.number, sentMonth: month });
    bySeries.set(n.series, s);
  }

  const prisma = new PrismaClient();
  try {
    const companies = await prisma.company.findMany({
      select: { id: true, name: true, building: { select: { name: true } }, seriesRented: true, seriesSold: true, rentSeriesNoVat: true, rentSeriesVat: true, seriesStarts: true },
    });
    console.log("Senoje sistemoje:");
    for (const [series, s] of [...bySeries].sort()) {
      console.log(
        `  ${series.padEnd(7)} ${s.project.padEnd(22)} paskutinė išsiųsta ${s.sent ?? "—"}${s.sentMonth ? ` (${s.sentMonth})` : ""}; didžiausia ${s.any} (${s.anyMonth})`
      );
    }
    console.log("");
    let changes = 0;
    for (const c of companies) {
      const names = new Set([c.seriesRented, c.seriesSold, c.rentSeriesNoVat, c.rentSeriesVat].filter((x): x is string => !!x));
      for (const series of names) {
        const legacy = bySeries.get(series);
        const now = c.seriesStarts.find((x) => x.series === series)?.lastNumber ?? null;
        const written = (await prisma.invoice.aggregate({ where: { companyId: c.id, series }, _max: { number: true } }))._max.number;
        const target = legacy?.sent ?? null;
        const next = Math.max(written ?? 0, now ?? 0, target ?? 0) + 1;
        const set = target !== null && (now === null || target > now);
        console.log(
          `${c.name}${c.building ? ` (${c.building.name})` : ""} ${series}: čia įrašyta ${written ?? "—"}, nustatyta ${now ?? "—"}, senoje išsiųsta ${target ?? "—"} → kita ${series} - ${next}${set ? (apply ? "  [nustatyta]" : "  [būtų nustatyta]") : ""}`
        );
        if (set && apply) {
          await prisma.invoiceSeriesStart.upsert({
            where: { companyId_series: { companyId: c.id, series } },
            update: { lastNumber: target!, updatedByName: "import:numbering" },
            create: { companyId: c.id, series, lastNumber: target!, updatedByName: "import:numbering" },
          });
        }
        if (set) changes++;
      }
    }
    console.log(apply ? `\nNustatyta: ${changes}.` : `\nNieko neįrašyta — paleiskite su --apply (${changes} pakeit.).`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
