import type { Supplier } from "@prisma/client";

export const SUPPLIERS: Array<{ id: Supplier; name: string; what: string }> = [
  { id: "ESO", name: "ESO", what: "elektros persiuntimas" },
  { id: "ENEFIT", name: "Enefit", what: "elektros tiekimas" },
  { id: "MIESTO_GIJOS", name: "Miesto gijos", what: "šildymas ir karštas vanduo" },
  { id: "VILNIAUS_VANDENYS", name: "Vilniaus vandenys", what: "šaltas vanduo" },
];

export const supplierName = (s: Supplier) => SUPPLIERS.find((x) => x.id === s)?.name ?? s;
