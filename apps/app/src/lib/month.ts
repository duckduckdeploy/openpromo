/** Months are "YYYY-MM" and days "YYYY-MM-DD", counted in UTC so that no time zone or clock change shifts a day. */
const day = (date: Date) => date.toISOString().slice(0, 10);

export function addMonths(month: string, by: number): string {
  const [year, index] = month.split("-").map(Number) as [number, number];
  return day(new Date(Date.UTC(year, index - 1 + by, 1))).slice(0, 7);
}

/** The last day of a month. */
export function lastDay(month: string): string {
  const [year, index] = month.split("-").map(Number) as [number, number];
  return day(new Date(Date.UTC(year, index, 0)));
}

/** The days shown for a month: whole weeks, starting on `firstWeekday` (1 is Monday, 7 is Sunday). */
export function monthGrid(month: string, firstWeekday: number): string[] {
  const [year, index] = month.split("-").map(Number) as [number, number];
  const first = new Date(Date.UTC(year, index - 1, 1));
  const before = (first.getUTCDay() - (firstWeekday % 7) + 7) % 7;
  const inMonth = new Date(Date.UTC(year, index, 0)).getUTCDate();
  const cells = Math.ceil((before + inMonth) / 7) * 7;
  return Array.from({ length: cells }, (_, i) => day(new Date(Date.UTC(year, index - 1, 1 - before + i))));
}

/** Today where the user is. */
export function today(): string {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

/** The first day of the week where the user is, as the browser knows it; Monday otherwise. */
export function firstWeekday(): number {
  const locale = new Intl.Locale(navigator.language) as Intl.Locale & { getWeekInfo?: () => { firstDay: number }; weekInfo?: { firstDay: number } };
  return (locale.getWeekInfo?.() ?? locale.weekInfo)?.firstDay ?? 1;
}
