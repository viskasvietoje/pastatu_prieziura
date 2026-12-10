import { round4 } from "./common-electricity";

/**
 * Common heating per m² (Romvista's „Šildymas bendroms reikmėms“).
 *
 * From 2026-11 on:
 *   (Miesto gijos invoice without VAT − every apartment's heating by its meter × the heating price) ÷ building area
 * Every apartment counts, the developer's too: their heat is not the residents' to pay.
 *
 * Until 2026-10, as the old billing system worked it out:
 *   (Miesto gijos invoice without VAT − the apartment invoices' „Šildymas“ lines) ÷ building area
 *
 * Kept in micro-euros per m², rounded to 4 decimals.
 */
export const COMMON_HEATING_NEW_FROM = 2026 * 12 + 11 - 1; // MonthKey of 2026-11

export type CommonHeatingInputs = {
  /** The month's Miesto gijos invoice, without VAT. */
  supplierNetMilli: number | null;
  area: number | null;
  /** From 2026-11: by every apartment's heating meter. */
  byReadings: boolean;
  /** Until 2026-10: sum of the „Šildymas“ lines on the month's apartment invoices, without VAT. */
  apartmentsMilli: number;
  /** How many apartment invoices the month has, and how many have a „Šildymas“ line. */
  invoices: number;
  heatingLines: number;
  /** From 2026-11: every apartment's heating that month (meter difference) and how many apartments. */
  readingsQty: number;
  readingUnits: number;
  /** Apartments with last month's heating reading but none this month. */
  missingUnits: number;
  /** The month's heating price (Tarifai → Šildymas), micro-euros per unit. */
  heatingPriceMicro: number | null;
};

/** What the apartments' own heating comes to, m€ (null: not known yet). */
function apartmentsHeatingMilli(e: CommonHeatingInputs): number | null {
  if (!e.byReadings) return e.invoices === 0 ? null : e.apartmentsMilli;
  if (e.heatingPriceMicro === null || e.readingUnits === 0 || e.missingUnits > 0) return null;
  return Math.round((e.readingsQty * e.heatingPriceMicro) / 1000);
}

/** null while something is missing or the result would be negative. */
export function commonHeatingMicro(e: CommonHeatingInputs): number | null {
  const apartments = apartmentsHeatingMilli(e);
  if (e.supplierNetMilli === null || apartments === null || !e.area || e.area <= 0) return null;
  const v = round4(((e.supplierNetMilli - apartments) * 1000) / e.area);
  return v < 0 ? null : v;
}

const n = (v: number, digits = 0) => v.toLocaleString("lt-LT", { minimumFractionDigits: digits, maximumFractionDigits: Math.max(digits, 2) });

/** "(Miesto gijos 4 640,72 € − butų šildymas 43 334 × 0,0817 € = 3 540,39 € (113 butai)) ÷ 4 320 m² = 0,2547 €/m²" */
export function commonHeatingExplain(e: CommonHeatingInputs): string {
  if (e.supplierNetMilli === null) return "Miesto gijų sąskaitos už šį mėnesį dar nėra (Tiekėjai).";
  let apartments: string;
  if (e.byReadings) {
    if (e.heatingPriceMicro === null) return "Nėra šio mėnesio šildymo kainos (Tarifai → Šildymas).";
    if (e.readingUnits === 0) return "Nėra butų šildymo rodmenų už šį ir praėjusį mėnesį (Rodmenys).";
    if (e.missingUnits > 0) return `Trūksta ${e.missingUnits} butų šio mėnesio šildymo rodmenų (Rodmenys) — bendras šildymas skaičiuojamas iš visų butų rodmenų.`;
    apartments = `butų šildymas ${n(e.readingsQty, 3)} × ${n(e.heatingPriceMicro / 1e6, 4)} € = ${n((apartmentsHeatingMilli(e) ?? 0) / 1000, 2)} € (${e.readingUnits} butai)`;
  } else {
    if (e.invoices === 0) return "Butų sąskaitos už šį mėnesį dar neišrašytos — bendras šildymas skaičiuojamas iš jų „Šildymas“ sumų.";
    apartments = `butų šildymas ${n(e.apartmentsMilli / 1000, 2)} € (${e.heatingLines} iš ${e.invoices} sąsk.)`;
  }
  const text = `(Miesto gijos ${n(e.supplierNetMilli / 1000, 2)} € − ${apartments}) ÷ ${e.area ? n(e.area) : "—"} m²`;
  const v = commonHeatingMicro(e);
  if (v === null && e.area) return `${text} — neigiamas: butų šildymas didesnis nei Miesto gijų sąskaita. Patikrinkite sumas.`;
  return `${text} = ${v === null ? "—" : n(v / 1e6, 4)} €/m²`;
}
