import { readFile } from "fs/promises";
import path from "path";
import type { CompanyForInvoices, DraftLine } from "@/lib/invoicing/compute";

/**
 * The invoice as HTML, laid out like the old system's invoice (Times, a 610px
 * sheet, the "Gavėjas / Butas / Kvadratūra" strip, a ruled table, the totals
 * under "Suma Eur"). The same HTML is shown as a preview and printed to PDF.
 */
export type InvoiceDocument = {
  /** Rent: "Už … mėn. nuomą", no opening balance. */
  kind?: "UTILITIES" | "RENT";
  company: CompanyForInvoices;
  /** "MNK - 10169"; null on a preview before a number is given. */
  numberLabel: string | null;
  year: number;
  month: number;
  issueDate: string; // YYYY-MM-DD
  dueDate: string;
  code: string;
  area: number;
  payerName: string;
  payerCompany: { code: string | null; vatCode: string | null; address: string | null } | null;
  lines: DraftLine[];
  /** Null figures (missing data on a preview) print as „—“. */
  vatRate: number | null;
  totalMilli: number | null;
  vatMilli: number | null;
  grandTotalMilli: number | null;
  openingBalanceMilli: number | null;
  payableMilli: number | null;
  /** A banner over the page ("PERŽIŪRA") — not on the real PDF. */
  watermark?: string;
};

export const GENITIVE_MONTHS = [
  "sausio",
  "vasario",
  "kovo",
  "balandžio",
  "gegužės",
  "birželio",
  "liepos",
  "rugpjūčio",
  "rugsėjo",
  "spalio",
  "lapkričio",
  "gruodžio",
];

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
const money = (milli: number | null) => (milli === null ? "—" : (milli / 1000).toFixed(2));
const price = (micro: number | null, decimals: number) => (micro === null ? "—" : (micro / 1_000_000).toFixed(decimals));
const qty = (q: number | null) => (q === null ? "—" : String(Math.round(q * 1000) / 1000));

/** Shrinks the font of a text that would not fit its box on one line (as the old invoice did). */
function fitPt(text: string, availablePx: number, basePt: number, minPt: number, charEm: number) {
  const need = text.length * basePt * (4 / 3) * charEm;
  return need <= availablePx ? basePt : Math.max(minPt, (availablePx / need) * basePt);
}

const imageCache = new Map<string, string>();
/** "/invoice/x.jpg" (public/) → data: URL, so the PDF needs nothing from the network. */
export async function inlineImage(url: string | null): Promise<string | null> {
  if (!url) return null;
  if (url.startsWith("data:")) return url;
  if (!url.startsWith("/")) return null;
  const hit = imageCache.get(url);
  if (hit) return hit;
  try {
    const file = path.join(process.cwd(), "public", path.normalize(url).replace(/^([/\\])+/, ""));
    if (!file.startsWith(path.join(process.cwd(), "public"))) return null;
    const bytes = await readFile(file);
    const ext = path.extname(file).toLowerCase();
    const type = ext === ".png" ? "image/png" : ext === ".svg" ? "image/svg+xml" : "image/jpeg";
    const data = `data:${type};base64,${bytes.toString("base64")}`;
    imageCache.set(url, data);
    return data;
  } catch {
    return null;
  }
}

export function invoiceFileName(prefix: string | null, code: string, year: number, month: number) {
  return `${prefix || "SF"} ${code} ${String(year % 100).padStart(2, "0")}.${String(month).padStart(2, "0")}.pdf`;
}

export async function invoiceHtml(doc: InvoiceDocument): Promise<string> {
  const c = doc.company;
  const [logo, banner] = await Promise.all([inlineImage(c.logoUrl), inlineImage(c.bannerUrl)]);
  const gavejas = `Gavėjas  ${doc.payerName || "—"}`;
  const gavejasPt = fitPt(gavejas, 225, 11, 7, 0.52);
  const totalRow = (label: string, value: string, bold = false) => {
    const pt = fitPt(value, 34, 11, 6, 0.47);
    return `<div class="tr${bold ? " b" : ""}"><div class="tl">${esc(label)}</div><div class="tv" style="font-size:${pt.toFixed(2)}pt">${esc(value)}</div></div>`;
  };
  // Two layouts, as in the old system: with a banner (Monopolio namai) — 610px, IBAN in bold on one
  // line; without (Romvista) — 630px, the account as plain text.
  const plain = !banner;
  const bank = c.bankAccount
    ? plain
      ? esc(c.bankAccount)
      : (() => {
        const m = /^(.*?)(LT\d{2}[\d ]+)$/.exec(c.bankAccount);
        return m ? `${esc(m[1])}<b>${esc(m[2])}</b>` : esc(c.bankAccount);
      })()
    : null;

  const lineRows = doc.lines
    .map(
      (l) => `<div class="row">
  <div class="c-name">${esc(l.name)}${l.note ? ` ${esc(l.note)}` : ""}</div>
  <div class="c-n ctr">${esc(l.unitLabel)}</div>
  <div class="c-n r">${qty(l.quantity)}</div>
  <div class="c-n r">${price(l.priceMicro, l.priceDecimals)}</div>
  <div class="c-n r">${money(l.sumMilli)}</div>
</div>`
    )
    .join("\n");

  return `<!doctype html>
<html lang="lt"><head><meta charset="utf-8"><title>${esc(doc.numberLabel ?? "Sąskaita")} ${esc(doc.code)}</title>
<style>
@page{size:A4;margin:8mm 10mm}
*{box-sizing:border-box}
html,body{margin:0;padding:0;background:#fff}
body{font-family:'Times New Roman','Liberation Serif',Times,serif;color:#000;font-size:11pt;line-height:1.35}
.sheet{width:${plain ? 630 : 610}px;margin:0 auto;padding:40px 44px 36px;position:relative}
.top{display:flex;justify-content:space-between;align-items:flex-start;gap:16px}
.code{font-size:20pt;font-weight:700}
.parties{display:flex;justify-content:space-between;align-items:flex-start;gap:16px;font-size:9pt;line-height:1.6}
.title{text-align:center;font-weight:700;line-height:1.5;font-size:10pt;margin:42px 0 58px}
.strip{display:flex;border:1px solid #000;font-weight:700;line-height:1.15}
.strip>div{padding:1px 8px}
.s-name{flex:2 1 0;min-width:0;border-right:1px solid #000;overflow:hidden;white-space:nowrap}
.s-unit{flex:1 1 0;border-right:1px solid #000}
.s-area{flex:1.3 1 0}
.table{border-top:1px solid #000;border-left:1px solid #000;border-right:1px solid #000;line-height:1.15;margin-top:36px}
.row{display:flex;border-bottom:1px solid #000}
.row>div{padding:1px 4px}
.row.head{font-weight:700}
.row.head>div{padding:6px 4px}
.c-name{flex:1;min-width:0}
.c-n{flex:0 0 47px;min-width:0;border-left:1px solid #000}
.ctr{text-align:center}.r{text-align:right}
.totals{border-right:1px solid #000;line-height:1.15}
.tr{display:flex}.tr.b{font-weight:700}
.tl{flex:1;min-width:0;padding:1px 8px;text-align:right}
.tv{flex:0 0 47px;min-width:0;padding:1px 6px;text-align:right;border-left:1px solid #000;border-bottom:1px solid #000;overflow:hidden;white-space:nowrap}
.due{text-align:center;font-weight:700;font-size:12pt;margin:50px 0 15px}
.bank{text-align:center;font-size:12pt;white-space:${plain ? "normal" : "nowrap"};margin-bottom:4px}
.banner{width:100%;height:auto;display:block}
.wm{position:absolute;top:8px;right:8px;font:700 10px system-ui,sans-serif;letter-spacing:1px;color:#b45309;background:#fff7e6;border:1px solid #f3c27a;border-radius:4px;padding:2px 6px}
</style></head>
<body><div class="sheet">
${doc.watermark ? `<div class="wm">${esc(doc.watermark)}</div>` : ""}
<div class="top">
  ${logo ? `<img src="${logo}" alt="" style="height:40px;width:auto">` : `<div style="font-weight:700">${esc(c.name)}</div>`}
  <div class="code">${esc(doc.code)}</div>
</div>
<div class="parties">
  <div>
    <div>${esc(c.name)}</div>
    ${c.legalCode ? `<div>Įm.k. ${esc(c.legalCode)}</div>` : ""}
    ${c.vatCode ? `<div>PVM ${esc(c.vatCode)}</div>` : ""}
    ${c.address ? `<div>${esc(c.address)}</div>` : ""}
    ${c.email ? `<div>${esc(c.email)}</div>` : ""}
  </div>
  ${
    doc.payerCompany
      ? `<div>
    <div style="font-weight:700">Mokėtojas</div>
    <div style="font-weight:700">${esc(doc.payerName)}</div>
    ${doc.payerCompany.code ? `<div>Įm.k. ${esc(doc.payerCompany.code)}</div>` : ""}
    ${doc.payerCompany.vatCode ? `<div>PVM ${esc(doc.payerCompany.vatCode)}</div>` : ""}
    ${doc.payerCompany.address ? `<div>Adresas ${esc(doc.payerCompany.address)}</div>` : ""}
  </div>`
      : ""
  }
</div>
<div class="title">
  <div>PVM SĄSKAITA FAKTŪRA${doc.numberLabel ? ` Nr. ${esc(doc.numberLabel)}` : ""}</div>
  <div>Už ${doc.year} m. ${GENITIVE_MONTHS[doc.month - 1]} mėn. ${doc.kind === "RENT" ? "nuomą" : "suteiktas paslaugas"}</div>
  <div>${esc(doc.issueDate)}</div>
</div>
<div class="strip">
  <div class="s-name" style="font-size:${gavejasPt.toFixed(2)}pt">Gavėjas &nbsp; ${esc(doc.payerName || "—")}</div>
  <div class="s-unit">Butas &nbsp; ${esc(doc.code)}</div>
  <div class="s-area">Kvadratūra &nbsp; ${doc.area > 0 ? `${doc.area} m²` : "—"}</div>
</div>
<div class="table">
  <div class="row head"><div class="c-name">Paslaugos pavadinimas</div><div class="c-n ctr">Mato vnt</div><div class="c-n ctr">Kiekis</div><div class="c-n ctr">Kaina Eur</div><div class="c-n ctr">Suma Eur</div></div>
  <div class="row" aria-hidden="true"><div class="c-name">&nbsp;</div><div class="c-n">&nbsp;</div><div class="c-n">&nbsp;</div><div class="c-n">&nbsp;</div><div class="c-n">&nbsp;</div></div>
  ${lineRows}
</div>
<div class="totals">
  ${totalRow("Viso", money(doc.totalMilli))}
  ${totalRow(doc.vatRate === null ? "PVM" : `PVM ${doc.vatRate}%`, money(doc.vatMilli))}
  ${totalRow("Bendra suma", money(doc.grandTotalMilli))}
  ${doc.kind === "RENT" ? "" : totalRow(doc.openingBalanceMilli !== null && doc.openingBalanceMilli < 0 ? "Permoka" : "Pradinė skola", money(doc.openingBalanceMilli))}
  ${totalRow("Viso mokėti", money(doc.payableMilli), true)}
</div>
<div class="due">Sąskaitos apmokėjimo terminas &nbsp; ${esc(doc.dueDate)}</div>
${bank ? `<div class="bank">Atsiskaitomoji sąskaita: ${bank}</div>` : ""}
${banner ? `<img class="banner" src="${banner}" alt="">` : ""}
</div></body></html>`;
}
