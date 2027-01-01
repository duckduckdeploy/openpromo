/**
 * Dates worth a post, by country and trade. Worked out from rules, so no year runs out. Feasts that
 * follow the moon (Ramadan, Diwali, Lunar New Year) are not here: their dates are announced or differ
 * by country, and a wrong date on a shop's post is worse than none.
 */
export const COUNTRIES = ["US", "CA", "GB", "IE", "AU", "NZ", "ZA", "DE", "FR", "ES", "IT", "NL"] as const;
export type Country = (typeof COUNTRIES)[number];

export type Occasion = { key: string; name: string; date: string };
/** An offer that comes back every week. 1 is Monday; `until` is its last day. */
export type WeeklyOffer = { weekday: number; text: string; until: string | null };

const DAY = 86_400_000;
const at = (year: number, month: number, day: number) => Date.UTC(year, month - 1, day);
const iso = (time: number) => new Date(time).toISOString().slice(0, 10);
export const addDays = (day: string, by: number) => iso(Date.parse(day) + by * DAY);
/** 1 is Monday, 7 is Sunday. */
export const weekdayOf = (day: string) => new Date(day).getUTCDay() || 7;

type Rule = (year: number) => number;
const on = (month: number, day: number): Rule => (year) => at(year, month, day);
/** The nth weekday of a month; -1 is the last. */
const nth = (n: number, weekday: number, month: number, plus = 0): Rule => (year) => {
  if (n < 0) {
    const last = at(year, month + 1, 0);
    return last - ((weekdayOf(iso(last)) - weekday + 7) % 7) * DAY + plus * DAY;
  }
  const first = at(year, month, 1);
  return first + (((weekday - weekdayOf(iso(first)) + 7) % 7) + (n - 1) * 7 + plus) * DAY;
};
/** Western Easter Sunday (the anonymous Gregorian method). */
const easterSunday: Rule = (year) => {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const h = (19 * a + b - Math.floor(b / 4) - Math.floor((b - Math.floor((b + 8) / 25) + 1) / 3) + 15) % 30;
  const l = (32 + 2 * (b % 4) + 2 * Math.floor(c / 4) - h - (c % 4)) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const n = h + l - 7 * m + 114;
  return at(year, Math.floor(n / 31), (n % 31) + 1);
};
const easter = (plus: number): Rule => (year) => easterSunday(year) + plus * DAY;

const ENGLISH: Country[] = ["US", "CA", "GB", "IE", "AU", "NZ"];
type Entry = { key: string; name: string; rule: Rule; in?: Country[]; /** Only for a business whose profile matches. */ trade?: RegExp };

const ENTRIES: Entry[] = [
  { key: "new-year", name: "New Year's Day", rule: on(1, 1) },
  { key: "epiphany", name: "Epiphany (Three Kings)", rule: on(1, 6), in: ["ES", "IT"] },
  { key: "valentines", name: "Valentine's Day", rule: on(2, 14) },
  { key: "womens-day", name: "International Women's Day", rule: on(3, 8) },
  { key: "st-patricks", name: "St Patrick's Day", rule: on(3, 17), in: ["US", "CA", "GB", "IE"] },
  { key: "easter", name: "Easter Sunday", rule: easter(0) },
  { key: "earth-day", name: "Earth Day", rule: on(4, 22) },
  // The 26th when the 27th is a Sunday.
  { key: "kings-day", name: "King's Day", rule: (y) => at(y, 4, weekdayOf(iso(at(y, 4, 27))) === 7 ? 26 : 27), in: ["NL"] },
  { key: "mothers-day", name: "Mother's Day", rule: nth(2, 7, 5), in: ["US", "CA", "AU", "NZ", "ZA", "DE", "IT", "NL"] },
  { key: "mothers-day", name: "Mother's Day", rule: easter(-21), in: ["GB", "IE"] },
  { key: "mothers-day", name: "Mother's Day", rule: nth(1, 7, 5), in: ["ES"] },
  // The last Sunday of May, or a week later when that is Pentecost.
  { key: "mothers-day", name: "Mother's Day", rule: (y) => (nth(-1, 7, 5)(y) === easter(49)(y) ? nth(1, 7, 6)(y) : nth(-1, 7, 5)(y)), in: ["FR"] },
  { key: "fathers-day", name: "Father's Day", rule: nth(3, 7, 6), in: ["US", "CA", "GB", "IE", "FR", "NL", "ZA"] },
  { key: "fathers-day", name: "Father's Day", rule: nth(1, 7, 9), in: ["AU", "NZ"] },
  { key: "fathers-day", name: "Father's Day", rule: on(3, 19), in: ["ES", "IT"] },
  { key: "fathers-day", name: "Father's Day", rule: easter(39), in: ["DE"] },
  { key: "canada-day", name: "Canada Day", rule: on(7, 1), in: ["CA"] },
  { key: "independence-day", name: "Independence Day", rule: on(7, 4), in: ["US"] },
  { key: "bastille-day", name: "Bastille Day", rule: on(7, 14), in: ["FR"] },
  { key: "labor-day", name: "Labor Day", rule: nth(1, 1, 9), in: ["US"] },
  { key: "labor-day", name: "Labour Day", rule: nth(1, 1, 9), in: ["CA"] },
  { key: "thanksgiving", name: "Thanksgiving", rule: nth(2, 1, 10), in: ["CA"] },
  { key: "halloween", name: "Halloween", rule: on(10, 31), in: ENGLISH },
  { key: "bonfire-night", name: "Bonfire Night", rule: on(11, 5), in: ["GB"] },
  { key: "thanksgiving", name: "Thanksgiving", rule: nth(4, 4, 11), in: ["US"] },
  { key: "black-friday", name: "Black Friday", rule: nth(4, 4, 11, 1) },
  { key: "small-business-saturday", name: "Small Business Saturday", rule: nth(4, 4, 11, 2), in: ["US"] },
  { key: "cyber-monday", name: "Cyber Monday", rule: nth(4, 4, 11, 4) },
  { key: "small-business-saturday", name: "Small Business Saturday", rule: nth(1, 6, 12), in: ["GB"] },
  { key: "st-nicholas", name: "St Nicholas' Eve (pakjesavond)", rule: on(12, 5), in: ["NL"] },
  { key: "st-nicholas", name: "St Nicholas' Day", rule: on(12, 6), in: ["DE"] },
  { key: "christmas", name: "Christmas Day", rule: on(12, 25) },
  { key: "boxing-day", name: "Boxing Day", rule: on(12, 26), in: ["GB", "CA", "AU", "NZ"] },
  { key: "new-years-eve", name: "New Year's Eve", rule: on(12, 31) },

  { key: "croissant-day", name: "National Croissant Day", rule: on(1, 30), in: ["US"], trade: /\b(baker(y|ies)|patisserie|croissants?|caf[eé]s?)\b/i },
  { key: "pizza-day", name: "World Pizza Day", rule: on(2, 9), trade: /\bpizz(a|as|eria)\b/i },
  { key: "plumbing-day", name: "World Plumbing Day", rule: on(3, 11), trade: /\bplumb(er|ers|ing)\b/i },
  { key: "oral-health-day", name: "World Oral Health Day", rule: on(3, 20), trade: /\b(dentists?|dental|orthodont\w+)\b/i },
  { key: "art-day", name: "World Art Day", rule: on(4, 15), trade: /\b(art (gallery|studio|classes)|artists?|painters?|illustrat\w+)\b/i },
  { key: "book-day", name: "World Book Day", rule: on(4, 23), in: ["US", "CA", "AU", "NZ", "ZA", "DE", "FR", "ES", "IT", "NL"], trade: /\b(book ?(shop|store)s?|publish(er|ers|ing)|librar(y|ies))\b/i },
  { key: "book-day", name: "World Book Day", rule: nth(1, 4, 3), in: ["GB", "IE"], trade: /\b(book ?(shop|store)s?|publish(er|ers|ing)|librar(y|ies))\b/i },
  { key: "tea-day", name: "International Tea Day", rule: on(5, 21), trade: /\b(teas?|tea ?rooms?)\b/i },
  { key: "donut-day", name: "National Donut Day", rule: nth(1, 5, 6), in: ["US"], trade: /\b(donuts?|doughnuts?|baker(y|ies))\b/i },
  { key: "bicycle-day", name: "World Bicycle Day", rule: on(6, 3), trade: /\b(bikes?|bicycles?|cycling)\b/i },
  { key: "yoga-day", name: "International Day of Yoga", rule: on(6, 21), trade: /\b(yoga|pilates)\b/i },
  { key: "chocolate-day", name: "World Chocolate Day", rule: on(7, 7), trade: /\b(chocolates?|chocolatiers?|patisserie|confectioner\w*)\b/i },
  { key: "beer-day", name: "International Beer Day", rule: nth(1, 5, 8), trade: /\b(beers?|brewer(y|ies)|brewpubs?|taprooms?|pubs?)\b/i },
  { key: "cat-day", name: "International Cat Day", rule: on(8, 8), trade: /\b(cats?|pets?|veterinar\w+|vets?)\b/i },
  { key: "photography-day", name: "World Photography Day", rule: on(8, 19), trade: /\bphotograph(y|er|ers)\b/i },
  { key: "dog-day", name: "International Dog Day", rule: on(8, 26), trade: /\b(dogs?|pets?|veterinar\w+|vets?)\b/i },
  { key: "tourism-day", name: "World Tourism Day", rule: on(9, 27), trade: /\b(hotels?|guest ?houses?|travel|tourism|tours?|hostels?)\b/i },
  { key: "coffee-day", name: "International Coffee Day", rule: on(10, 1), trade: /\b(coffee|caf[eé]s?|espresso|roaster(y|ies|s)?)\b/i },
  { key: "bread-day", name: "World Bread Day", rule: on(10, 16), trade: /\b(breads?|baker(y|ies)|sourdough)\b/i },
  { key: "vegan-day", name: "World Vegan Day", rule: on(11, 1), trade: /\b(vegan|plant[- ]based)\b/i },
];

/** The dates between two days that suit a country and, by words in `about`, a trade. In order. */
export function occasionsBetween(country: Country, from: string, to: string, about = ""): Occasion[] {
  const found: Occasion[] = [];
  for (let year = Number(from.slice(0, 4)); year <= Number(to.slice(0, 4)); year++) {
    for (const { key, name, rule, in: countries, trade } of ENTRIES) {
      if ((countries && !countries.includes(country)) || (trade && !trade.test(about))) continue;
      const date = iso(rule(year));
      if (date >= from && date <= to) found.push({ key, name, date });
    }
  }
  return found.sort((a, b) => a.date.localeCompare(b.date));
}

const WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
export const offerRuns = (offer: WeeklyOffer, day: string) => offer.weekday === weekdayOf(day) && (!offer.until || day <= offer.until);
/** The offer as a line of the brand's current offers. */
export const offerText = (offer: WeeklyOffer) => `Every ${WEEKDAYS[offer.weekday - 1]}: ${offer.text}${offer.until ? ` (until ${offer.until})` : ""}`;
export const dayName = (day: string) => `${WEEKDAYS[weekdayOf(day) - 1]} ${day}`;
