import { PrismaClient } from "@prisma/client";
import bcrypt from "bcryptjs";
import { DEFAULT_ROLES, SYSTEM_ADMIN_ROLE_NAME } from "../src/lib/permissions";

const prisma = new PrismaClient();

async function main() {
  const existing = await prisma.organization.findUnique({ where: { slug: "demo" } });
  if (existing) {
    console.log("Demo organizacija jau egzistuoja, praleidžiama.");
    return;
  }

  const organization = await prisma.organization.create({
    data: { name: "Pastatai Demo", slug: "demo" },
  });
  await prisma.company.createMany({
    data: [
      { organizationId: organization.id, name: "UAB Ka29", sortOrder: 0 },
      { organizationId: organization.id, name: "UAB Romvista", sortOrder: 1 },
    ],
  });
  // Invoice lines of each company, in order (as the migration sets them up).
  const [ka29, romvista] = await Promise.all(
    ["UAB Ka29", "UAB Romvista"].map((name) =>
      prisma.company.findUniqueOrThrow({ where: { organizationId_name: { organizationId: organization.id, name } } })
    )
  );
  await prisma.companyService.createMany({
    data: [
      { companyId: ka29.id, sortOrder: 1, service: "ELECTRICITY", name: "Elektra", unitLabel: "kWh", basis: "CONSUMPTION", scope: "UNIT_LINE", priceDecimals: 3 },
      { companyId: ka29.id, sortOrder: 2, service: "POWER_FEE", name: "Galios dedamoji", unitLabel: "vnt", basis: "MONTHLY", scope: "ELECTRICITY", priceMicro: 27_450_000 },
      { companyId: ka29.id, sortOrder: 3, service: "COLD_WATER", name: "Šaltas vanduo", unitLabel: "m³", basis: "CONSUMPTION", scope: "UNIT_LINE" },
      { companyId: ka29.id, sortOrder: 4, service: "HOT_WATER", name: "Karštas vanduo", unitLabel: "m³", basis: "CONSUMPTION", scope: "UNIT_LINE" },
      { companyId: ka29.id, sortOrder: 5, service: "HEATING", name: "Šildymas", unitLabel: "kWh", basis: "CONSUMPTION", scope: "UNIT_LINE", priceDecimals: 3 },
      { companyId: ka29.id, sortOrder: 6, service: "METER_FEE", name: "Skaitiklio mokestis", unitLabel: "mėn.", basis: "MONTHLY", scope: "UNIT_LINE" },
      { companyId: romvista.id, sortOrder: 1, service: "ADMINISTRATION", name: "Administravimo paslaugos", unitLabel: "m²", basis: "AREA", scope: "ALL", priceMicro: 350_000 },
      { companyId: romvista.id, sortOrder: 2, service: "PARK_MAINTENANCE", name: "Parko priežiūra ir ekspl.", unitLabel: "m²", basis: "AREA", scope: "ALL", priceMicro: 120_000 },
      { companyId: romvista.id, sortOrder: 3, service: "LIFT_MAINTENANCE", name: "Lifto priežiūra ir ekspl.", unitLabel: "m²", basis: "AREA", scope: "ALL", priceMicro: 100_000 },
      { companyId: romvista.id, sortOrder: 4, service: "COMMON_ELECTRICITY", name: "Elektra bendroms reikmėms", unitLabel: "m²", basis: "AREA", scope: "ALL", priceDecimals: 4 },
      { companyId: romvista.id, sortOrder: 5, service: "COMMON_HEATING", name: "Šildymas bendroms reikmėms", unitLabel: "m²", basis: "AREA", scope: "ALL", priceDecimals: 4 },
    ],
  });

  const roles = await Promise.all(
    DEFAULT_ROLES.map((role) =>
      prisma.role.create({ data: { ...role, organizationId: organization.id } })
    )
  );
  const adminRole = roles.find((r) => r.name === SYSTEM_ADMIN_ROLE_NAME)!;
  const managerRole = roles.find((r) => r.name === "Pastato valdytojas")!;
  const responsibleRole = roles.find((r) => r.name === "Atsakingas asmuo")!;

  const passwordHash = await bcrypt.hash("Demo12345!", 12);

  await prisma.user.create({
    data: {
      organizationId: organization.id,
      roleId: adminRole.id,
      name: "Sistemos administratorius",
      email: "admin@demo.lt",
      passwordHash,
    },
  });

  const manager = await prisma.user.create({
    data: {
      organizationId: organization.id,
      roleId: managerRole.id,
      name: "Jonas Jonaitis",
      email: "jonas@demo.lt",
      passwordHash,
    },
  });

  const responsible = await prisma.user.create({
    data: {
      organizationId: organization.id,
      roleId: responsibleRole.id,
      name: "Rasa Kazlauskienė",
      email: "rasa@demo.lt",
      passwordHash,
    },
  });

  const buildingDefs = [
    { name: "Ąžuolų g. 12", address: "Ąžuolų g. 12", city: "Vilnius", unitCount: 6 },
    { name: "Žalgirio g. 48", address: "Žalgirio g. 48", city: "Vilnius", unitCount: 8 },
    { name: "Savanorių pr. 25", address: "Savanorių pr. 25", city: "Kaunas", unitCount: 5 },
  ];

  for (const [i, def] of buildingDefs.entries()) {
    const building = await prisma.building.create({
      data: { organizationId: organization.id, name: def.name, address: def.address, city: def.city },
    });

    await prisma.buildingAccess.createMany({
      data: [
        { userId: manager.id, buildingId: building.id },
        ...(i === 0 ? [{ userId: responsible.id, buildingId: building.id }] : []),
      ],
    });

    const now = new Date();
    const year = now.getFullYear();
    const month = now.getMonth() + 1;

    for (let n = 1; n <= def.unitCount; n++) {
      const unit = await prisma.unit.create({
        data: {
          buildingId: building.id,
          number: String(n),
          floor: Math.ceil(n / 2),
          area: 43 + n * 7.2,
        },
      });

      // A realistic mix: most units submitted, a couple partial/empty.
      if (n <= def.unitCount - 2) {
        await prisma.meterReading.create({
          data: {
            unitId: unit.id,
            year,
            month,
            coldWater: Math.round((128 + n * 4.3) * 10) / 10,
            hotWater: Math.round((64.2 + n * 1.3) * 10) / 10,
            heating: Math.round((2.47 + n * 0.42) * 100) / 100,
            electricity: 154 + n * 38,
            status: "SUBMITTED",
            submittedById: responsible.id,
            submittedAt: now,
          },
        });
      } else if (n === def.unitCount - 1) {
        await prisma.meterReading.create({
          data: {
            unitId: unit.id,
            year,
            month,
            coldWater: 88.5,
            hotWater: 42.1,
            status: "DRAFT",
          },
        });
      }
    }
  }

  console.log("Demo duomenys sukurti.");
  console.log("Prisijungimas: admin@demo.lt / Demo12345!");
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
