/**
 * Heating and hot water prices for businesses (building administrators) from
 * the public miestogijos.lt tables. The pages show only the current month, but
 * the whole history comes from the same admin-ajax request the page itself
 * makes, filtered by month and year. The request needs a short-lived
 * "wdtNonce" taken from the page HTML each time.
 *
 * The current month's price is preliminary; a month's price is final once the
 * month is over.
 */

const LT_MONTHS = [
  "Sausis",
  "Vasaris",
  "Kovas",
  "Balandis",
  "Gegužė",
  "Birželis",
  "Liepa",
  "Rugpjūtis",
  "Rugsėjis",
  "Spalis",
  "Lapkritis",
  "Gruodis",
] as const;

async function nonceFor(pageUrl: string, tableId: number): Promise<string> {
  const res = await fetch(pageUrl);
  if (!res.ok) throw new Error(`Nepavyko atsisiųsti ${pageUrl} (HTTP ${res.status}).`);
  const html = await res.text();
  const match = new RegExp(`wdtNonceFrontendEdit_${tableId}"\\s+value="([a-f0-9]+)"`).exec(html);
  if (!match) throw new Error(`Puslapyje ${pageUrl} nerastas lentelės #${tableId} raktas — pasikeitė puslapio struktūra?`);
  return match[1];
}

/** Columns up to the price column; their positions must match the table. */
async function tableRow(pageUrl: string, tableId: number, columns: readonly string[], year: number, month: number) {
  const nonce = await nonceFor(pageUrl, tableId);
  const params = new URLSearchParams();
  params.set("draw", "1");
  columns.forEach((name, i) => {
    params.set(`columns[${i}][data]`, String(i));
    params.set(`columns[${i}][name]`, name);
    params.set(`columns[${i}][searchable]`, "false");
    params.set(`columns[${i}][orderable]`, "true");
    params.set(`columns[${i}][search][value]`, name === "menuo" ? LT_MONTHS[month - 1] : name === "metai" ? String(year) : "");
    params.set(`columns[${i}][search][regex]`, "false");
  });
  // Newest first and several rows: the month is picked out of them below, so a
  // filter the table ignores (or matching loosely) cannot hand over another month.
  params.set("order[0][column]", "0");
  params.set("order[0][dir]", "desc");
  params.set("start", "0");
  params.set("length", "50");
  params.set("search[value]", "");
  params.set("search[regex]", "false");
  params.set("wdtNonce", nonce);

  const res = await fetch(`https://miestogijos.lt/wp-admin/admin-ajax.php?action=get_wdtable&table_id=${tableId}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/x-www-form-urlencoded",
      Referer: pageUrl,
      "X-Requested-With": "XMLHttpRequest",
    },
    body: params.toString(),
  });
  if (!res.ok) throw new Error(`miestogijos.lt (lentelė #${tableId}): HTTP ${res.status}.`);
  const rows = ((await res.json()) as { data?: string[][] }).data ?? [];
  const iMonth = columns.indexOf("menuo");
  const iYear = columns.indexOf("metai");
  const fold = (v: string | undefined) => String(v ?? "").replace(/<[^>]*>/g, "").trim().toLocaleLowerCase("lt");
  const row = rows.find((r) => fold(r[iMonth]) === fold(LT_MONTHS[month - 1]) && fold(r[iYear]) === String(year));
  if (!row) throw new Error(`${year}-${String(month).padStart(2, "0")} kaina miestogijos.lt dar nepaskelbta.`);
  return row;
}

const COMMON = ["wdt_ID", "tekstokeitimas", "metaiirmenuo", "menuo", "metai", "kainosgaliojimas"] as const;
const HEATING = [...COMMON, "vienanaresupvmctkwh", "vienanarebepvmctkwh"] as const;
const HOT_WATER = [
  ...COMMON,
  "karstasvanduotiekiamasdaugiabuciunamuvartotojamssupvmeurm3",
  "karstasvanduotiekiamasdaugiabuciunamuvartotojamsbepvmeurm3",
] as const;

const num = (s: string | undefined) => Number(String(s ?? "").replace(",", "."));

/** €/kWh without VAT (the page shows ct/kWh). */
export async function heatingPriceEur(year: number, month: number): Promise<number> {
  const row = await tableRow("https://miestogijos.lt/silumos-kaina-verslui/", 103, HEATING, year, month);
  const ct = num(row[7]);
  if (!Number.isFinite(ct) || ct <= 0) throw new Error(`Netikėta šilumos kaina: „${row[7]}“.`);
  return ct / 100;
}

/** €/m³ without VAT. */
export async function hotWaterPriceEur(year: number, month: number): Promise<number> {
  const row = await tableRow("https://miestogijos.lt/karsto-vandens-kaina-verslui/", 82, HOT_WATER, year, month);
  const eur = num(row[7]);
  if (!Number.isFinite(eur) || eur <= 0) throw new Error(`Netikėta karšto vandens kaina: „${row[7]}“.`);
  return eur;
}
