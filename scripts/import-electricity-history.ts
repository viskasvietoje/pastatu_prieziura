/**
 * Imports the apartments' electricity meter readings (day T2 / night T4) from
 * the Fontanų electricity sheet („C 2021“, „D 2021“, „Komer 21“; see
 * parseElectricityHistorySheet): each month's „IKI“ becomes the month's reading.
 *
 *   npm run import:electricity-history -- --building "Fontanų Namai" \
 *     --sheet 14xl6XHyd0vg5MVcdOhG6juX_em8Ke3ThKoqglU3ZyDY [--tabs "C 2021,D 2021,Komer 21"] \
 *     [--from 2025-01] [--track] [--service "UAB E47"] [--name "Kirpykla=K-Kirpykla"] \
 *     [--unit C3-43] [--overwrite] [--apply]
 *
 * --track: the sheet's units get „Elektra sekama“, day/night when the sheet has
 * both zones, and the sheet's meter number („Skaitliuko nr.“) when theirs is empty.
 * --service: those units also get that company's „Elektra“ line (its invoices
 * then bill the electricity). --name: premises named by a word in the sheet.
 *
 * Without --apply nothing is written. Readings already in the app are kept (a
 * different value is listed) unless --overwrite. Months after the current one
 * are never imported. --unit prints that unit's months side by side.
 *
 * Auth: a Google service account the sheet is shared with. Key file path from
 * GOOGLE_APPLICATION_CREDENTIALS (default /app/secrets/google-service-account.json).
 */
import { readFileSync } from "node:fs";
import { GoogleAuth } from "google-auth-library";
import { PrismaClient } from "@prisma/client";
import { foldName, parseElectricityHistorySheet, type ElectricityHistoryRow, type ElectricityHistoryUnit } from "../src/lib/sheet-readings-parser";

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 ? process.argv[i + 1] : undefined;
};
const flag = (name: string) => process.argv.includes(`--${name}`);
const ym = (k: number) => `${Math.floor(k / 12)}-${String((k % 12) + 1).padStart(2, "0")}`;

async function readTab(sheetId: string, tab: string): Promise<string[][]> {
  const keyFile = process.env.GOOGLE_APPLICATION_CREDENTIALS ?? "/app/secrets/google-service-account.json";
  const auth = new GoogleAuth({
    credentials: JSON.parse(readFileSync(keyFile, "utf8")),
    scopes: ["https://www.googleapis.com/auth/spreadsheets.readonly"],
  });
  const client = await auth.getClient();
  const res = await client.request<{ values?: string[][] }>({
    url: `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}/values/${encodeURIComponent(`'${tab.replace(/'/g, "''")}'`)}?valueRenderOption=FORMATTED_VALUE`,
  });
  return res.data.values ?? [];
}

async function main() {
  const buildingName = arg("building");
  const sheetArg = arg("sheet");
  const sheetId = sheetArg ? (/\/d\/([\w-]+)/.exec(sheetArg)?.[1] ?? sheetArg.trim()) : undefined;
  const apply = flag("apply");
  const overwrite = flag("overwrite");
  const track = flag("track");
  const serviceCompany = arg("service");
  const fromM = /^(\d{4})-(\d{2})$/.exec(arg("from") ?? "2025-01");
  const tabs = (arg("tabs") ?? "C 2021,D 2021,Komer 21").split(",").map((t) => t.trim()).filter(Boolean);
  if (!buildingName || !sheetId || !fromM) {
    console.error('Naudojimas: --building "<objektas>" --sheet <spreadsheetId> [--tabs "C 2021,D 2021,Komer 21"] [--from 2025-01] [--track] [--service "UAB E47"] [--overwrite] [--apply]');
    process.exit(1);
  }
  const fromKey = Number(fromM[1]) * 12 + Number(fromM[2]) - 1;
  const now = new Date();
  const currentKey = now.getFullYear() * 12 + now.getMonth();

  const sheetUnits: Array<ElectricityHistoryUnit & { tab: string }> = [];
  const sheetRows: ElectricityHistoryRow[] = [];
  for (const tab of tabs) {
    const parsed = parseElectricityHistorySheet(await readTab(sheetId, tab));
    console.log(`Lapas „${tab}“: ${parsed.units.length} patalpos, ${parsed.periods.length} mėn. (${parsed.periods.at(-1) ?? "—"} … ${parsed.periods[0] ?? "—"})`);
    sheetUnits.push(...parsed.units.map((u) => ({ ...u, tab })));
    sheetRows.push(...parsed.readings);
  }

  const prisma = new PrismaClient();
  try {
    const buildings = await prisma.building.findMany({ where: { name: buildingName } });
    if (buildings.length !== 1) throw new Error(`Rasta ${buildings.length} objektų pavadinimu „${buildingName}“ — reikia lygiai vieno.`);
    const building = buildings[0];
    const units = await prisma.unit.findMany({
      where: { buildingId: building.id },
      select: {
        id: true,
        number: true,
        projectNumber: true,
        meterNumber: true,
        trackElectricity: true,
        electricityTwoZone: true,
        serviceLines: { select: { service: true } },
      },
    });
    const norm = (k: string) => k.normalize("NFD").replace(/\p{M}/gu, "").trim().toUpperCase().replace(/\s+/g, "-");
    const unitBy = new Map<string, (typeof units)[number]>();
    for (const u of units) for (const k of [u.projectNumber, u.number]) if (k) unitBy.set(norm(k), u);
    // --name "Kirpykla=K-Kirpykla": a premises named by a word in the sheet.
    for (const p of (arg("name") ?? "").split(",").map((x) => x.split("=").map((s) => s.trim()))) {
      if (p.length !== 2 || !p[0] || !p[1]) continue;
      const u = unitBy.get(norm(p[1]));
      if (!u) throw new Error(`--name: patalpa ${p[1]} nerasta.`);
      unitBy.set(foldName(p[0]), u);
    }
    const unitOf = (code: string) => unitBy.get(code) ?? unitBy.get(norm(code));

    const unknown = new Set<string>();
    const existing = new Map(
      (
        await prisma.meterReading.findMany({
          where: { unitId: { in: units.map((u) => u.id) } },
          select: { unitId: true, year: true, month: true, electricity: true, electricityNight: true, electricityLegacy: true },
        })
      ).map((e) => [`${e.unitId}|${e.year}|${e.month}`, e])
    );

    let created = 0;
    let filled = 0;
    let same = 0;
    const conflicts: string[] = [];
    const writes: { unitId: string; year: number; month: number; data: { electricity?: number; electricityNight?: number }; create: boolean }[] = [];
    let minKey = Infinity;
    let maxKey = -Infinity;
    for (const r of sheetRows) {
      const k = r.year * 12 + r.month - 1;
      if (k < fromKey || k > currentKey) continue;
      const u = unitOf(r.code);
      if (!u) {
        unknown.add(r.code);
        continue;
      }
      minKey = Math.min(minKey, k);
      maxKey = Math.max(maxKey, k);
      const e = existing.get(`${u.id}|${r.year}|${r.month}`);
      const data: { electricity?: number; electricityNight?: number; electricityLegacy?: boolean } = {};
      for (const [f, v] of [["electricity", r.day], ["electricityNight", r.night]] as const) {
        if (v === null) continue;
        // A legacy value is the month's kWh, not a reading: a reading replaces it.
        const old = f === "electricity" && e?.electricityLegacy ? null : (e?.[f] ?? null);
        if (old === null) data[f] = v;
        else if (old === v) same++;
        else {
          conflicts.push(`${u.projectNumber ?? u.number} ${ym(k)} ${f === "electricity" ? "dieninis" : "naktinis"}: sistemoje ${old}, lape ${v}`);
          if (overwrite) data[f] = v;
        }
      }
      if (data.electricity !== undefined) data.electricityLegacy = false;
      if (!Object.keys(data).length) continue;
      if (e) filled++;
      else created++;
      writes.push({ unitId: u.id, year: r.year, month: r.month, data, create: !e });
    }

    // The units' settings: tracked, day/night, the meter number, the company's „Elektra“ line.
    const settings: Array<{ id: string; label: string; data: Record<string, unknown>; what: string[] }> = [];
    const service = serviceCompany
      ? await prisma.companyService.findFirst({
          where: { service: "ELECTRICITY", company: { name: serviceCompany, OR: [{ buildingId: building.id }, { buildingId: null }] } },
        })
      : null;
    if (serviceCompany && !service) throw new Error(`--service: įmonės „${serviceCompany}“ paslaugos „Elektra“ nerasta.`);
    const addLine: Array<{ unitId: string }> = [];
    if (track || service) {
      const seen = new Set<string>();
      for (const s of sheetUnits) {
        const u = unitOf(s.code);
        if (!u || seen.has(u.id)) continue;
        seen.add(u.id);
        const data: Record<string, unknown> = {};
        const what: string[] = [];
        if (track) {
          if (!u.trackElectricity) {
            data.trackElectricity = true;
            what.push("elektra sekama");
          }
          if (s.twoZone && !u.electricityTwoZone) {
            data.electricityTwoZone = true;
            what.push("dieninis/naktinis");
          }
          if (s.meter && !u.meterNumber) {
            data.meterNumber = s.meter;
            what.push(`skaitliukas ${s.meter}`);
          }
        }
        if (service && !u.serviceLines.some((l) => l.service === "ELECTRICITY")) {
          addLine.push({ unitId: u.id });
          what.push(`„${service.name}“ eilutė (${serviceCompany})`);
        }
        if (what.length) settings.push({ id: u.id, label: u.projectNumber ?? u.number, data, what });
      }
    }

    for (const one of (arg("unit") ?? "").split(",").map((x) => x.trim()).filter(Boolean)) {
      const u = unitOf(one);
      const s = sheetUnits.filter((x) => unitOf(x.code)?.id === u?.id || norm(x.code) === norm(one));
      console.log(`\n${one}: ${u ? "sistemoje yra" : "SISTEMOJE NERASTAS"}; lape: ${s.map((x) => `„${x.tab}“ eil. ${x.row} (${x.label}, ${x.meter ?? "be skaitliuko"}${x.twoZone ? ", T2+T4" : ""})`).join("; ") || "nerasta"}`);
      const mine = sheetRows.filter((r) => unitOf(r.code)?.id === u?.id).sort((a, b) => a.year * 12 + a.month - (b.year * 12 + b.month));
      if (mine.length) console.log("  mėnuo     | lape diena / naktis | sistemoje diena / naktis");
      for (const r of mine) {
        const e = u ? existing.get(`${u.id}|${r.year}|${r.month}`) : undefined;
        console.log(
          `  ${ym(r.year * 12 + r.month - 1)}   | ${String(r.day ?? "—").padStart(8)} / ${String(r.night ?? "—").padEnd(8)} | ${String(e?.electricity ?? "—").padStart(8)}${e?.electricityLegacy ? " (kWh)" : ""} / ${e?.electricityNight ?? "—"}`
        );
      }
    }

    console.log(`\nPatalpų lape: ${sheetUnits.length}, laikotarpis ${Number.isFinite(minKey) ? `${ym(minKey)} – ${ym(maxKey)}` : "—"}`);
    console.log(`Nauji mėnesio įrašai: ${created}, papildyti esami: ${filled}, jau tokie pat: ${same} reikšmių`);
    if (unknown.size) console.log(`Nerasti objekte (${unknown.size}): ${[...unknown].sort().join(", ")}`);
    if (settings.length) {
      console.log(`Patalpų nustatymai (${settings.length}):`);
      for (const s of settings) console.log(`  ${s.label}: ${s.what.join(", ")}`);
    }
    if (conflicts.length) {
      console.log(`Skiriasi nuo įvestų sistemoje (${conflicts.length})${overwrite ? " — perrašoma" : " — paliekama kaip sistemoje (perrašyti: --overwrite)"}:`);
      for (const c of conflicts.slice(0, 40)) console.log(`  ${c}`);
      if (conflicts.length > 40) console.log(`  … ir dar ${conflicts.length - 40}`);
    }
    if (!apply) {
      console.log("\nNieko neįrašyta (bandomasis paleidimas). Įrašyti: pridėkite --apply.");
      return;
    }
    await prisma.$transaction([
      ...writes.map((w) =>
        w.create
          ? prisma.meterReading.create({ data: { unitId: w.unitId, year: w.year, month: w.month, ...w.data, status: "SUBMITTED", submittedAt: new Date() } })
          : prisma.meterReading.update({ where: { unitId_year_month: { unitId: w.unitId, year: w.year, month: w.month } }, data: w.data })
      ),
      ...settings.filter((s) => Object.keys(s.data).length).map((s) => prisma.unit.update({ where: { id: s.id }, data: s.data })),
      ...addLine.map((a) =>
        prisma.unitServiceLine.create({
          data: { unitId: a.unitId, service: "ELECTRICITY", name: service!.name, unitLabel: service!.unitLabel, kind: "COMMON", sortOrder: service!.sortOrder },
        })
      ),
    ]);
    await prisma.auditLog.create({
      data: {
        organizationId: building.organizationId,
        actorName: "Importo skriptas",
        action: "import.electricity",
        entityType: "building",
        entityId: building.id,
        summary:
          `Elektros rodmenys iš „${tabs.join(", ")}“ į „${building.name}“: naujų ${created}, papildyta ${filled}` +
          `${Number.isFinite(minKey) ? `, ${ym(minKey)} – ${ym(maxKey)}` : ""}${settings.length ? `; nustatymai ${settings.length} patalpoms` : ""}`,
        details: { sheetId, tabs, created, filled, conflicts: conflicts.length, overwrite, settings: settings.map((s) => `${s.label}: ${s.what.join(", ")}`) },
      },
    });
    console.log(`\nĮrašyta rodmenų: ${writes.length}, patalpų nustatymų: ${settings.length}.`);
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((e) => {
  console.error(e instanceof Error ? e.message : e);
  process.exit(1);
});
