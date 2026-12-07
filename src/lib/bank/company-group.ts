import { prisma } from "@/lib/prisma";

/**
 * One legal entity billing in several buildings (UAB Romvista: Monopolio Namai
 * and Fontanų Namai) is one company per building, all paid into the same
 * collection account. A statement uploaded in either building is the same
 * statement: its lines are matched to units of all those buildings, and each
 * payment goes to the company of its unit's building.
 */
export type CompanyGroup = {
  /** The companies of the same legal entity (same Įm.k.), oldest first. */
  members: Array<{ id: string; buildingId: string | null }>;
  /** The oldest one: statement line keys use it, so uploading in either building is one upload. */
  canonicalId: string;
  /** The buildings it bills in; "all" when one of them has no building. */
  buildingIds: "all" | string[];
  /** Whose payment it is when the unit is in this building. */
  companyFor(buildingId: string): string | null;
};

export async function companyGroup(
  organizationId: string,
  company: { id: string; legalCode: string | null; buildingId: string | null }
): Promise<CompanyGroup> {
  const members = company.legalCode
    ? await prisma.company.findMany({
        where: { organizationId, legalCode: company.legalCode },
        select: { id: true, buildingId: true },
        orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      })
    : [{ id: company.id, buildingId: company.buildingId }];
  if (!members.some((m) => m.id === company.id)) members.push({ id: company.id, buildingId: company.buildingId });
  const buildingIds = members.some((m) => m.buildingId === null) ? "all" : [...new Set(members.map((m) => m.buildingId!))];
  return {
    members,
    canonicalId: members[0].id,
    buildingIds,
    companyFor(buildingId) {
      if (company.buildingId === buildingId) return company.id;
      return members.find((m) => m.buildingId === buildingId)?.id ?? (company.buildingId === null ? company.id : members.find((m) => m.buildingId === null)?.id ?? null);
    },
  };
}

/** The user's buildings within the group's. */
export function groupBuildings(group: CompanyGroup, accessible: "all" | string[]): "all" | string[] {
  if (group.buildingIds === "all") return accessible;
  if (accessible === "all") return group.buildingIds;
  return group.buildingIds.filter((id) => accessible.includes(id));
}
