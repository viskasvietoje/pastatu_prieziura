import Link from "next/link";
import { requireUser } from "@/lib/current-user";
import { prisma } from "@/lib/prisma";
import { buildingWhere, reportingYearMonth } from "@/lib/scope";
import { MONTHS_LT } from "@/lib/readings";
import { ObjectsIcon } from "@/components/icons";

export default async function OverviewPage() {
  const user = await requireUser();
  const { year, month } = reportingYearMonth();

  const buildings = await prisma.building.findMany({
    where: buildingWhere(user),
    include: { _count: { select: { units: true } } },
    orderBy: { createdAt: "asc" },
  });

  const userCount = await prisma.user.count({ where: { organizationId: user.organizationId } });

  const stats = await Promise.all(
    buildings.map(async (b) => {
      const submitted = await prisma.meterReading.count({
        where: {
          year,
          month,
          status: { in: ["SUBMITTED", "APPROVED"] },
          unit: { buildingId: b.id },
        },
      });
      const unitsCount = b._count.units;
      const pct = unitsCount === 0 ? 0 : Math.round((submitted / unitsCount) * 100);
      return { ...b, unitsCount, submitted, pct };
    })
  );

  const totalUnits = stats.reduce((a, b) => a + b.unitsCount, 0);
  const totalSubmitted = stats.reduce((a, b) => a + b.submitted, 0);

  return (
    <>
      <h1>Valdymo skydelis</h1>
      <div className="muted">Bendra administruojamų objektų būklė</div>

      <div className="metrics">
        <div className="metric">
          <div className="label">Objektai</div>
          <strong>{stats.length}</strong>
        </div>
        <div className="metric">
          <div className="label">Patalpos</div>
          <strong>{totalUnits}</strong>
        </div>
        <div className="metric">
          <div className="label">Vartotojai</div>
          <strong>{userCount}</strong>
        </div>
      </div>

      <div className="panel spaced">
        <div className="panel-title">
          <h3>Objektų apžvalga</h3>
          <span className="muted">
            {MONTHS_LT[month - 1]} {year} · {totalSubmitted} / {totalUnits} pateikta
          </span>
        </div>

        {stats.length === 0 && (
          <div style={{ padding: 32, textAlign: "center", color: "#788597" }}>
            Dar nėra pridėtų objektų.{" "}
            <Link href="/app/objects" className="link-btn">
              Pridėkite pirmąjį objektą
            </Link>
            .
          </div>
        )}

        {stats.map((b) => (
          <div className="obj" key={b.id}>
            {b.logoDataUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={b.logoDataUrl} alt="" className="objicon" style={{ objectFit: "contain" }} />
            ) : (
              <div className="objicon">
                <ObjectsIcon />
              </div>
            )}
            <div className="grow">
              <strong>{b.name}</strong>
              <div className="muted">
                {b.city} · {b.unitsCount} patalpos
              </div>
              <div className="progress">
                <div style={{ width: `${b.pct}%` }} />
              </div>
            </div>
            <strong>{b.pct}%</strong>
            <Link href={`/app/objects/${b.id}/readings`} className="btn">
              Atidaryti
            </Link>
          </div>
        ))}
      </div>
    </>
  );
}
