// Calendar dates are plain "YYYY-MM-DD" strings in the business's own time zone. No Date objects crossing time zones inside business logic.

export type DateStr = string;

/** Today's date in a time zone, as YYYY-MM-DD. */
export function todayIn(tz: string, now: Date = new Date()): DateStr {
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
}

/** Local time HH:MM in a time zone. */
export function timeIn(tz: string, now: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hour12: false }).format(now);
}

const toUTC = (d: DateStr) => {
  const [y, m, dd] = d.split("-").map(Number);
  return Date.UTC(y, m - 1, dd);
};
const fromUTC = (ms: number): DateStr => new Date(ms).toISOString().slice(0, 10);

export const addDays = (d: DateStr, n: number): DateStr => fromUTC(toUTC(d) + n * 86_400_000);
export const diffDays = (a: DateStr, b: DateStr): number => Math.round((toUTC(b) - toUTC(a)) / 86_400_000);
export const isValidDate = (d: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(d) && fromUTC(toUTC(d)) === d;

/** Monday = 0 ... Sunday = 6 */
export const weekday = (d: DateStr): number => (new Date(toUTC(d)).getUTCDay() + 6) % 7;
export const startOfWeek = (d: DateStr): DateStr => addDays(d, -weekday(d));
export const startOfMonth = (d: DateStr): DateStr => `${d.slice(0, 7)}-01`;
export const endOfMonth = (d: DateStr): DateStr => {
  const [y, m] = d.split("-").map(Number);
  return fromUTC(Date.UTC(y, m, 0));
};
export const addMonths = (d: DateStr, n: number): DateStr => {
  const [y, m] = d.split("-").map(Number);
  const t = y * 12 + (m - 1) + n;
  return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, "0")}-01`;
};
export const monthKey = (d: DateStr): string => d.slice(0, 7);

/** ISO week key like 2026-W50 */
export function weekKey(d: DateStr): string {
  const dt = new Date(toUTC(d));
  const day = (dt.getUTCDay() + 6) % 7;
  dt.setUTCDate(dt.getUTCDate() - day + 3);
  const firstThu = new Date(Date.UTC(dt.getUTCFullYear(), 0, 4));
  const wk = 1 + Math.round(((dt.getTime() - firstThu.getTime()) / 86_400_000 - 3 + ((firstThu.getUTCDay() + 6) % 7)) / 7);
  return `${dt.getUTCFullYear()}-W${String(wk).padStart(2, "0")}`;
}

export type Period = { from: DateStr; to: DateStr; label: string; key: PeriodName | "custom" };
export const PERIOD_NAMES = ["today", "yesterday", "this_week", "last_week", "this_month", "last_month", "last_7_days", "last_30_days", "this_year"] as const;
export type PeriodName = (typeof PERIOD_NAMES)[number];

/** Resolve a named period against a "today" date. `to` is inclusive. */
export function resolvePeriod(name: PeriodName, today: DateStr): Period {
  switch (name) {
    case "today":
      return { from: today, to: today, label: name, key: name };
    case "yesterday": {
      const y = addDays(today, -1);
      return { from: y, to: y, label: name, key: name };
    }
    case "this_week":
      return { from: startOfWeek(today), to: today, label: name, key: name };
    case "last_week": {
      const s = addDays(startOfWeek(today), -7);
      return { from: s, to: addDays(s, 6), label: name, key: name };
    }
    case "this_month":
      return { from: startOfMonth(today), to: today, label: name, key: name };
    case "last_month": {
      const s = addMonths(startOfMonth(today), -1);
      return { from: s, to: endOfMonth(s), label: name, key: name };
    }
    case "last_7_days":
      return { from: addDays(today, -6), to: today, label: name, key: name };
    case "last_30_days":
      return { from: addDays(today, -29), to: today, label: name, key: name };
    case "this_year":
      return { from: `${today.slice(0, 4)}-01-01`, to: today, label: name, key: name };
  }
}

/** The period of the same length immediately before this one (for "compare with before"). */
export function previousPeriod(p: Period, today: DateStr): Period {
  if (p.key === "this_month") {
    // Same number of days into the previous month, so the comparison is fair.
    const s = addMonths(p.from, -1);
    const len = diffDays(p.from, p.to);
    const to = addDays(s, Math.min(len, diffDays(s, endOfMonth(s))));
    return { from: s, to, label: "last_month", key: "last_month" };
  }
  if (p.key === "last_month") {
    const s = addMonths(p.from, -1);
    return { from: s, to: endOfMonth(s), label: "custom", key: "custom" };
  }
  const len = diffDays(p.from, p.to) + 1;
  return { from: addDays(p.from, -len), to: addDays(p.from, -1), label: "custom", key: "custom" };
}

export const daysIn = (p: { from: DateStr; to: DateStr }): number => diffDays(p.from, p.to) + 1;

export function eachDay(from: DateStr, to: DateStr): DateStr[] {
  const out: DateStr[] = [];
  for (let d = from; d <= to; d = addDays(d, 1)) out.push(d);
  return out;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "11 Dec" or "11 Dec 2026" */
export function shortDate(d: DateStr, withYear = false): string {
  const [y, m, dd] = d.split("-").map(Number);
  return `${dd} ${MONTHS[m - 1]}${withYear ? ` ${y}` : ""}`;
}
export const monthLabel = (key: string): string => `${MONTHS[Number(key.slice(5, 7)) - 1]} ${key.slice(0, 4)}`;
