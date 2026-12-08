import { prisma } from "@/lib/prisma";
import { occupantFor, sortOccupants } from "@/lib/occupants";

/**
 * A payer's name as the bank writes it, reduced for comparison: only the part
 * before the first comma (the bank sometimes appends the address), no
 * diacritics, spaces or punctuation — banks drop accents and join words.
 */
export function normalizePayer(raw: string): string {
  const name = raw.split(",")[0] ?? raw;
  return name
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

export type PayerMatch = {
  unitId: string;
  buildingId: string;
  /** Set when the payer is a former/other owner or tenant than the one responsible on the date. */
  occupantId: string | null;
  how: "alias" | "name";
};

type Target = { unitId: string; buildingId: string; occupantIds: Set<string> };

/** null in a map = ambiguous (several units) — better unassigned than wrong. */
function put(map: Map<string, Target | null>, key: string, unitId: string, buildingId: string, occupantId: string | null) {
  if (!key) return;
  const t = map.get(key);
  if (t === null) return;
  if (t && t.unitId !== unitId) {
    map.set(key, null);
    return;
  }
  const target = t ?? { unitId, buildingId, occupantIds: new Set<string>() };
  if (occupantId) target.occupantIds.add(occupantId);
  map.set(key, target);
}

/**
 * Recognises payers by, in order: a learnt alias (exact, then normalised), the
 * name of an owner or tenant of a unit (either word order). Covers every
 * building the user may act on — one bank account can serve several.
 */
export async function loadPayerMatcher(organizationId: string, buildingIds: "all" | string[]) {
  const building = { organizationId, ...(buildingIds === "all" ? {} : { id: { in: buildingIds } }) };
  const [units, aliases] = await Promise.all([
    prisma.unit.findMany({
      where: { building, meterOfUnitId: null },
      select: {
        id: true,
        buildingId: true,
        ownerName: true,
        occupants: { select: { id: true, name: true, fromYear: true, fromMonth: true } },
      },
    }),
    prisma.payerAlias.findMany({ where: { building }, select: { name: true, unitId: true, buildingId: true } }),
  ]);

  const exact = new Map<string, Target | null>();
  const aliasNorm = new Map<string, Target | null>();
  const people = new Map<string, Target | null>();
  for (const a of aliases) {
    put(exact, a.name, a.unitId, a.buildingId, null);
    put(aliasNorm, normalizePayer(a.name), a.unitId, a.buildingId, null);
  }
  const occupantsOf = new Map<string, ReturnType<typeof sortOccupants<{ id: string; fromYear: number; fromMonth: number }>>>();
  for (const u of units) {
    occupantsOf.set(u.id, sortOccupants(u.occupants));
    const names: Array<[string, string | null]> = [
      ...u.occupants.filter((o) => o.name).map((o) => [o.name!, o.id] as [string, string]),
      ...(u.ownerName ? [[u.ownerName, null] as [string, null]] : []),
    ];
    for (const [name, occupantId] of names) {
      const words = name.split(",")[0].trim().split(/\s+/).filter(Boolean);
      put(people, normalizePayer(words.join(" ")), u.id, u.buildingId, occupantId);
      if (words.length >= 2) put(people, normalizePayer([...words].reverse().join(" ")), u.id, u.buildingId, occupantId);
    }
  }

  return {
    match(payer: string | null, date: string): PayerMatch | null {
      if (!payer?.trim()) return null;
      const norm = normalizePayer(payer);
      const alias = exact.get(payer.trim()) ?? aliasNorm.get(norm);
      if (alias) return { unitId: alias.unitId, buildingId: alias.buildingId, occupantId: null, how: "alias" };
      const person = people.get(norm);
      if (!person) return null;
      // A former owner paying an old debt: the payment is theirs, not of whoever holds the unit that day.
      let occupantId: string | null = null;
      if (person.occupantIds.size === 1) {
        const [only] = person.occupantIds;
        const sorted = occupantsOf.get(person.unitId) ?? [];
        const responsible = sorted.length ? occupantFor(sorted, Number(date.slice(0, 4)), Number(date.slice(5, 7))) : null;
        if (responsible && responsible.id !== only) occupantId = only;
      }
      return { unitId: person.unitId, buildingId: person.buildingId, occupantId, how: "name" };
    },
  };
}
