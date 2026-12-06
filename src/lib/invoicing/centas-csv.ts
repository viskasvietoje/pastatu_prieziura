/**
 * The "Centas" accounting import file, exactly as the old system wrote it
 * (field order, fixed codes, Windows-1257, CRLF): one line per written
 * invoice of a sold unit (the "sold" series) of the month.
 */
export type CentasRow = {
  clientName: string;
  issueDate: Date | null;
  dueDate: Date | null;
  totalMilli: number;
  vatMilli: number;
  grandTotalMilli: number;
  openingBalanceMilli: number;
  number: string;
};

const date = (d: Date | null) =>
  d ? `${d.getUTCFullYear()}.${String(d.getUTCMonth() + 1).padStart(2, "0")}.${String(d.getUTCDate()).padStart(2, "0")}` : "";
const amount = (milli: number) => (milli / 1000).toFixed(2).replace(".", ",");

export function centasCsv(rows: CentasRow[]): Uint8Array {
  const text = rows
    .map((r) =>
      [
        r.clientName.replace(/[;\r\n]+/g, " "),
        date(r.issueDate),
        amount(r.grandTotalMilli),
        r.number,
        date(r.dueDate),
        amount(r.vatMilli),
        amount(r.totalMilli),
        amount(r.openingBalanceMilli),
        "",
        "",
        "",
        "",
        "Administravimo paslaugos",
        "",
        "",
        "1",
        "",
        "",
        "5001",
        "PVM1",
        "",
        "LT",
      ].join(";")
    )
    .join("\r\n");
  return win1257(text);
}

// Windows-1257 (Baltic) above ASCII: the letters and marks that can occur in names.
const CP1257: Record<string, number> = {
  "„": 0x84, "“": 0x93, "”": 0x94, "–": 0x96, "—": 0x97, "’": 0x92, "‘": 0x91, "€": 0x80, " ": 0xa0,
  Ø: 0xa8, ø: 0xb8, Æ: 0xaf, æ: 0xbf, "«": 0xab, "»": 0xbb, "°": 0xb0,
  Ą: 0xc0, Į: 0xc1, Ā: 0xc2, Ć: 0xc3, Ä: 0xc4, Å: 0xc5, Ę: 0xc6, Ē: 0xc7, Č: 0xc8, É: 0xc9, Ź: 0xca, Ė: 0xcb,
  Ģ: 0xcc, Ķ: 0xcd, Ī: 0xce, Ļ: 0xcf, Š: 0xd0, Ń: 0xd1, Ņ: 0xd2, Ó: 0xd3, Ō: 0xd4, Õ: 0xd5, Ö: 0xd6, "×": 0xd7,
  Ų: 0xd8, Ł: 0xd9, Ś: 0xda, Ū: 0xdb, Ü: 0xdc, Ż: 0xdd, Ž: 0xde, ß: 0xdf,
  ą: 0xe0, į: 0xe1, ā: 0xe2, ć: 0xe3, ä: 0xe4, å: 0xe5, ę: 0xe6, ē: 0xe7, č: 0xe8, é: 0xe9, ź: 0xea, ė: 0xeb,
  ģ: 0xec, ķ: 0xed, ī: 0xee, ļ: 0xef, š: 0xf0, ń: 0xf1, ņ: 0xf2, ó: 0xf3, ō: 0xf4, õ: 0xf5, ö: 0xf6, "÷": 0xf7,
  ų: 0xf8, ł: 0xf9, ś: 0xfa, ū: 0xfb, ü: 0xfc, ż: 0xfd, ž: 0xfe,
};

export function win1257(text: string): Uint8Array {
  const out: number[] = [];
  for (const ch of text.normalize("NFC")) {
    const c = ch.codePointAt(0)!;
    if (c < 0x80) out.push(c);
    else out.push(CP1257[ch] ?? CP1257[ch.normalize("NFD")[0]] ?? 0x3f);
  }
  return Uint8Array.from(out);
}
