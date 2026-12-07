import { createHash } from "node:crypto";
import { prisma } from "@/lib/prisma";
import { storeFile } from "@/lib/storage/invoice-pdf";

const esoPdfKey = (buildingId: string, hash: string) => `eso-statements/${buildingId}/${hash}.pdf`;

/**
 * Keeps an uploaded ESO statement (the PDF and its text) so its scan — which
 * unit's meter read what — can be opened again from the month's ESO invoice.
 * The same file again keeps the first record.
 */
export async function storeEsoStatement(p: {
  buildingId: string;
  userName: string;
  fileName: string;
  bytes: Uint8Array;
  text: string;
  year: number;
  month: number;
  series: string | null;
}): Promise<string> {
  const buffer = Buffer.from(p.bytes);
  const hash = createHash("sha256").update(buffer).digest("hex");
  const prior = await prisma.esoStatement.findUnique({
    where: { buildingId_fileHash: { buildingId: p.buildingId, fileHash: hash } },
    select: { id: true, pdfKey: true },
  });
  if (prior?.pdfKey) return prior.id;
  let pdfKey = "";
  try {
    pdfKey = await storeFile(esoPdfKey(p.buildingId, hash), buffer, "application/pdf");
  } catch (err) {
    console.error("ESO statement PDF not stored", err);
  }
  if (prior) {
    await prisma.esoStatement.update({ where: { id: prior.id }, data: { pdfKey } });
    return prior.id;
  }
  const st = await prisma.esoStatement.create({
    data: {
      buildingId: p.buildingId,
      fileHash: hash,
      fileName: p.fileName,
      size: buffer.byteLength,
      pdfKey,
      text: p.text,
      year: p.year,
      month: p.month,
      series: p.series,
      uploadedByName: p.userName,
    },
  });
  return st.id;
}
