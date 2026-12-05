/** Runs once per server start: background jobs live in the Node.js runtime only. */
export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const { startTariffScheduler } = await import("@/lib/tariffs/scheduler");
    startTariffScheduler();
  }
}
