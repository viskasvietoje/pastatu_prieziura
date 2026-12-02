import type { MeterReading } from "@prisma/client";

export type ReadingState = "ok" | "pending" | "empty";

type ReadingLike = Pick<MeterReading, "coldWater" | "hotWater" | "heating" | "electricity"> | null;

export function readingState(reading: ReadingLike): ReadingState {
  if (!reading) return "empty";
  const values = [reading.coldWater, reading.hotWater, reading.heating, reading.electricity];
  if (values.every((v) => v !== null && v !== undefined)) return "ok";
  if (values.some((v) => v !== null && v !== undefined)) return "pending";
  return "empty";
}

export const READING_STATE_LABEL: Record<ReadingState, string> = {
  ok: "Užpildyta",
  pending: "Nepilna",
  empty: "Neužpildyta",
};

export const MONTHS_LT = [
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
];
