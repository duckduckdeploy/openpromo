import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer, { type Browser, type Page } from "puppeteer";
import { env } from "../env";
import { startGuardProxy } from "../lib/guard-proxy";
import { ingestGuardOptions } from "../lib/ingest-guard";
import { createGuard, SsrfError } from "../lib/ssrf";

/**
 * One headless Chrome per process, shared by the website ingest and the renderer. Each task gets
 * its own incognito context, so cookies and storage never leak between projects.
 */

let launching: Promise<Browser> | null = null;

const launch = (sandbox: boolean) =>
  puppeteer.launch({
    headless: true,
    executablePath: env.CHROME_PATH,
    // On a deploy the worker lets running renders finish (stopWorker); Chrome must outlive the signal too.
    handleSIGTERM: false,
    handleSIGINT: false,
    handleSIGHUP: false,
    args: [
      ...(sandbox ? [] : ["--no-sandbox"]),
      // /dev/shm is small in Docker.
      "--disable-dev-shm-usage",
      "--font-render-hinting=none",
      "--hide-scrollbars",
      "--mute-audio",
      // WebRTC would otherwise open UDP connections of its own, past the guard proxy.
      "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
    ],
  });

/** Chrome says so when the system refuses it a sandbox; any other failure is not a reason to go without. */
const refusedSandbox = (error: unknown) => /no usable sandbox|failed to move to new namespace|without --no-sandbox/i.test(String(error));

/** Starts Chrome in its sandbox, as CHROME_SANDBOX asks. */
async function launchChrome(): Promise<Browser> {
  if (env.CHROME_SANDBOX === "false") return launch(false);
  try {
    return await launch(true);
  } catch (error) {
    if (env.CHROME_SANDBOX === "true" || !refusedSandbox(error)) throw error;
    console.warn("Chrome runs without its sandbox: this system does not allow it. See CHROME_SANDBOX in the self-hosting guide.");
    return launch(false);
  }
}

async function browser(): Promise<Browser> {
  if (launching) {
    const existing = await launching.catch(() => null);
    if (existing?.connected) return existing;
  }
  launching = launchChrome();
  return launching;
}

// One guard proxy per process, for pages from the internet.
let proxy: ReturnType<typeof startGuardProxy> | null = null;
const guardProxy = () => (proxy ??= startGuardProxy(ingestGuardOptions()));

const FONT_HOSTS = new Set(["fonts.googleapis.com", "fonts.gstatic.com"]);

/** What a page of ours may load while it is drawn: its own folder and Google Fonts. */
function mayDraw(url: string, folder: string): boolean {
  if (url.startsWith("data:") || url.startsWith("blob:")) return true;
  try {
    const parsed = new URL(url);
    if (parsed.protocol === "https:") return FONT_HOSTS.has(parsed.hostname);
    if (parsed.protocol !== "file:") return false;
    const inside = path.relative(path.resolve(folder), fileURLToPath(parsed));
    return !inside.startsWith("..") && !path.isAbsolute(inside);
  } catch {
    return false;
  }
}

export type PageOptions = {
  width: number;
  height: number;
  /** Loads pages from the internet: every request (redirects and sub-resources too) must pass the SSRF guard. */
  untrusted?: boolean;
  /** Draws a page of ours from this folder: nothing outside it loads, except Google Fonts. */
  folder?: string;
  deviceScaleFactor?: number;
};

/**
 * Runs `task` with a fresh page and closes its context afterwards, whatever happens.
 *
 * Untrusted pages reach the network only through the guard proxy, which refuses private addresses
 * at the moment it connects. Their requests are also checked here first, for the scheme and a
 * quicker refusal.
 */
export async function withPage<T>(options: PageOptions, task: (page: Page) => Promise<T>): Promise<T> {
  const context = await (await browser()).createBrowserContext(
    // "<-loopback>" sends loopback addresses through the proxy as well; Chrome skips it for them by default.
    options.untrusted ? { proxyServer: (await guardProxy()).url, proxyBypassList: ["<-loopback>"] } : {},
  );
  try {
    const page = await context.newPage();
    await page.setViewport({ width: options.width, height: options.height, deviceScaleFactor: options.deviceScaleFactor ?? 1 });
    if (options.untrusted) {
      // Many sites refuse "HeadlessChrome"; read them as the ordinary Chrome it is.
      const agent = (await page.browser().userAgent()).replace("HeadlessChrome", "Chrome");
      await page.setUserAgent(agent);
      await page.setExtraHTTPHeaders({ "accept-language": "en-US,en;q=0.9" });
      const guard = createGuard(ingestGuardOptions());
      await page.setRequestInterception(true);
      page.on("request", (request) => {
        const url = request.url();
        if (url.startsWith("data:") || url.startsWith("blob:")) return void request.continue();
        guard.assert(url).then(
          () => request.continue(),
          () => request.abort("blockedbyclient"),
        );
      });
    }
    if (options.folder) {
      const folder = options.folder;
      await page.setRequestInterception(true);
      page.on("request", (request) => void (mayDraw(request.url(), folder) ? request.continue() : request.abort("blockedbyclient")));
    }
    return await task(page);
  } finally {
    await context.close().catch(() => {});
  }
}

/** Closes the shared browser (shutdown and tests). */
export async function closeBrowser(): Promise<void> {
  const current = launching;
  launching = null;
  const instance = await current?.catch(() => null);
  await instance?.close().catch(() => {});
  const guard = proxy;
  proxy = null;
  await (await guard?.catch(() => null))?.close();
}

export { SsrfError };
