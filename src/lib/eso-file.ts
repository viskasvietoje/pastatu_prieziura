import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { parseEsoText, type EsoStatement } from "@/lib/eso-parser";

const run = promisify(execFile);

/** Reads an ESO „išplėstinė skaičiuotė“ PDF from disk (needs pdftotext / poppler-utils). */
export async function readEsoPdf(path: string): Promise<EsoStatement> {
  const { stdout } = await run("pdftotext", ["-layout", "-enc", "UTF-8", path, "-"], { maxBuffer: 20 * 1024 * 1024 });
  const statement = parseEsoText(stdout);
  if (statement.entries.length === 0) throw new Error(`${path}: ESO išplėstinės skaičiuotės rodmenų nerasta.`);
  return statement;
}
