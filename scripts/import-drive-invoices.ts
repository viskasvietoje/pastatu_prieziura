/**
 * Adds invoice numbers (and issue dates, PDF links) to imported invoices from
 * the old invoice PDFs in Google Drive.
 *
 *   npm run import:drive-invoices -- --building "Monopolio Namai" \
 *     --folder <Drive folder ID or link> [--company "UAB Romvista"] [--inspect] [--apply]
 *
 * Only the given company's invoices are matched (default „UAB Ka29“).
 *
 * Every PDF under the folder (any depth) is read: apartment code and service
 * period from the file name ("SF KMN A0-01 26.10.pdf"), number, issue date and
 * "Bendra suma" from its text. It is matched to this system's invoice of that
 * apartment and month. Without --apply nothing is written.
 *
 * Run it again after import:billing — that import recreates sheet invoices.
 * The Drive folder must be shared with the service account (read access).
 */
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { GoogleAuth } from "google-auth-library";
import { PrismaClient } from "@prisma/client";
import { parseInvoiceFileName, parseInvoiceText } from "../src/lib/billing-import/invoice-pdf";

const run = promisify(execFile);
const DRIVE = "https://www.googleapis.com/drive/v3/files";
const ALL_DRIVES = "supportsAllDrives=true&includeItemsFromAllDrives=true";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 ? process.argv[i + 1] : undefined;
}
const flag = (name: string) => process.argv.includes(`--${name}`);
const eur = (milli: number) => (milli / 1000).toFixed(2);
const cents = (milli: number) => Math.round(milli / 10) * 10;
const ym = (y: number, m: number) => `${y}-${String(m).padStart(2, "0")}`;

type DriveFile = { id: string; name: string; mimeType: string; path: string };

async function main() {
  const buildingName = arg("building");
  const folderArg = arg("folder");
  const folderId = folderArg ? (/folders\/([\w-]+)/.exec(folderArg)?.[1] ?? /id=([\w-]+)/.exec(folderArg)?.[1] ?? folderArg.trim()) : null;
  const apply = flag("apply");
  const inspect = flag("inspect");
  if (!buildingName || !folderId) {
    console.error('Naudojimas: --building "<objektas>" --folder <Drive aplanko ID arba nuoroda> [--inspect] [--apply]');
    process.exit(1);
  }

  const keyFile = process.env.GOOGLE_APPLICATION_CREDENTIALS ?? "/app/secrets/google-service-account.json";
  const auth = new GoogleAuth({
    credentials: JSON.parse(readFileSync(keyFile, "utf8")),
    scopes: ["https://www.googleapis.com/auth/drive.readonly"],
  });
  const client = await auth.getClient();

  // ---------- list every PDF under the folder ----------
  const files: DriveFile[] = [];
  const queue: Array<{ id: string; path: string }> = [{ id: folderId, path: "" }];
  while (queue.length > 0) {
    const folder = queue.shift()!;
    let pageToken: string | undefined;
    do {
      const q = encodeURIComponent(`'${folder.id}' in parents and trashed=false`);
      const res = await client.request<{ files: Omit<DriveFile, "path">[]; nextPageToken?: string }>({
        url: `${DRIVE}?q=${q}&fields=nextPageToken,files(id,name,mimeType)&pageSize=1000&${ALL_DRIVES}${pageToken ? `&pageToken=${pageToken}` : ""}`,
      });
      for (const f of res.data.files) {
        const path = folder.path ? `${folder.path}/${f.name}` : f.name;
        if (f.mimeType === "application/vnd.google-apps.folder") queue.push({ id: f.id, path });
        else if (f.mimeType === "application/pdf" || /\.pdf$/i.test(f.name)) files.push({ ...f, path });
      }
      pageToken = res.data.nextPageToken;
    } while (pageToken);
  }
  console.log(`Rasta PDF failų: ${files.length}`);
  if (files.length === 0) {
    console.log("Patikrinkite, ar aplankas pasidalintas su service account (bent „Viewer“).");
    return;
  }

  const dir = await mkdtemp(join(tmpdir(), "sf-"));
  const readText = async (f: DriveFile) => {
    const res = await client.request<ArrayBuffer>({ url: `${DRIVE}/${f.id}?alt=media&${ALL_DRIVES}`, responseType: "arraybuffer" });
    const path = join(dir, `${f.id}.pdf`);
    await writeFile(path, Buffer.from(res.data));
    const { stdout } = await run("pdftotext", ["-layout", "-enc", "UTF-8", path, "-"], { maxBuffer: 10 * 1024 * 1024 });
    await rm(path, { force: true });
    return stdout;
  };

  try {
    if (inspect) {
      for (const f of files.slice(0, 4)) {
        const text = await readText(f);
        const info = { ...parseInvoiceFileName(f.name), ...parseInvoiceText(text) };
        console.log(`\n== ${f.path}`);
        console.log(JSON.stringify(info));
        console.log(text.split("\n").filter((l) => l.trim()).slice(0, 40).join("\n"));
      }
      return;
    }

    // ---------- read all PDFs (a few at a time) ----------
    const infos: Array<{ file: DriveFile } & ReturnType<typeof parseInvoiceFileName> & ReturnType<typeof parseInvoiceText>> = [];
    const failed: string[] = [];
    let next = 0;
    await Promise.all(
      Array.from({ length: 6 }, async () => {
        while (next < files.length) {
          const f = files[next++];
          try {
            const text = await readText(f);
            infos.push({ file: f, ...parseInvoiceFileName(f.name), ...parseInvoiceText(text) });
          } catch (err) {
            failed.push(`${f.path}: ${(err as Error).message}`);
          }
          if ((infos.length + failed.length) % 100 === 0) console.log(`  perskaityta ${infos.length + failed.length}/${files.length}`);
        }
      })
    );

    const prisma = new PrismaClient();
    try {
      const buildings = await prisma.building.findMany({ where: { name: buildingName } });
      if (buildings.length !== 1) {
        console.error(`Rasta ${buildings.length} objektų pavadinimu „${buildingName}“ — reikia lygiai vieno.`);
        process.exit(1);
      }
      const building = buildings[0];
      const companyName = arg("company") ?? "UAB Ka29";
      const company = await prisma.company.findFirst({
      where: { organizationId: building.organizationId, name: companyName, OR: [{ buildingId: null }, { buildingId: building.id }] },
      orderBy: { buildingId: { sort: "asc", nulls: "last" } },
    });
      if (!company) {
        console.error(`Įmonės „${companyName}“ nėra.`);
        process.exit(1);
      }
      const units = await prisma.unit.findMany({ where: { buildingId: building.id }, select: { id: true, projectNumber: true } });
      const unitByCode = new Map(units.map((u) => [(u.projectNumber ?? "").toUpperCase(), u.id]));
      const invoices = await prisma.invoice.findMany({
        where: { buildingId: building.id, companyId: company.id },
        select: { id: true, unitId: true, year: true, month: true, series: true, number: true, grandTotalMilli: true, pdfKey: true, source: true, numberManual: true },
      });
      const byCell = new Map<string, typeof invoices>();
      for (const i of invoices) {
        const k = `${i.unitId}|${i.year}|${i.month}`;
        byCell.set(k, [...(byCell.get(k) ?? []), i]);
      }
      // Numbers, dates and links on sheet invoices come only from Drive, so they
      // are worked out afresh each run (an earlier run may have matched wrongly).
      // Old-app invoices and numbers set by hand stay as they are; only the PDF link is set.
      const isSheet = (i: (typeof invoices)[number]) => i.source === "SHEETS" && !i.numberManual;
      const takenNumbers = new Map(
        invoices.filter((i) => !isSheet(i) && i.series && i.number !== null).map((i) => [`${i.series}-${i.number}`, i.id])
      );

      type Data = { series?: string | null; number?: number | null; issueDate?: Date | null; dueDate?: Date | null; pdfKey: string | null };
      const updates = new Map<string, Data>();
      const problems: string[] = [];
      let alreadyNumbered = 0;
      let numbered = 0;
      const several: string[] = [];
      const deferred: Array<{ info: (typeof infos)[number]; unitId: string; year: number; month: number; where: string }> = [];
      const free = (unitId: string, year: number, month: number) =>
        (byCell.get(`${unitId}|${year}|${month}`) ?? []).filter((c) => !updates.get(c.id)?.pdfKey);
      type Info = (typeof infos)[number];
      const assign = (info: Info, candidates: typeof invoices, year: number, month: number, where: string) => {
        const inv =
          candidates.find((c) => info.grandTotalMilli !== null && cents(c.grandTotalMilli) === cents(info.grandTotalMilli)) ??
          candidates[0];
        if (info.grandTotalMilli !== null && cents(inv.grandTotalMilli) !== cents(info.grandTotalMilli)) {
          problems.push(
            `${where}: ${info.code} ${ym(year, month)} — PDF suma ${eur(info.grandTotalMilli)} €, sistemoje ${eur(inv.grandTotalMilli)} €`
          );
        }
        const pdfKey = `drive:${info.file.id}`;
        if (!isSheet(inv)) {
          alreadyNumbered++;
          if (inv.series && inv.number !== null && info.number !== null && `${info.series}-${info.number}` !== `${inv.series}-${inv.number}`) {
            problems.push(`${where}: PDF numeris ${info.series}-${info.number}, sistemoje ${inv.series}-${inv.number}`);
          }
          updates.set(inv.id, { pdfKey });
          return;
        }
        if (!info.series || info.number === null) {
          problems.push(`${where}: PDF tekste numerio nerasta`);
          updates.set(inv.id, { series: null, number: null, issueDate: null, dueDate: null, pdfKey });
          return;
        }
        const key = `${info.series}-${info.number}`;
        if (takenNumbers.has(key) && takenNumbers.get(key) !== inv.id) {
          // The old PDFs sometimes repeat a number; keep the link, leave the number off.
          const other = invoices.find((i) => i.id === takenNumbers.get(key));
          const otherCode = other ? units.find((u) => u.id === other.unitId)?.projectNumber : null;
          problems.push(
            `${where}: numeris ${key} jau yra ${other ? `${otherCode ?? "?"} ${ym(other.year, other.month)}` : "kitos"} sąskaitos — PDF prisegamas be numerio`
          );
          updates.set(inv.id, { series: null, number: null, issueDate: info.issueDate ? new Date(`${info.issueDate}T00:00:00Z`) : null, dueDate: info.dueDate ? new Date(`${info.dueDate}T00:00:00Z`) : null, pdfKey });
          return;
        }
        takenNumbers.set(key, inv.id);
        numbered++;
        updates.set(inv.id, {
          series: info.series,
          number: info.number,
          issueDate: info.issueDate ? new Date(`${info.issueDate}T00:00:00Z`) : null,
          dueDate: info.dueDate ? new Date(`${info.dueDate}T00:00:00Z`) : null,
          pdfKey,
        });
      };

      for (const info of infos.sort((a, b) => a.file.path.localeCompare(b.file.path))) {
        const where = info.file.path;
        // The text ("Už 2026 m. spalio mėn.") is the service month; the file name
        // is a fallback only.
        // A service month after the issue date is a typo in the text ("Už 2026 m.
        // spalio" on an invoice issued in February): then the file name wins.
        const issueKey = info.issueDate ? Number(info.issueDate.slice(0, 4)) * 12 + Number(info.issueDate.slice(5, 7)) : null;
        const textOk =
          info.periodYear !== null &&
          info.periodMonth !== null &&
          (issueKey === null || info.periodYear * 12 + info.periodMonth <= issueKey);
        const year = textOk ? info.periodYear : info.year;
        const month = textOk ? info.periodMonth : info.month;
        const unitId = info.code ? unitByCode.get(info.code) : undefined;
        if (!info.code || !unitId) {
          problems.push(`${where}: buto kodas ${info.code ?? "neatpažintas"}${info.code ? " — tokios patalpos nėra" : ""}`);
          continue;
        }
        if (!year || !month) {
          problems.push(`${where}: neatpažintas laikotarpis`);
          continue;
        }
        if (info.year && info.month && (info.year !== year || info.month !== month) && !info.periodFromMonth) {
          problems.push(`${where}: failo pavadinime ${ym(info.year, info.month)}, tekste ${ym(year, month)} — imama iš teksto`);
        } else if (!textOk && info.periodYear && info.periodMonth) {
          problems.push(`${where}: tekste ${ym(info.periodYear, info.periodMonth)} (vėliau nei išrašyta ${info.issueDate}) — imama iš failo pavadinimo`);
        }
        if (info.periodFromYear && info.periodFromMonth) {
          several.push(`${info.code} ${ym(info.periodFromYear, info.periodFromMonth)}–${ym(year, month)} (išrašyta ${info.issueDate ?? "?"})`);
        }
        const candidates = free(unitId, year, month);
        if (candidates.length === 0) {
          deferred.push({ info, unitId, year, month, where });
          continue;
        }
        assign(info, candidates, year, month, where);
      }

      // Second pass: a PDF whose service month has no invoice (or one already
      // taken) goes to the invoice issued in the same month — accounting goes by
      // the issue date, e.g. one invoice for January–February issued in March.
      let byIssue = 0;
      for (const { info, unitId, year, month, where } of deferred) {
        const issueKey = info.issueDate ? Number(info.issueDate.slice(0, 4)) * 12 + Number(info.issueDate.slice(5, 7)) - 1 : null;
        const iy = issueKey !== null ? Math.floor((issueKey - 1) / 12) : null;
        const im = issueKey !== null ? ((issueKey - 1) % 12) + 1 : null;
        const alt = iy && im && (iy !== year || im !== month) ? free(unitId, iy, im) : [];
        if (iy && im && alt.length) {
          problems.push(`${where}: ${info.code} už ${ym(year, month)} laisvos sąskaitos nėra — priskirta pagal išrašymo datą ${info.issueDate} (${ym(iy, im)})`);
          byIssue++;
          assign(info, alt, iy, im, where);
          continue;
        }
        const any = byCell.get(`${unitId}|${year}|${month}`);
        problems.push(`${where}: ${info.code} ${ym(year, month)} — ${any ? "ta sąskaita jau turi kitą PDF (dublikatas?)" : "sistemoje sąskaitos nėra"}`);
      }
      // A PDF already moved to Backblaze B2 stays there while the invoice keeps its number.
      for (const i of invoices) {
        const u = updates.get(i.id);
        if (!u || !i.pdfKey?.startsWith("b2:") || !u.pdfKey) continue;
        const sameNumber = u.number === undefined || (u.series === i.series && u.number === i.number);
        if (sameNumber) u.pdfKey = i.pdfKey;
      }
      // Sheet invoices no PDF matched this time lose what an earlier run gave them.
      let cleared = 0;
      for (const i of invoices) {
        if (updates.has(i.id)) continue;
        if (isSheet(i) && (i.number !== null || i.pdfKey)) {
          updates.set(i.id, { series: null, number: null, issueDate: null, dueDate: null, pdfKey: null });
          cleared++;
        } else if (!isSheet(i) && i.pdfKey?.startsWith("drive:")) {
          updates.set(i.id, { pdfKey: null });
        }
      }

      const withoutFile = invoices.filter((i) => (isSheet(i) ? !updates.get(i.id)?.number : !i.number)).length;
      console.log(`Perskaityta: ${infos.length}, nepavyko: ${failed.length}`);
      console.log(
        `Priskiriama numerių: ${numbered}; senos sistemos sąskaitų (numeris jau yra): ${alreadyNumbered}; ` +
          `sąskaitų be numerio liks: ${withoutFile}${cleared ? `; anksčiau klaidingai priskirtų išvalyta: ${cleared}` : ""}`
      );
      if (byIssue) console.log(`Priskirta pagal išrašymo datą (paslaugų mėnesio sąskaitos nėra arba ji užimta): ${byIssue}`);
      if (several.length) {
        console.log(`Sąskaitos už kelis mėnesius (${several.length}):`);
        for (const x of several) console.log(`  · ${x}`);
      }
      if (failed.length) for (const f of failed) console.log(`  ! ${f}`);
      if (problems.length) {
        console.log(`\nPastabos (${problems.length}):`);
        for (const p of problems) console.log(`  - ${p}`);
      }
      if (!apply) {
        console.log("\nNieko neįrašyta (bandomasis paleidimas). Įrašyti: pridėkite --apply.");
        return;
      }
      await prisma.$transaction(
        async (tx) => {
          // Free the numbers first, so moving one between invoices does not collide.
          await tx.invoice.updateMany({
            where: { id: { in: [...updates].filter(([, d]) => d.number !== undefined).map(([id]) => id) } },
            data: { series: null, number: null },
          });
          for (const [id, data] of updates) await tx.invoice.update({ where: { id }, data });
        },
        { timeout: 300_000 }
      );
      await prisma.auditLog.create({
        data: {
          organizationId: building.organizationId,
          actorName: "Importas (Drive sąskaitos)",
          action: "import.billing",
          entityType: "building",
          entityId: building.id,
          summary: `${building.name}: sąskaitų numeriai iš Drive — ${numbered}, PDF nuorodų ${[...updates.values()].filter((d) => d.pdfKey).length}`,
        },
      });
      console.log("\nĮrašyta.");
    } finally {
      await prisma.$disconnect();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
