/**
 * Moves every invoice PDF into the Backblaze B2 bucket (from Google Drive:
 * "drive:<id>" or Drive links) and points the invoice at it ("b2:<key>").
 *
 *   npm run migrate:invoice-pdfs -- [--building "Monopolio Namai"] [--apply]
 *
 * Without --apply it only counts. Safe to run again: invoices already in B2
 * are skipped, and a file already uploaded with the same size is not re-sent.
 */
import { PrismaClient } from "@prisma/client";
import { b2Config, invoicePdfKey, objectExists, putObject } from "../src/lib/storage/b2";
import { downloadDriveFile, driveFileId } from "../src/lib/storage/drive";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 ? process.argv[i + 1] : undefined;
}
const apply = process.argv.includes("--apply");

async function main() {
  const cfg = b2Config();
  if (!cfg) {
    console.error("Trūksta B2_ENDPOINT, B2_BUCKET, B2_KEY_ID, B2_APP_KEY (.env). Žr. DIEGIMAS.md „Backblaze B2“.");
    process.exit(1);
  }
  console.log(`Bucket: ${cfg.bucket} (${cfg.endpoint})`);

  const prisma = new PrismaClient();
  try {
    const buildingName = arg("building");
    const buildings = await prisma.building.findMany({
      where: buildingName ? { name: buildingName } : {},
      select: { id: true, name: true, organizationId: true },
    });
    if (buildingName && buildings.length !== 1) {
      console.error(`Rasta ${buildings.length} objektų pavadinimu „${buildingName}“.`);
      process.exit(1);
    }

    for (const building of buildings) {
      const invoices = await prisma.invoice.findMany({
        where: { buildingId: building.id, pdfKey: { not: null } },
        select: {
          id: true,
          year: true,
          month: true,
          series: true,
          number: true,
          pdfKey: true,
          unit: { select: { projectNumber: true, number: true } },
        },
        orderBy: [{ year: "asc" }, { month: "asc" }],
      });
      const already = invoices.filter((i) => i.pdfKey!.startsWith("b2:")).length;
      const todo = invoices.filter((i) => !i.pdfKey!.startsWith("b2:"));
      const unknown = todo.filter((i) => !driveFileId(i.pdfKey));
      const movable = todo.filter((i) => driveFileId(i.pdfKey));
      console.log(
        `\n${building.name}: PDF turi ${invoices.length} sąskaitų; jau B2: ${already}; perkelti iš Drive: ${movable.length}` +
          (unknown.length ? `; neatpažintas šaltinis: ${unknown.length}` : "")
      );
      for (const u of unknown.slice(0, 20)) console.log(`  ? ${u.unit.projectNumber ?? u.unit.number} ${u.year}-${u.month}: ${u.pdfKey}`);
      if (!apply || movable.length === 0) continue;

      let done = 0;
      let reused = 0;
      const failed: string[] = [];
      let next = 0;
      await Promise.all(
        Array.from({ length: 6 }, async () => {
          while (next < movable.length) {
            const inv = movable[next++];
            const code = inv.unit.projectNumber ?? inv.unit.number;
            try {
              const fileId = driveFileId(inv.pdfKey)!;
              const bytes = await downloadDriveFile(fileId);
              if (Buffer.from(bytes.subarray(0, 4)).toString() !== "%PDF") throw new Error("failas nėra PDF");
              const key = invoicePdfKey({ buildingId: building.id, unitCode: code, ...inv });
              const existing = await objectExists(key);
              if (existing && existing.size === bytes.byteLength) reused++;
              else
                await putObject(key, bytes, "application/pdf", {
                  invoice: inv.id,
                  number: inv.series && inv.number !== null ? `${inv.series}-${inv.number}` : "",
                  unit: code,
                  period: `${inv.year}-${String(inv.month).padStart(2, "0")}`,
                  source: `drive:${fileId}`,
                });
              await prisma.invoice.update({ where: { id: inv.id }, data: { pdfKey: `b2:${key}` } });
              done++;
              if (done % 100 === 0) console.log(`  perkelta ${done}/${movable.length}`);
            } catch (err) {
              failed.push(`${code} ${inv.year}-${inv.month}: ${(err as Error).message}`);
            }
          }
        })
      );
      console.log(`  Perkelta: ${done} (iš jų jau buvo bucket'e: ${reused}); nepavyko: ${failed.length}`);
      for (const f of failed) console.log(`  ! ${f}`);
      await prisma.auditLog.create({
        data: {
          organizationId: building.organizationId,
          actorName: "Migracija (sąskaitų PDF)",
          action: "import.billing",
          entityType: "building",
          entityId: building.id,
          summary: `${building.name}: į Backblaze B2 perkelta sąskaitų PDF — ${done}${failed.length ? `, nepavyko ${failed.length}` : ""}`,
        },
      });
    }
    if (!apply) console.log("\nNieko neperkelta (bandomasis paleidimas). Perkelti: pridėkite --apply.");
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
