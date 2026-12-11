/**
 * Supplier invoices from a Google Drive folder into „Tiekėjai“: every PDF under
 * the folder is read (ESO, Enefit, Miesto gijos, Vilniaus vandenys), its amounts
 * stored as that month's invoice and the PDF copied to Backblaze B2.
 *
 *   npm run import:supplier-invoices -- --building "Monopolio Namai" \
 *     --folder https://drive.google.com/drive/folders/<id> [--apply] [--replace] [--dump]
 *
 * - An invoice already uploaded from its PDF is kept unless --replace; ones from
 *   the „Elektra“ sheet or an ESO statement are replaced.
 * - ESO statements (išklotinės) only check the ESO invoice; a month without an
 *   ESO invoice takes the statement's amounts.
 * - Electricity prices are not touched: apartments were billed with the stored ones.
 * - --dump prints the whole text of PDFs that were not recognised.
 */
import { PrismaClient, type Supplier } from "@prisma/client";
import { driveClient } from "../src/lib/storage/drive";
import { b2Config, putObject } from "../src/lib/storage/b2";
import { pdfToText } from "../src/lib/pdf-text";
import { parseSupplierPdfText, type ParsedSupplierPdf } from "../src/lib/supplier-pdf";
import { ESO_TOLERANCE_MILLI, supplierName, supplierPdfKey } from "../src/lib/suppliers";

const DRIVE = "https://www.googleapis.com/drive/v3/files";
const ALL_DRIVES = "supportsAllDrives=true&includeItemsFromAllDrives=true";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 ? process.argv[i + 1] : undefined;
}
const flag = (name: string) => process.argv.includes(`--${name}`);
const ym = (y: number, m: number) => `${y}-${String(m).padStart(2, "0")}`;
const eur = (milli: number | null) => (milli === null ? "—" : (milli / 1000).toFixed(2));
const provisional = (note: string | null) => Boolean(note && /lapo|išklotinės/.test(note));

/** Folder names: „VV saskaitos“, „VST saskaitos“, „ESO saskaitos“, „Enefit Saskaitos“. */
function supplierOfFolder(name: string): Supplier | null {
  if (/^\s*VV\b|vilniaus vanden/i.test(name)) return "VILNIAUS_VANDENYS";
  if (/^\s*VST\b|miesto gij/i.test(name)) return "MIESTO_GIJOS";
  if (/^\s*ESO\b/i.test(name)) return "ESO";
  if (/enefit/i.test(name)) return "ENEFIT";
  return null;
}

type DriveFile = { id: string; name: string; mimeType: string };
type Found = { file: DriveFile; path: string; bytes: Uint8Array; parsed: ParsedSupplierPdf };

async function main() {
  const buildingName = arg("building");
  const folderArg = arg("folder");
  const folderId = folderArg ? (/folders\/([\w-]+)/.exec(folderArg)?.[1] ?? folderArg.trim()) : null;
  const apply = flag("apply");
  const replace = flag("replace");
  const dump = flag("dump");
  if (!buildingName || !folderId) {
    console.error('Naudojimas: --building "<objektas>" --folder <Drive aplanko ID arba nuoroda> [--apply] [--replace] [--dump]');
    process.exit(1);
  }
  const client = driveClient();
  const list = async (parent: string) => {
    const out: DriveFile[] = [];
    let pageToken: string | undefined;
    do {
      const q = encodeURIComponent(`'${parent}' in parents and trashed=false`);
      const res = await client.request<{ files: DriveFile[]; nextPageToken?: string }>({
        url: `${DRIVE}?q=${q}&fields=nextPageToken,files(id,name,mimeType)&pageSize=1000&${ALL_DRIVES}${pageToken ? `&pageToken=${pageToken}` : ""}`,
      });
      out.push(...res.data.files);
      pageToken = res.data.nextPageToken;
    } while (pageToken);
    return out;
  };
  const isFolder = (f: DriveFile) => f.mimeType === "application/vnd.google-apps.folder";
  const isPdf = (f: DriveFile) => f.mimeType === "application/pdf" || /\.pdf$/i.test(f.name);

  // ---------- read every PDF ----------
  const found: Found[] = [];
  const unreadable: Array<{ path: string; text: string }> = [];
  const misplaced: string[] = [];
  for (const top of await list(folderId)) {
    if (!isFolder(top)) continue;
    const expected = supplierOfFolder(top.name);
    if (!expected) {
      console.log(`Praleidžiamas aplankas „${top.name}“ (nežinomas tiekėjas).`);
      continue;
    }
    const queue = [{ id: top.id, path: top.name }];
    let count = 0;
    while (queue.length) {
      const folder = queue.shift()!;
      for (const f of await list(folder.id)) {
        const path = `${folder.path}/${f.name}`;
        if (isFolder(f)) queue.push({ id: f.id, path });
        if (!isPdf(f)) continue;
        count++;
        const res = await client.request<ArrayBuffer>({ url: `${DRIVE}/${f.id}?alt=media&${ALL_DRIVES}`, responseType: "arraybuffer" });
        const bytes = new Uint8Array(res.data);
        const text = await pdfToText(bytes);
        const parsed = parseSupplierPdfText(text);
        if (!parsed) {
          unreadable.push({ path, text });
          continue;
        }
        if (parsed.supplier !== expected) misplaced.push(`${path}: atpažinta kaip ${supplierName(parsed.supplier)}`);
        found.push({ file: f, path, bytes, parsed });
      }
    }
    console.log(`${top.name}: ${count} PDF`);
  }

  // ---------- one invoice per supplier and month ----------
  const groups = new Map<string, Found[]>();
  for (const f of found) {
    const key = `${f.parsed.supplier}|${ym(f.parsed.year, f.parsed.month)}`;
    groups.set(key, [...(groups.get(key) ?? []), f]);
  }
  const chosen: Found[] = [];
  const statements = new Map<string, Found>();
  const conflicts: string[] = [];
  for (const [key, list] of groups) {
    const invoices = list.filter((f) => f.parsed.kind === "invoice");
    const stmt = list.find((f) => f.parsed.kind === "statement");
    if (stmt) statements.set(key, stmt);
    // The same invoice saved twice is one invoice.
    const distinct = [...new Map(invoices.map((f) => [`${f.parsed.number}|${f.parsed.totalMilli}`, f])).values()];
    if (distinct.length > 1) {
      conflicts.push(`${key.replace("|", " ")}: ${distinct.map((f) => `${f.path} (${f.parsed.number ?? "be nr."}, ${eur(f.parsed.totalMilli)} €)`).join("; ")}`);
      continue;
    }
    if (distinct.length === 1) chosen.push(distinct[0]);
    else if (stmt) chosen.push(stmt);
  }
  chosen.sort((a, b) => a.parsed.year * 12 + a.parsed.month - (b.parsed.year * 12 + b.parsed.month) || a.parsed.supplier.localeCompare(b.parsed.supplier));

  const prisma = new PrismaClient();
  try {
    const buildings = await prisma.building.findMany({ where: { name: buildingName } });
    if (buildings.length !== 1) {
      console.error(`Rasta ${buildings.length} objektų pavadinimu „${buildingName}“ — reikia lygiai vieno.`);
      process.exit(1);
    }
    const building = buildings[0];
    const existing = new Map(
      (await prisma.supplierInvoice.findMany({ where: { buildingId: building.id, buyer: "" } })).map((i) => [`${i.supplier}|${ym(i.year, i.month)}`, i])
    );

    console.log("\nMėnuo   | Tiekėjas          | Nr.               | Be PVM    | PVM      | Su PVM    | Veiksmas");
    const todo: Found[] = [];
    for (const f of chosen) {
      const p = f.parsed;
      const key = `${p.supplier}|${ym(p.year, p.month)}`;
      const old = existing.get(key);
      const same = old && old.netMilli === p.netMilli && old.vatMilli === p.vatMilli && old.totalMilli === p.totalMilli && old.pdfKey;
      let action: string;
      if (!old) action = "nauja";
      else if (same && !provisional(old.note)) action = "jau yra";
      else if (!provisional(old.note) && !replace) action = `palikta (sistemoje ${eur(old.totalMilli)} €; --replace)`;
      else action = provisional(old.note) ? `keičia lapo ${eur(old.totalMilli)} €` : `keičia ${eur(old.totalMilli)} €`;
      if (action === "nauja" || action.startsWith("keičia")) todo.push(f);
      console.log(
        [
          ym(p.year, p.month),
          supplierName(p.supplier).padEnd(17),
          (p.number ?? (p.kind === "statement" ? "(išklotinė)" : "—")).padEnd(17),
          eur(p.netMilli).padStart(9),
          eur(p.vatMilli).padStart(8),
          eur(p.totalMilli).padStart(9),
          action,
        ].join(" | ")
      );
    }

    // ---------- ESO statements against the invoices ----------
    const checks: string[] = [];
    for (const [key, s] of statements) {
      const inv = chosen.find((f) => f.parsed.kind === "invoice" && `${f.parsed.supplier}|${ym(f.parsed.year, f.parsed.month)}` === key)?.parsed;
      if (!inv) continue;
      const d: string[] = [];
      // ESO rounds per object: up to 5 ct is a match.
      const off = (a: number | null, b: number | null) => a !== null && b !== null && Math.abs(a - b) > ESO_TOLERANCE_MILLI;
      if (off(inv.netMilli, s.parsed.netMilli)) d.push(`be PVM ${eur(inv.netMilli)} ≠ ${eur(s.parsed.netMilli)}`);
      if (off(inv.totalMilli, s.parsed.totalMilli)) d.push(`su PVM ${eur(inv.totalMilli)} ≠ ${eur(s.parsed.totalMilli)}`);
      if (off(inv.powerFeeNetMilli, s.parsed.powerFeeNetMilli)) d.push(`dedamoji ${eur(inv.powerFeeNetMilli)} ≠ ${eur(s.parsed.powerFeeNetMilli)}`);
      if (inv.kwh !== s.parsed.kwh) d.push(`kWh ${inv.kwh} ≠ ${s.parsed.kwh}`);
      checks.push(`${key.replace("|", " ")}: ${d.length ? `NESUTAMPA — ${d.join("; ")}` : "sutampa"}`);
    }
    // The stairwells' and parking's power charge (common electricity), from the statements.
    const commonObjects = new Set(
      (await prisma.commonMeter.findMany({ where: { buildingId: building.id, esoObjectNumber: { not: null } } })).map((m) => m.esoObjectNumber!.trim())
    );
    const commonFees: Array<{ year: number; month: number; milli: number }> = [];
    for (const s of statements.values()) {
      const mine = (s.parsed.powerFees ?? []).filter((f) => commonObjects.has(f.objectNr));
      if (mine.length) commonFees.push({ year: s.parsed.year, month: s.parsed.month, milli: mine.reduce((a, f) => a + f.netMilli, 0) });
    }
    if (commonFees.length) {
      commonFees.sort((a, b) => a.year * 12 + a.month - (b.year * 12 + b.month));
      console.log(`\nLaiptinių ir parkingo galios dedamoji be PVM: ${commonFees.map((f) => `${ym(f.year, f.month)} ${eur(f.milli)} €`).join(", ")}`);
    }
    if (checks.length) {
      console.log("\nESO išklotinės pagal sąskaitas:");
      for (const c of checks.sort()) console.log(`  - ${c}`);
    }
    if (conflicts.length) {
      console.log("\nKelios skirtingos sąskaitos tam pačiam mėnesiui (praleista, įveskite ranka):");
      for (const c of conflicts) console.log(`  - ${c}`);
    }
    if (misplaced.length) {
      console.log("\nNe savo aplanke (įrašyta pagal atpažintą tiekėją):");
      for (const m of misplaced) console.log(`  - ${m}`);
    }
    if (unreadable.length) {
      console.log("\nNeatpažinti PDF:");
      for (const u of unreadable) {
        const lines = u.text.split("\n").map((l) => l.trim().replace(/\s{2,}/g, "  ")).filter(Boolean);
        console.log(`  - ${u.path}: ${lines.length === 0 ? "PDF be teksto (skenuotas?)" : lines.slice(0, 4).join(" | ").slice(0, 200)}`);
        if (dump && lines.length) console.log(u.text);
      }
    }

    console.log(`\nĮrašytinų sąskaitų: ${todo.length} iš ${chosen.length}.`);
    if (!apply) {
      console.log("Nieko neįrašyta (bandomasis paleidimas). Įrašyti: pridėkite --apply.");
      return;
    }
    const b2 = b2Config() !== null;
    if (!b2) console.log("Backblaze B2 nesukonfigūruotas — PDF nebus išsaugoti.");
    for (const f of todo) {
      const p = f.parsed;
      let pdfKey: string | undefined;
      if (b2) {
        const key = supplierPdfKey(building.id, p.supplier, p.year, p.month, p.number);
        await putObject(key, f.bytes, "application/pdf", { "drive-id": f.file.id });
        pdfKey = `b2:${key}`;
      }
      const data = {
        number: p.number,
        issueDate: p.issueDate ? new Date(`${p.issueDate}T00:00:00Z`) : null,
        netMilli: p.netMilli,
        vatMilli: p.vatMilli,
        totalMilli: p.totalMilli,
        powerFeeNetMilli: p.powerFeeNetMilli,
        kwh: p.kwh,
        quantity: p.quantity,
        note: p.kind === "statement" ? "Iš ESO išklotinės" : null,
        ...(pdfKey ? { pdfKey } : {}),
      };
      await prisma.supplierInvoice.upsert({
        where: { buildingId_supplier_year_month_buyer_docKey: { buildingId: building.id, supplier: p.supplier, year: p.year, month: p.month, buyer: "", docKey: "" } },
        create: { buildingId: building.id, supplier: p.supplier, year: p.year, month: p.month, ...data },
        update: data,
      });
    }
    for (const f of commonFees) {
      await prisma.electricityMonth.upsert({
        where: { buildingId_year_month: { buildingId: building.id, year: f.year, month: f.month } },
        create: { buildingId: building.id, year: f.year, month: f.month, commonPowerFeeNetMilli: f.milli, note: "Iš ESO išklotinės" },
        update: { commonPowerFeeNetMilli: f.milli },
      });
    }
    await prisma.auditLog.create({
      data: {
        organizationId: building.organizationId,
        actorName: "Importas (tiekėjų sąskaitos)",
        action: "supplier.invoice",
        entityType: "building",
        entityId: building.id,
        summary: `${building.name}: tiekėjų sąskaitos iš Google Drive — ${todo.length} įrašyta`,
      },
    });
    console.log("Įrašyta.");
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
