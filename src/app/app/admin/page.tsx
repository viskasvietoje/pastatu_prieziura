import Link from "next/link";
import type { Prisma } from "@prisma/client";
import { requireUser } from "@/lib/current-user";
import { prisma } from "@/lib/prisma";
import { ACTION_CATEGORIES, ACTION_LABELS } from "@/lib/audit";
import { AdminTabs } from "./admin-tabs";

const PAGE_SIZE = 50;

type SearchParams = { q?: string; user?: string; category?: string; from?: string; to?: string; page?: string };

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Midnight in Vilnius for a YYYY-MM-DD date, as a UTC instant. */
function vilniusMidnight(date: string) {
  const guess = new Date(`${date}T00:00:00Z`);
  const local = new Date(guess.toLocaleString("en-US", { timeZone: "Europe/Vilnius" }));
  const utc = new Date(guess.toLocaleString("en-US", { timeZone: "UTC" }));
  return new Date(guess.getTime() - (local.getTime() - utc.getTime()));
}

const timeFmt = new Intl.DateTimeFormat("lt-LT", {
  timeZone: "Europe/Vilnius",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
});

const CATEGORY_CLASS: Record<string, string> = {
  auth: "cat-auth",
  building: "cat-building",
  unit: "cat-unit",
  reading: "cat-reading",
  user: "cat-user",
  role: "cat-role",
  import: "cat-import",
};

export default async function AdminPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const user = await requireUser();
  if (!user.permissions.canViewAuditLog) {
    return (
      <>
        <h1>Administratoriaus panelė</h1>
        <div className="muted">Ši sritis prieinama tik administratoriui.</div>
      </>
    );
  }

  const sp = await searchParams;
  const q = (sp.q ?? "").trim();
  const userFilter = sp.user ?? "";
  const category = sp.category && ACTION_CATEGORIES[sp.category] ? sp.category : "";
  const from = sp.from && DATE_RE.test(sp.from) ? sp.from : "";
  const to = sp.to && DATE_RE.test(sp.to) ? sp.to : "";
  const page = Math.max(1, Number(sp.page) || 1);

  const where: Prisma.AuditLogWhereInput = { organizationId: user.organizationId };
  if (q) {
    where.OR = [
      { summary: { contains: q, mode: "insensitive" } },
      { actorName: { contains: q, mode: "insensitive" } },
    ];
  }
  if (userFilter === "system") where.userId = null;
  else if (userFilter) where.userId = userFilter;
  if (category) where.action = { startsWith: `${category}.` };
  if (from || to) {
    where.createdAt = {};
    if (from) where.createdAt.gte = vilniusMidnight(from);
    if (to) {
      const next = new Date(`${to}T00:00:00Z`);
      next.setUTCDate(next.getUTCDate() + 1);
      where.createdAt.lt = vilniusMidnight(next.toISOString().slice(0, 10));
    }
  }

  const [total, logs, users] = await Promise.all([
    prisma.auditLog.count({ where }),
    prisma.auditLog.findMany({
      where,
      orderBy: { createdAt: "desc" },
      skip: (page - 1) * PAGE_SIZE,
      take: PAGE_SIZE,
      include: { user: { select: { email: true } } },
    }),
    prisma.user.findMany({
      where: { organizationId: user.organizationId },
      select: { id: true, name: true, email: true },
      orderBy: { name: "asc" },
    }),
  ]);

  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const pageHref = (p: number) => {
    const params = new URLSearchParams();
    if (q) params.set("q", q);
    if (userFilter) params.set("user", userFilter);
    if (category) params.set("category", category);
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    if (p > 1) params.set("page", String(p));
    const s = params.toString();
    return s ? `/app/admin?${s}` : "/app/admin";
  };
  const filtersActive = Boolean(q || userFilter || category || from || to);

  return (
    <>
      <h1>Administratoriaus panelė</h1>
      <AdminTabs active="log" />
      <div className="muted" style={{ marginBottom: 16 }}>
        Veiksmų žurnalas: kas, ką ir kada padarė sistemoje.
      </div>

      <div className="panel">
        <div className="panel-title">
          <h3>Veiksmų žurnalas</h3>
          <span className="muted">
            Rasta įrašų: <strong>{total}</strong>
          </span>
        </div>

        <form className="filters" method="get" action="/app/admin">
          <div className="field" style={{ flex: "1 1 240px" }}>
            <label htmlFor="q">Paieška</label>
            <input
              id="q"
              name="q"
              type="search"
              defaultValue={q}
              placeholder="Buto nr., objektas, vartotojas, reikšmė…"
            />
          </div>
          <div className="field">
            <label htmlFor="user">Vartotojas</label>
            <select id="user" name="user" defaultValue={userFilter}>
              <option value="">Visi</option>
              {users.map((u) => (
                <option key={u.id} value={u.id}>
                  {u.name} ({u.email})
                </option>
              ))}
              <option value="system">Sistema / importai</option>
            </select>
          </div>
          <div className="field">
            <label htmlFor="category">Veiksmo tipas</label>
            <select id="category" name="category" defaultValue={category}>
              <option value="">Visi</option>
              {Object.entries(ACTION_CATEGORIES).map(([key, label]) => (
                <option key={key} value={key}>
                  {label}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label htmlFor="from">Nuo</label>
            <input id="from" name="from" type="date" defaultValue={from} />
          </div>
          <div className="field">
            <label htmlFor="to">Iki</label>
            <input id="to" name="to" type="date" defaultValue={to} />
          </div>
          <button type="submit" className="btn primary">
            Filtruoti
          </button>
          {filtersActive && (
            <Link href="/app/admin" className="btn">
              Išvalyti
            </Link>
          )}
        </form>

        <div className="scroll">
          <table className="audit-table">
            <thead>
              <tr>
                <th>Laikas</th>
                <th>Vartotojas</th>
                <th>Veiksmas</th>
                <th>Aprašymas</th>
              </tr>
            </thead>
            <tbody>
              {logs.length === 0 ? (
                <tr>
                  <td colSpan={4} style={{ padding: 24, textAlign: "center" }}>
                    {filtersActive ? "Pagal šiuos filtrus įrašų nėra." : "Žurnale dar nėra įrašų."}
                  </td>
                </tr>
              ) : (
                logs.map((log) => {
                  const cat = log.action.split(".")[0];
                  return (
                    <tr key={log.id}>
                      <td className="audit-time">{timeFmt.format(log.createdAt)}</td>
                      <td>
                        <strong>{log.actorName}</strong>
                        {log.user?.email && <div className="muted">{log.user.email}</div>}
                      </td>
                      <td>
                        <span className={`audit-tag ${CATEGORY_CLASS[cat] ?? ""}`}>
                          {ACTION_LABELS[log.action] ?? log.action}
                        </span>
                      </td>
                      <td className="audit-summary">{log.summary}</td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {pages > 1 && (
          <div className="foot">
            <span className="muted">
              Puslapis {page} iš {pages}
            </span>
            <div style={{ display: "flex", gap: 8 }}>
              {page > 1 ? (
                <Link href={pageHref(page - 1)} className="btn">
                  ← Naujesni
                </Link>
              ) : null}
              {page < pages ? (
                <Link href={pageHref(page + 1)} className="btn">
                  Senesni →
                </Link>
              ) : null}
            </div>
          </div>
        )}
      </div>
    </>
  );
}
