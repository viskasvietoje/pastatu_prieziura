import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

/** A PDF's text, laid out as on the page (needs pdftotext / poppler-utils). */
export async function pdfToText(bytes: Uint8Array): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "pdf-"));
  try {
    const path = join(dir, "file.pdf");
    await writeFile(path, bytes);
    const { stdout } = await run("pdftotext", ["-layout", "-enc", "UTF-8", path, "-"], { maxBuffer: 20 * 1024 * 1024 });
    return stdout;
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export const NO_PDFTOTEXT =
  "Serveryje nėra PDF skaitymo įrankio (poppler-utils). Paleiskite update.sh, kad būtų perstatytas konteineris.";
