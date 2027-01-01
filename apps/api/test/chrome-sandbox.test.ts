import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const launch = vi.hoisted(() => vi.fn());
vi.mock("puppeteer", () => ({ default: { launch } }));

import { env } from "../src/env";
import { closeBrowser, withPage } from "../src/services/browser";

const chrome = {
  connected: true,
  close: async () => {},
  createBrowserContext: async () => ({ newPage: async () => ({ setViewport: async () => {} }), close: async () => {} }),
};
const open = () => withPage({ width: 10, height: 10 }, async () => "drawn");
/** For each start of Chrome: whether it was sandboxed. */
const sandboxed = () => launch.mock.calls.map(([options]) => !options.args.includes("--no-sandbox"));
const before = env.CHROME_SANDBOX;

describe("Chrome's sandbox", () => {
  beforeEach(() => {
    launch.mockReset();
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(async () => {
    await closeBrowser();
    env.CHROME_SANDBOX = before;
    vi.restoreAllMocks();
  });

  it("is used by default", async () => {
    launch.mockResolvedValue(chrome);
    expect(await open()).toBe("drawn");
    expect(sandboxed()).toEqual([true]);
    expect(console.warn).not.toHaveBeenCalled();
  });

  it("is given up with a warning only where the system refuses it", async () => {
    launch.mockRejectedValueOnce(new Error("FATAL: No usable sandbox! If you are running on Ubuntu 23.10+")).mockResolvedValue(chrome);
    expect(await open()).toBe("drawn");
    expect(sandboxed()).toEqual([true, false]);
    expect(console.warn).toHaveBeenCalledOnce();
  });

  it("is kept when Chrome fails for another reason", async () => {
    launch.mockRejectedValue(new Error("Could not find Chrome"));
    await expect(open()).rejects.toThrow("Could not find Chrome");
    expect(sandboxed()).toEqual([true]);
  });

  it("is never given up when it is required", async () => {
    env.CHROME_SANDBOX = "true";
    launch.mockRejectedValue(new Error("No usable sandbox!"));
    await expect(open()).rejects.toThrow("No usable sandbox");
    expect(sandboxed()).toEqual([true]);
  });
});
