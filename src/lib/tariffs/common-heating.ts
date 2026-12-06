import { round4 } from "./common-electricity";

/**
 * Common heating per m², as the old billing system worked it out (Romvista Ka29
 * „Šildymas bendroms reikmėms“):
 *
 *   (Miesto gijos invoice without VAT − the apartments' invoices' „Šildymas“ lines) ÷ building area
 *
 * — what the building paid for heat less what the apartments were billed for
 * their own meters. Needs the month's apartment invoices issued first. Kept in
 * micro-euros per m², rounded to 4 decimals.
 */
export type CommonHeatingInputs = {
  /** The month's Miesto gijos invoice, without VAT. */
  supplierNetMilli: number | null;
  /** Sum of the „Šildymas“ lines on the month's apartment invoices, without VAT. */
  apartmentsMilli: number;
  /** How many apartment invoices the month has, and how many have a „Šildymas“ line. */
  invoices: number;
  heatingLines: number;
  area: number | null;
};

/** null while something is missing or the result would be negative. */
export function commonHeatingMicro(e: CommonHeatingInputs): number | null {
  if (e.supplierNetMilli === null || e.invoices === 0 || !e.area || e.area <= 0) return null;
  const v = round4(((e.supplierNetMilli - e.apartmentsMilli) * 1000) / e.area);
  return v < 0 ? null : v;
}

const n = (v: number, digits = 0) => v.toLocaleString("lt-LT", { minimumFractionDigits: digits, maximumFractionDigits: Math.max(digits, 2) });

/** "(Miesto gijos 5 000,00 € − butų šildymas 3 200,00 € (60 sąsk.)) ÷ 4 320 m² = 0,4167 €/m²" */
export function commonHeatingExplain(e: CommonHeatingInputs): string {
  if (e.supplierNetMilli === null) return "Miesto gijų sąskaitos už šį mėnesį dar nėra (Tiekėjai).";
  if (e.invoices === 0) return "Butų sąskaitos už šį mėnesį dar neišrašytos — bendras šildymas skaičiuojamas iš jų „Šildymas“ sumų.";
  const diff = e.supplierNetMilli - e.apartmentsMilli;
  const text =
    `(Miesto gijos ${n(e.supplierNetMilli / 1000, 2)} € − butų šildymas ${n(e.apartmentsMilli / 1000, 2)} € ` +
    `(${e.heatingLines} iš ${e.invoices} sąsk.)) ÷ ${e.area ? n(e.area) : "—"} m²`;
  if (diff < 0) return `${text} — neigiamas: butams išrašyta daugiau, nei sumokėta Miesto gijoms. Patikrinkite sumas.`;
  const v = commonHeatingMicro(e);
  return `${text} = ${v === null ? "—" : n(v / 1e6, 4)} €/m²`;
}
