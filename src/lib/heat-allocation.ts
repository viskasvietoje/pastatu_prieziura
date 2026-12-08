/**
 * AB „Miesto gijos“ invoice detail („detalizacija“): one block per flat or
 * premises, headed by its address, area and unique number, e.g.
 *
 *   Eišiškių pl. 47-304, Vilnius, Plotas 34,14 m², Unik. Nr. 4400-4937-3286:1846
 *   Butui (patalpoms) šildyti suvartotas šilumos kiekis    kWh   174,0000   0,0599   10,42
 *   Priskirtas šilumos kiekis karštam vandeniui paruošti   kWh   204,0000   0,0599   12,22
 *
 * The amounts of heat (kWh) are given to the unit with that unique number.
 */

export type HeatBlock = {
  uniqueNumber: string;
  address: string;
  area: number | null;
  heatingKwh: number | null;
  hotWaterHeatKwh: number | null;
  commonKwh: number | null;
  lossesKwh: number | null;
};

/** "4400-4937-3286:1846" and "4400- 4937-3286:1846" alike. */
export const uniqueKey = (s: string) => s.replace(/\D/g, "");

const ltNumber = (s: string) => Number(s.replace(/[\s ]/g, "").replace(",", "."));
const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase();

export function parseHeatAllocations(text: string): HeatBlock[] {
  const lines = text.replace(/ /g, " ").split("\n");
  const blocks = new Map<string, HeatBlock>();
  let current: HeatBlock | null = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const head = /^\s*(.*?),?\s*Plotas\s+([\d\s]+(?:,\d+)?)\s*m²,?\s*Unik\.\s*Nr\.?\s*(.*)$/.exec(line);
    if (head) {
      let nr = head[3].trim();
      // The number can wrap onto the next line.
      const next = lines[i + 1]?.trim() ?? "";
      if (!/:\d+/.test(nr) && /^[\d\s-]*:\d+/.test(next)) nr += next;
      const key = uniqueKey(nr);
      current = key.length >= 8 ? { uniqueNumber: nr.replace(/\s+/g, ""), address: head[1].trim().replace(/,$/, ""), area: ltNumber(head[2]), heatingKwh: null, hotWaterHeatKwh: null, commonKwh: null, lossesKwh: null } : null;
      // The detail can repeat a block: the first one counts.
      if (current && blocks.has(key)) current = null;
      else if (current) blocks.set(key, current);
      continue;
    }
    if (!current) continue;
    if (/Iš viso,? Eur/i.test(line)) {
      current = null;
      continue;
    }
    const m = /^\s*(.+?)\s{2,}(kWh|MWh)\s+([\d\s ]+(?:,\d+)?)\s{2,}/.exec(line);
    if (!m) continue;
    const kwh = ltNumber(m[3]) * (m[2] === "MWh" ? 1000 : 1);
    const name = fold(m[1]);
    const add = (k: "heatingKwh" | "hotWaterHeatKwh" | "commonKwh" | "lossesKwh") => {
      current![k] = Math.round(((current![k] ?? 0) + kwh) * 10000) / 10000;
    };
    if (/karst\w* vanden/.test(name)) add("hotWaterHeatKwh");
    else if (/bendr/.test(name)) add("commonKwh");
    else if (/nuostol/.test(name)) add("lossesKwh");
    else if (/sildy/.test(name)) add("heatingKwh");
  }
  return [...blocks.values()];
}
