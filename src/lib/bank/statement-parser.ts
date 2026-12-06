import { spawn } from "child_process";
import path from "path";

export type RawBankPayment = {
  data: string; // "YYYY.MM.DD"
  moketojas: string;
  suma: string; // "+150,00", "1 234,56", "12.11"
};

export type ParsedStatement = { payments: RawBankPayment[]; accounts: string[] };

/**
 * Reads payment rows from a bank statement PDF. Column structure needs
 * pdfplumber, so a Python helper does it; the PDF goes through stdin and is
 * never written to disk.
 */
export function parseBankStatementPdf(buffer: Buffer): Promise<ParsedStatement> {
  return new Promise((resolve, reject) => {
    const script = path.join(process.cwd(), "scripts", "extract-bank-payments.py");
    const child = spawn("python3", [script], { stdio: ["pipe", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill("SIGKILL"), 60_000);
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(new Error(`Nepavyko paleisti python3: ${err.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        reject(new Error(`extract-bank-payments.py (kodas ${code}): ${stderr.trim().slice(-500)}`));
        return;
      }
      try {
        const out = JSON.parse(stdout) as Partial<ParsedStatement>;
        resolve({ payments: out.payments ?? [], accounts: out.accounts ?? [] });
      } catch {
        reject(new Error(`Nepavyko apdoroti rezultato: ${stdout.slice(0, 300)}`));
      }
    });
    child.stdin.on("error", () => {}); // the process may exit before reading everything
    child.stdin.end(buffer);
  });
}

/** "+1 234,56" / "12.11" / "1,234.56" → milli-euros; null when not a positive amount. */
export function parseBankAmount(raw: string): number | null {
  let s = raw.replace(/[\s +€]/g, "");
  if (!s || s.startsWith("-")) return null;
  if (/,\d{1,2}$/.test(s)) s = s.replace(/\./g, "").replace(",", ".");
  else s = s.replace(/,/g, "");
  if (!/^\d+(\.\d+)?$/.test(s)) return null;
  const milli = Math.round(Number(s) * 1000);
  return milli > 0 ? milli : null;
}

/** "2026.09.15" / "2026-09-15" → "2026-09-15". */
export function parseBankDate(raw: string): string | null {
  const m = /^(\d{4})[.-](\d{2})[.-](\d{2})/.exec(raw.trim());
  if (!m) return null;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return d.getUTCMonth() === Number(m[2]) - 1 ? `${m[1]}-${m[2]}-${m[3]}` : null;
}
