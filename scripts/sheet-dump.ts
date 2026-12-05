/**
 * Prints part of a Google Sheets tab with both values and formulas, to see how
 * a sheet calculates something (e.g. the electricity price on „Elektra“).
 *
 *   npm run sheet:dump -- --sheet <spreadsheetId arba nuoroda> --tab Elektra [--rows 1-30] [--cols 3]
 *
 * --cols: how many of the rightmost filled columns to show besides column A–B.
 */
import { readFileSync } from "node:fs";
import { JWT } from "google-auth-library";

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i !== -1 ? process.argv[i + 1] : undefined;
}
const colName = (i: number): string => (i < 26 ? "" : colName(Math.floor(i / 26) - 1)) + String.fromCharCode(65 + (i % 26));

async function main() {
  const sheetArg = arg("sheet");
  const tab = arg("tab");
  const sheetId = sheetArg ? (/\/d\/([\w-]+)/.exec(sheetArg)?.[1] ?? sheetArg.trim()) : undefined;
  const [r1, r2] = (arg("rows") ?? "1-30").split("-").map(Number);
  const lastCols = Number(arg("cols") ?? "3");
  if (!sheetId || !tab) {
    console.error("Naudojimas: --sheet <id arba nuoroda> --tab <lapas> [--rows 1-30] [--cols 3]");
    process.exit(1);
  }
  const keyFile = process.env.GOOGLE_APPLICATION_CREDENTIALS ?? "/app/secrets/google-service-account.json";
  const key = JSON.parse(readFileSync(keyFile, "utf8")) as { client_email: string; private_key: string };
  const client = new JWT({ email: key.client_email, key: key.private_key, scopes: ["https://www.googleapis.com/auth/spreadsheets.readonly"] });
  const get = async (render: string) =>
    (
      await client.request<{ values?: string[][] }>({
        url: `https://sheets.googleapis.com/v4/spreadsheets/${sheetId}/values/${encodeURIComponent(`'${tab}'!A${r1}:ZZ${r2}`)}?valueRenderOption=${render}`,
      })
    ).data.values ?? [];
  const [values, formulas] = await Promise.all([get("FORMATTED_VALUE"), get("FORMULA")]);
  const width = Math.max(0, ...values.map((r) => r.length));
  // The rightmost columns that have something in the first row (month headers).
  const header = values[0] ?? [];
  const filled = [...Array(width).keys()].filter((c) => c > 1 && String(header[c] ?? "").trim() !== "");
  const cols = [0, 1, ...filled.slice(-lastCols)];
  for (let r = 0; r < Math.max(values.length, formulas.length); r++) {
    const parts = cols
      .map((c) => {
        const v = String(values[r]?.[c] ?? "");
        const f = String(formulas[r]?.[c] ?? "");
        if (!v && !f) return null;
        return `${colName(c)}${r1 + r}: ${v}${f.startsWith("=") ? `   [${f}]` : ""}`;
      })
      .filter(Boolean);
    if (parts.length) console.log(parts.join("  |  "));
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
