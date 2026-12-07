/**
 * Creates a company card for a building from a project of the komunalinių
 * sąskaitų sistema: its legal details (name, Įm.k., PVM kodas, address,
 * sender e-mail, bank account) as they are there. Made for UAB E47 in
 * Fontanų Namai (old project of kind „E47“):
 *
 *   npm run import:company -- --legacy-db /app/import/app.db --legacy-project E47 \
 *     --building "Fontanų Namai" [--apply]
 *
 * Without --apply nothing is written: it shows what would be done. A company
 * of that name already in the building is only shown, never changed.
 *
 * UAB E47 rents units out: its invoices are rent invoices (Sąskaitos →
 * „Nuoma“) — NME47 without PVM, NMKE47 with 21 % PVM, numbers padded to four
 * digits („NME47 - 0001“) — written only for the units it has a rent price
 * for (unit card → „Nuomos kaina“). It writes no utility invoices, so the
 * building's other units are never billed by it.
 */
import { DatabaseSync } from "node:sqlite";
import { PrismaClient } from "@prisma/client";

const arg = (name: string) => {
  const i = process.argv.indexOf(`--${name}`);
  return i >= 0 ? process.argv[i + 1] : undefined;
};
const fold = (s: string | null) =>
  (s ?? "")
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** What the card gets beyond the old project's details, per kind of project. */
const PRESETS: Record<string, { email: string; logoUrl: string; filePrefix: string; rentSeriesNoVat: string; rentSeriesVat: string }> = {
  E47: { email: "admi@fontanunamai.lt", logoUrl: "/invoice/e47-logo.svg", filePrefix: "SF E47", rentSeriesNoVat: "NME47", rentSeriesVat: "NMKE47" },
};

type LegacyProject = {
  id: number;
  name: string;
  slug: string | null;
  kind: string;
  companyName: string | null;
  companyCode: string | null;
  vatCode: string | null;
  address: string | null;
  senderEmail: string | null;
  bankAccount: string | null;
};

async function main() {
  const legacyPath = arg("legacy-db");
  const selector = arg("legacy-project") ?? "E47";
  const buildingName = arg("building");
  const apply = process.argv.includes("--apply");
  if (!legacyPath || !buildingName) {
    console.error('Naudojimas: --legacy-db <app.db> [--legacy-project E47] --building "<objektas>" [--apply]');
    process.exit(1);
  }

  const db = new DatabaseSync(legacyPath, { readOnly: true });
  const projects = db
    .prepare(`SELECT id, name, slug, kind, companyName, companyCode, vatCode, address, senderEmail, bankAccount FROM "Project"`)
    .all() as unknown as LegacyProject[];
  db.close();
  const wanted = fold(selector);
  // By id, slug, name — or kind („E47“), when one project has it.
  const byKind = projects.filter((p) => fold(p.kind) === wanted);
  const project =
    projects.find((p) => String(p.id) === selector) ??
    projects.find((p) => p.slug && fold(p.slug) === wanted) ??
    projects.find((p) => fold(p.name) === wanted) ??
    (byKind.length === 1 ? byKind[0] : undefined);
  if (!project) {
    console.error(`Senoje sistemoje projektas „${selector}“ nerastas. Yra: ${projects.map((p) => `${p.id} ${p.slug ?? ""} „${p.name}“ (${p.kind})`).join("; ")}`);
    process.exit(1);
  }
  const preset = PRESETS[project.kind.toUpperCase()];
  if (!preset) {
    console.error(`Projektas „${project.name}“ yra „${project.kind}“ tipo — šiam skriptui žinomi tik: ${Object.keys(PRESETS).join(", ")}.`);
    process.exit(1);
  }
  const name = project.companyName?.trim() || "UAB E47";
  console.log(`Sena sistema: „${project.name}“ (${project.kind}) — ${name}.`);

  const prisma = new PrismaClient();
  try {
    const buildings = (await prisma.building.findMany({ select: { id: true, name: true, organizationId: true } })).filter((b) => fold(b.name) === fold(buildingName));
    if (buildings.length !== 1) {
      console.error(`Rasta ${buildings.length} objektų „${buildingName}“ — reikia lygiai vieno.`);
      process.exit(1);
    }
    const building = buildings[0];
    const existing = await prisma.company.findFirst({ where: { organizationId: building.organizationId, buildingId: building.id, name } });
    if (existing) {
      console.log(`Įmonė ${name} objekte „${building.name}“ jau yra — nekeičiama (Nustatymai → Įmonės).`);
      return;
    }
    const iban = /LT\d{2}(?:\s?\d{4}){4}/i.exec(project.bankAccount ?? "")?.[0].replace(/\s+/g, "").toUpperCase();
    const data = {
      organizationId: building.organizationId,
      buildingId: building.id,
      name,
      sortOrder: 1,
      legalCode: project.companyCode,
      vatCode: project.vatCode,
      address: project.address,
      email: preset.email,
      senderEmail: project.senderEmail,
      bankAccount: project.bankAccount,
      ibans: iban ? [iban] : [],
      logoUrl: preset.logoUrl,
      filePrefix: preset.filePrefix,
      seriesRented: null,
      seriesSold: null,
      vatRented: null,
      vatSold: null,
      rentEnabled: true,
      rentSeriesNoVat: preset.rentSeriesNoVat,
      rentSeriesVat: preset.rentSeriesVat,
    };
    console.log(`Įmonė ${name} bus sukurta objektui „${building.name}“:`);
    console.log(`  Įm.k. ${data.legalCode ?? "—"}, PVM kodas ${data.vatCode ?? "—"}, adresas ${data.address ?? "—"}`);
    console.log(`  Bankas ${data.bankAccount ?? "—"}${iban ? ` (išrašuose atpažįstama ${iban})` : ""}`);
    console.log(`  Kontaktai ${data.email}, siunčiama iš ${data.senderEmail ?? "—"}, logotipas ${data.logoUrl}`);
    console.log(`  Nuomos sąskaitos: ${data.rentSeriesNoVat} (0 % PVM), ${data.rentSeriesVat} (21 % PVM), numeriai „${data.rentSeriesNoVat} - 0001“`);
    const missing = (["legalCode", "vatCode", "address", "senderEmail", "bankAccount"] as const).filter((k) => !data[k]);
    if (missing.length) console.log(`  Senoje sistemoje tušti: ${missing.join(", ")} — įrašykite Nustatymai → Įmonės.`);
    if (apply) {
      const c = await prisma.company.create({ data });
      await prisma.auditLog.create({
        data: {
          organizationId: building.organizationId,
          actorName: "import:company",
          action: "company.create",
          entityType: "company",
          entityId: c.id,
          summary: `${building.name}: įmonė ${name} iš „${project.name}“`,
        },
      });
    }
    console.log(apply ? "\nĮrašyta." : "\nNieko neįrašyta — paleiskite su --apply.");
  } finally {
    await prisma.$disconnect();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
