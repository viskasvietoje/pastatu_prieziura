export type ReadingState = "ok" | "pending" | "empty";

type Value = string | number | null | undefined;

const isFilled = (v: Value) => v !== null && v !== undefined && String(v).trim() !== "";

/**
 * A month is complete when cold and hot water (and electricity, for units
 * where we track it) are in. Heating is optional: when it is left empty the
 * meter is taken to be unchanged since the last known reading (e.g. summer).
 */
export function readingState(
  r: { coldWater: Value; hotWater: Value; heating: Value; electricity: Value },
  trackElectricity: boolean
): ReadingState {
  const required = [r.coldWater, r.hotWater, ...(trackElectricity ? [r.electricity] : [])];
  if (required.every(isFilled)) return "ok";
  // Heating alone doesn't make a month "started": it is optional.
  if ([r.coldWater, r.hotWater, r.electricity].some(isFilled)) return "pending";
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
