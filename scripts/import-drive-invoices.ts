/**
 * Adds invoice numbers (and issue dates, PDF links) to imported invoices from
 * the old invoice PDFs in Google Drive.
 *
 *   npm run import:drive-invoices -- --building "Monopolio Namai" \
 *     --folder <Drive folder ID or link> [--inspect] [--apply]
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
      const units = await prisma.unit.findMany({ where: { buildingId: building.id }, select: { id: true, projectNumber: true } });
      const unitByCode = new Map(units.map((u) => [(u.projectNumber ?? "").toUpperCase(), u.id]));
      const invoices = await prisma.invoice.findMany({
        where: { buildingId: building.id },
        select: { id: true, unitId: true, year: true, month: true, series: true, number: true, grandTotalMilli: true, pdfKey: true, source: true },
      });
      const byCell = new Map<string, typeof invoices>();
      for (const i of invoices) {
        const k = `${i.unitId}|${i.year}|${i.month}`;
        byCell.set(k, [...(byCell.get(k) ?? []), i]);
      }
      const takenNumbers = new Map(
        invoices.filter((i) => i.series && i.number !== null).map((i) => [`${i.series}-${i.number}`, i.id])
      );

      const updates: Array<{ id: string; data: { series?: string; number?: number; issueDate?: Date; dueDate?: Date; pdfKey: string } }> = [];
      const problems: string[] = [];
      let alreadyNumbered = 0;
      for (const info of infos.sort((a, b) => a.file.path.localeCompare(b.file.path))) {
        const where = info.file.path;
        const year = info.year ?? info.periodYear;
        const month = info.month ?? info.periodMonth;
        const unitId = info.code ? unitByCode.get(info.code) : undefined;
        if (!info.code || !unitId) {
          problems.push(`${where}: buto kodas ${info.code ?? "neatpažintas"}${info.code ? " — tokios patalpos nėra" : ""}`);
          continue;
        }
        if (!year || !month) {
          problems.push(`${where}: neatpažintas laikotarpis`);
          continue;
        }
        const candidates = byCell.get(`${unitId}|${year}|${month}`) ?? [];
        if (candidates.length === 0) {
          problems.push(`${where}: ${info.code} ${ym(year, month)} — sistemoje sąskaitos nėra`);
          continue;
        }
        const inv =
          candidates.find((c) => info.grandTotalMilli !== null && cents(c.grandTotalMilli) === cents(info.grandTotalMilli)) ??
          candidates[0];
        if (info.grandTotalMilli !== null && cents(inv.grandTotalMilli) !== cents(info.grandTotalMilli)) {
          problems.push(
            `${where}: ${info.code} ${ym(year, month)} — PDF suma ${eur(info.grandTotalMilli)} €, sistemoje ${eur(inv.grandTotalMilli)} € (numeris vis tiek priskiriamas)`
          );
        }
        if (inv.series && inv.number !== null) {
          alreadyNumbered++;
          if (!inv.pdfKey) updates.push({ id: inv.id, data: { pdfKey: `drive:${info.file.id}` } });
          continue;
        }
        if (!info.series || info.number === null) {
          problems.push(`${where}: PDF tekste numerio nerasta`);
          updates.push({ id: inv.id, data: { pdfKey: `drive:${info.file.id}` } });
          continue;
        }
        const key = `${info.series}-${info.number}`;
        if (takenNumbers.has(key) && takenNumbers.get(key) !== inv.id) {
          problems.push(`${where}: numeris ${key} jau priskirtas kitai sąskaitai`);
          continue;
        }
        takenNumbers.set(key, inv.id);
        updates.push({
          id: inv.id,
          data: {
            series: info.series,
            number: info.number,
            ...(info.issueDate ? { issueDate: new Date(`${info.issueDate}T00:00:00Z`) } : {}),
            ...(info.dueDate ? { dueDate: new Date(`${info.dueDate}T00:00:00Z`) } : {}),
            pdfKey: `drive:${info.file.id}`,
          },
        });
      }

      const numbered = updates.filter((u) => u.data.number !== undefined).length;
      const withoutFile = invoices.filter((i) => !i.series && !updates.some((u) => u.id === i.id)).length;
      console.log(`Perskaityta: ${infos.length}, nepavyko: ${failed.length}`);
      console.log(`Priskiriama numerių: ${numbered}; jau turėjo numerį: ${alreadyNumbered}; sąskaitų be numerio liks: ${withoutFile}`);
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
          for (const u of updates) await tx.invoice.update({ where: { id: u.id }, data: u.data });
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
          summary: `${building.name}: sąskaitų numeriai iš Drive — ${numbered}, PDF nuorodų ${updates.length}`,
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
