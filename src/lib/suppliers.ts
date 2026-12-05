import type { Supplier } from "@prisma/client";

export const SUPPLIERS: Array<{ id: Supplier; name: string; what: string }> = [
  { id: "ESO", name: "ESO", what: "elektros persiuntimas" },
  { id: "ENEFIT", name: "Enefit", what: "elektros tiekimas" },
  { id: "MIESTO_GIJOS", name: "Miesto gijos", what: "šildymas ir karštas vanduo" },
  { id: "VILNIAUS_VANDENYS", name: "Vilniaus vandenys", what: "šaltas vanduo" },
];

export const supplierName = (s: Supplier) => SUPPLIERS.find((x) => x.id === s)?.name ?? s;

/** Miesto gijos bill heat in kWh, Vilniaus vandenys water in m³. */
export const QUANTITY_UNIT: Partial<Record<Supplier, string>> = { MIESTO_GIJOS: "kWh", VILNIAUS_VANDENYS: "m³" };

/** Where an invoice's PDF is kept in B2. */
export function supplierPdfKey(buildingId: string, supplier: Supplier, year: number, month: number, number: string | null) {
  const slug = number ? `_${number.replace(/[^\w-]+/g, "-")}` : "";
  return `suppliers/${buildingId}/${supplier.toLowerCase()}/${year}-${String(month).padStart(2, "0")}${slug}_${Date.now()}.pdf`;
}

/** The ESO statement and invoice may differ by rounding: up to 5 ct is a match. */
export const ESO_TOLERANCE_MILLI = 50;
