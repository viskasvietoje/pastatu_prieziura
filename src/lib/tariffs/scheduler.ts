import { prisma } from "@/lib/prisma";
import { externalPrices, lastFinalMonth, saveExternalPrices } from "@/lib/tariffs/sync";

/**
 * Miesto gijos publishes the final price of a month early in the next one.
 * From the 2nd of each month, 12:00 Vilnius time (EET/EEST), the previous
 * month's heating and hot water prices are fetched for every building that
 * uses them (has a heating price in any month). One try a day, between 12:00
 * and 13:00: if the price is not published yet (or the request fails), the
 * next try is the following day at the same time.
 */
const CHECK_EVERY_MS = 10 * 60 * 1000;

function vilniusNow(now = new Date()) {
  const p = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/Vilnius",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const v = (t: string) => Number(p.find((x) => x.type === t)!.value);
  return { year: v("year"), month: v("month"), day: v("day"), hour: v("hour") };
}

/** Vilnius date of the last try, "YYYY-MM-DD". */
let lastAttemptDay = "";
let running = false;

async function tick() {
  const now = vilniusNow();
  const today = `${now.year}-${now.month}-${now.day}`;
  if (now.day < 2 || now.hour !== 12) return;
  if (running || lastAttemptDay === today) return;

  const { year, month } = lastFinalMonth();
  const users = await prisma.tariffMonth.findMany({
    where: { heatingMicro: { not: null } },
    select: { buildingId: true },
    distinct: ["buildingId"],
  });
  if (users.length === 0) return;
  const done = new Set(
    (
      await prisma.tariffMonth.findMany({
        where: { year, month, heatingMicro: { not: null }, hotWaterMicro: { not: null }, buildingId: { in: users.map((u) => u.buildingId) } },
        select: { buildingId: true },
      })
    ).map((t) => t.buildingId)
  );
  const todo = users.map((u) => u.buildingId).filter((id) => !done.has(id));
  if (todo.length === 0) return;

  running = true;
  lastAttemptDay = today;
  try {
    const prices = await externalPrices(year, month);
    for (const buildingId of todo) {
      await saveExternalPrices(buildingId, year, month, prices);
      const b = await prisma.building.findUnique({ where: { id: buildingId }, select: { name: true, organizationId: true } });
      if (b) {
        await prisma.auditLog.create({
          data: {
            organizationId: b.organizationId,
            actorName: "Automatinis atnaujinimas",
            action: "tariff.update",
            entityType: "building",
            entityId: buildingId,
            summary: `${b.name} ${year}-${String(month).padStart(2, "0")}: šildymo ir karšto vandens kainos iš Miesto gijos`,
          },
        });
      }
    }
    console.log(`[tarifai] ${year}-${month}: Miesto gijos kainos atnaujintos (${todo.length} obj.)`);
  } catch (err) {
    console.warn(`[tarifai] ${year}-${month}: Miesto gijos kainų gauti nepavyko, bandoma rytoj 12:00 —`, (err as Error).message);
  } finally {
    running = false;
  }
}

export function startTariffScheduler() {
  const g = globalThis as unknown as { __tariffScheduler?: NodeJS.Timeout };
  if (g.__tariffScheduler) return;
  const run = () => void tick().catch((err) => console.warn("[tarifai]", err));
  g.__tariffScheduler = setInterval(run, CHECK_EVERY_MS);
  setTimeout(run, 30_000);
}
