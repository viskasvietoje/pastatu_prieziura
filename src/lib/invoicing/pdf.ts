import puppeteer, { type Browser } from "puppeteer-core";

/**
 * Prints invoice HTML to an A4 PDF with the system Chromium (Docker: Debian
 * `chromium`; elsewhere set CHROMIUM_PATH). One browser is kept open while
 * invoices are being written and closed after a minute of rest.
 */
declare global {
  var __invoiceBrowser: { browser: Promise<Browser>; timer: NodeJS.Timeout | null } | undefined;
}

const IDLE_MS = 60_000;

function browser(): Promise<Browser> {
  const g = globalThis.__invoiceBrowser;
  if (g) {
    if (g.timer) clearTimeout(g.timer);
    g.timer = null;
    return g.browser;
  }
  const launched = puppeteer
    .launch({
      executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium",
      headless: true,
      args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage", "--font-render-hinting=none"],
    })
    .catch((err) => {
      globalThis.__invoiceBrowser = undefined;
      throw new Error(`Nepavyko paleisti Chromium PDF generavimui (CHROMIUM_PATH): ${err instanceof Error ? err.message : err}`);
    });
  globalThis.__invoiceBrowser = { browser: launched, timer: null };
  return launched;
}

function release() {
  const g = globalThis.__invoiceBrowser;
  if (!g) return;
  if (g.timer) clearTimeout(g.timer);
  g.timer = setTimeout(() => {
    globalThis.__invoiceBrowser = undefined;
    void g.browser.then((b) => b.close()).catch(() => {});
  }, IDLE_MS);
}

export async function renderPdf(html: string): Promise<Buffer> {
  const b = await browser();
  const page = await b.newPage();
  try {
    await page.setContent(html, { waitUntil: "load", timeout: 30_000 });
    const pdf = await page.pdf({ format: "A4", printBackground: true, preferCSSPageSize: true });
    return Buffer.from(pdf);
  } finally {
    await page.close().catch(() => {});
    release();
  }
}
