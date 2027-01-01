import { describe, expect, it } from "vitest";
import { COUNTRIES, type Country, occasionsBetween, offerRuns, offerText, weekdayOf } from "./occasions";

const date = (country: Country, key: string, year: number, about = "") => occasionsBetween(country, `${year}-01-01`, `${year}-12-31`, about).filter((o) => o.key === key).map((o) => o.date);

describe("occasions", () => {
  it("works out dates that move", () => {
    expect([2025, 2026, 2027, 2028, 2030, 2038].map((y) => date("US", "easter", y)[0])).toEqual(["2025-04-20", "2026-04-05", "2027-03-28", "2028-04-16", "2030-04-21", "2038-04-25"]);
    expect(date("US", "thanksgiving", 2027)).toEqual(["2027-11-25"]);
    expect(date("US", "black-friday", 2027)).toEqual(["2027-11-26"]);
    expect(date("US", "cyber-monday", 2027)).toEqual(["2027-11-29"]);
    expect(date("CA", "thanksgiving", 2027)).toEqual(["2027-10-11"]);
    expect(date("US", "labor-day", 2027)).toEqual(["2027-09-06"]);
    expect([2025, 2026].map((y) => date("NL", "kings-day", y)[0])).toEqual(["2025-04-26", "2026-04-27"]);
  });

  it("knows that Mother's and Father's Day differ by country", () => {
    expect((["US", "GB", "ES", "FR"] as const).map((c) => date(c, "mothers-day", 2027))).toEqual([["2027-05-09"], ["2027-03-07"], ["2027-05-02"], ["2027-05-30"]]);
    // Pentecost was the last Sunday of May in 2023, so France waited a week.
    expect(date("FR", "mothers-day", 2023)).toEqual(["2023-06-04"]);
    expect((["GB", "AU", "IT", "DE"] as const).map((c) => date(c, "fathers-day", 2027))).toEqual([["2027-06-20"], ["2027-09-05"], ["2027-03-19"], ["2027-05-06"]]);
  });

  it("adds a trade's own days only for that trade, and each date once", () => {
    expect(date("US", "bread-day", 2027, "A sourdough bakery in Austin")).toEqual(["2027-10-16"]);
    expect(date("US", "bread-day", 2027, "A law firm")).toEqual([]);
    expect(date("US", "cat-day", 2027, "Product catalogue and category pages")).toEqual([]);
    expect(date("US", "tea-day", 2027, "A steady team")).toEqual([]);
    for (const country of COUNTRIES) {
      const keys = occasionsBetween(country, "2027-01-01", "2027-12-31", "bakery bookshop").map((o) => o.key);
      expect(new Set(keys).size, country).toBe(keys.length);
      expect(keys).toEqual(expect.arrayContaining(["mothers-day", "fathers-day", "book-day"]));
    }
    expect(occasionsBetween("US", "2027-12-20", "2028-01-05").map((o) => o.date)).toEqual(["2027-12-25", "2027-12-31", "2028-01-01"]);
  });

  it("repeats an offer until its last day", () => {
    const offer = { weekday: 2, text: "2 croissants for $5", until: "2027-02-09" };
    expect(weekdayOf("2027-02-02")).toBe(2);
    expect(["2027-02-02", "2027-02-03", "2027-02-09", "2027-02-16"].map((d) => offerRuns(offer, d))).toEqual([true, false, true, false]);
    expect(offerText(offer)).toBe("Every Tuesday: 2 croissants for $5 (until 2027-02-09)");
  });
});
