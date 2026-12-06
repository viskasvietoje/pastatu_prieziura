import { mkdir, readFile, writeFile } from "fs/promises";
import path from "path";
import { b2Config, getObject, putObject } from "@/lib/storage/b2";
import { downloadDriveFile, driveFileId } from "@/lib/storage/drive";

/** Development without B2 only: PDFs go to ./data/ (never in production). */
const LOCAL_ROOT = path.join(process.cwd(), "data");

/** Saves a written invoice's PDF; returns the Invoice.pdfKey ("b2:…"). */
export const storeInvoicePdf = (key: string, pdf: Buffer) => storeFile(key, pdf, "application/pdf");

/** Saves a file in the bucket (or ./data in development); returns its key ("b2:…" / "file:…"). */
export async function storeFile(key: string, pdf: Buffer, contentType: string): Promise<string> {
  if (b2Config()) {
    await putObject(key, pdf, contentType);
    return `b2:${key}`;
  }
  if (process.env.NODE_ENV === "production") {
    throw new Error("Backblaze B2 nesukonfigūruotas (B2_ENDPOINT, B2_BUCKET, B2_KEY_ID, B2_APP_KEY) — PDF neturi kur būti saugomas.");
  }
  const file = path.join(LOCAL_ROOT, key);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, pdf);
  return `file:${key}`;
}

/** A stored file (invoice or bank statement PDF) from wherever it lives (B2, the old Drive archive, local dev). */
export async function loadInvoicePdf(pdfKey: string): Promise<Buffer | null> {
  if (pdfKey.startsWith("b2:")) {
    const obj = await getObject(pdfKey.slice(3));
    if (!obj.Body) return null;
    return Buffer.from(await obj.Body.transformToByteArray());
  }
  if (pdfKey.startsWith("file:")) {
    const rel = path.normalize(pdfKey.slice(5)).replace(/^([/\\])+/, "");
    const file = path.join(LOCAL_ROOT, rel);
    if (!file.startsWith(LOCAL_ROOT)) return null;
    return readFile(file).catch(() => null);
  }
  const fileId = driveFileId(pdfKey);
  if (fileId) return Buffer.from(await downloadDriveFile(fileId));
  return null;
}
