import { describe, expect, it } from "vitest";
import { compact, usd } from "./api";
import { addMonths, lastDay, monthGrid } from "./month";
import { hostOf, safeHref } from "./url";

describe("money", () => {
  it("formats money without rounding small costs away", () => {
    expect(usd(0.024)).toBe("$0.024");
    expect(usd(1.5)).toBe("$1.50");
    expect(usd(12.659)).toBe("$12.66");
    expect(usd(null)).toBe("—");
    expect(compact(1500)).toBe("1.5K");
  });
});

describe("urls", () => {
  it("reads hosts and only links http(s)", () => {
    expect(hostOf("https://www.acme.com/path")).toBe("acme.com");
    expect(hostOf("acme.com")).toBe("acme.com");
    expect(safeHref("javascript:alert(1)")).toBeUndefined();
    expect(safeHref("https://acme.com")).toBe("https://acme.com");
  });
});

describe("the month grid", () => {
  it("covers whole weeks around the month, from either first weekday", () => {
    // January 2027 starts on a Friday.
    const monday = monthGrid("2027-01", 1);
    expect([monday[0], monday.at(-1), monday.length]).toEqual(["2026-12-28", "2027-01-31", 35]);
    const sunday = monthGrid("2027-01", 7);
    expect([sunday[0], sunday.at(-1), sunday.length]).toEqual(["2026-12-27", "2027-02-06", 42]);
    // February 2027 is four weeks exactly when they start on Monday.
    expect(monthGrid("2027-02", 1)).toHaveLength(28);
  });

  it("moves across years", () => {
    expect(addMonths("2026-12", 1)).toBe("2027-01");
    expect(addMonths("2027-01", -1)).toBe("2026-12");
    expect([lastDay("2026-12"), lastDay("2028-02")]).toEqual(["2026-12-31", "2028-02-29"]);
  });
});
