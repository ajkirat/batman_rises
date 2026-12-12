// Deterministic reporting maths. Every figure the user sees comes from here, computed from ledger rows. No AI, no floats on money.
import { addDays, daysIn, diffDays, eachDay, monthKey, startOfWeek, type DateStr } from "../dates";
import type { PaymentMode, TxnMeta, TxnType } from "../domain";
import { pct } from "../money";

export type TxnRow = {
  id: string;
  seq: number;
  type: TxnType;
  amountMinor: number;
  date: DateStr;
  paymentMode: PaymentMode;
  categorySlug: string | null;
  categoryName: string | null;
  partyId: string | null;
  partyName: string | null;
  description: string | null;
  meta: TxnMeta;
  createdAt: Date;
};

export type Contribution = { sales: number; purchases: number; opex: number; salary: number; wastage: number };
const ZERO: Contribution = { sales: 0, purchases: 0, opex: 0, salary: 0, wastage: 0 };

/** What one transaction does to the business's results. Cash movements, settlements and owner money return all zeros: they are never income or expense. */
export function contribution(r: Pick<TxnRow, "type" | "amountMinor" | "meta">): Contribution {
  const a = r.amountMinor;
  switch (r.type) {
    case "INCOME":
    case "CREDIT_GIVEN":
      return { ...ZERO, sales: a };
    case "PURCHASE":
    case "CREDIT_RECEIVED":
      return { ...ZERO, purchases: a };
    case "EXPENSE":
      return { ...ZERO, opex: a };
    case "EMPLOYEE_SALARY":
      return { ...ZERO, salary: a };
    case "WASTAGE":
      return { ...ZERO, wastage: a }; // already inside purchases; shown, not double counted
    case "REFUND":
      return r.meta.refundFrom === "CUSTOMER" ? { ...ZERO, sales: -a } : r.meta.refundFrom === "SUPPLIER" ? { ...ZERO, purchases: -a } : ZERO;
    default:
      return ZERO;
  }
}

export type Summary = Contribution & {
  totalSpend: number; // purchases + running costs + salaries
  net: number; // sales - totalSpend: an estimate, never called profit
  counts: { sales: number; spend: number; all: number };
  collections: { cash: number; digital: number; credit: number };
  customerPayments: number;
  supplierPayments: number;
  ownerWithdrawals: number;
  ownerInvestments: number;
  days: number;
  daysWithSales: number;
  daysWithSpend: number;
};

export function summarize(rows: TxnRow[]): Summary {
  const s: Summary = {
    ...ZERO, totalSpend: 0, net: 0, counts: { sales: 0, spend: 0, all: rows.length },
    collections: { cash: 0, digital: 0, credit: 0 }, customerPayments: 0, supplierPayments: 0, ownerWithdrawals: 0, ownerInvestments: 0, days: 0, daysWithSales: 0, daysWithSpend: 0,
  };
  const salesDays = new Set<string>();
  const spendDays = new Set<string>();
  const allDays = new Set<string>();
  for (const r of rows) {
    allDays.add(r.date);
    const c = contribution(r);
    s.sales += c.sales; s.purchases += c.purchases; s.opex += c.opex; s.salary += c.salary; s.wastage += c.wastage;
    if (c.sales > 0) { s.counts.sales++; salesDays.add(r.date); }
    if (c.purchases > 0 || c.opex > 0 || c.salary > 0) { s.counts.spend++; spendDays.add(r.date); }
    // How sales were collected: money in hand now (cash/digital) or promised later (credit)
    if (r.type === "INCOME" || r.type === "CREDIT_GIVEN") {
      if (r.type === "CREDIT_GIVEN" || r.paymentMode === "CREDIT") s.collections.credit += r.amountMinor;
      else if (r.paymentMode === "CASH") s.collections.cash += r.amountMinor;
      else s.collections.digital += r.amountMinor;
    }
    if (r.type === "CUSTOMER_PAYMENT") s.customerPayments += r.amountMinor;
    if (r.type === "SUPPLIER_PAYMENT") s.supplierPayments += r.amountMinor;
    if (r.type === "OWNER_WITHDRAWAL") s.ownerWithdrawals += r.amountMinor;
    if (r.type === "OWNER_INVESTMENT") s.ownerInvestments += r.amountMinor;
  }
  s.totalSpend = s.purchases + s.opex + s.salary;
  s.net = s.sales - s.totalSpend;
  s.days = allDays.size;
  s.daysWithSales = salesDays.size;
  s.daysWithSpend = spendDays.size;
  return s;
}

export type Slice = { key: string; label: string; amountMinor: number; count: number };

/** Spend by category (purchases, running costs and salaries), biggest first. */
export function spendByCategory(rows: TxnRow[]): Slice[] {
  const m = new Map<string, Slice>();
  for (const r of rows) {
    const c = contribution(r);
    const amt = c.purchases + c.opex + c.salary;
    if (amt <= 0) continue;
    const key = r.type === "EMPLOYEE_SALARY" ? "salary" : r.categorySlug ?? "other";
    const label = r.type === "EMPLOYEE_SALARY" ? "Salary" : r.categoryName ?? "Other";
    const cur = m.get(key) ?? { key, label, amountMinor: 0, count: 0 };
    cur.amountMinor += amt;
    cur.count++;
    m.set(key, cur);
  }
  return [...m.values()].sort((a, b) => b.amountMinor - a.amountMinor);
}

export function salesBySource(rows: TxnRow[]): Slice[] {
  const m = new Map<string, Slice>();
  for (const r of rows) {
    const c = contribution(r);
    if (c.sales <= 0) continue;
    const key = r.categorySlug ?? "sales";
    const cur = m.get(key) ?? { key, label: r.categoryName ?? "Sales", amountMinor: 0, count: 0 };
    cur.amountMinor += c.sales;
    cur.count++;
    m.set(key, cur);
  }
  return [...m.values()].sort((a, b) => b.amountMinor - a.amountMinor);
}

export function byPaymentMode(rows: TxnRow[]): Slice[] {
  const m = new Map<string, Slice>();
  for (const r of rows) {
    if (r.type !== "INCOME" && r.type !== "CREDIT_GIVEN") continue;
    const key = r.type === "CREDIT_GIVEN" ? "CREDIT" : r.paymentMode;
    const cur = m.get(key) ?? { key, label: key, amountMinor: 0, count: 0 };
    cur.amountMinor += r.amountMinor;
    cur.count++;
    m.set(key, cur);
  }
  return [...m.values()].sort((a, b) => b.amountMinor - a.amountMinor);
}

/** What was actually paid out to each person: direct payments plus settlements of dues. Credit purchases count when paid, not when bought. */
export function paidToParties(rows: TxnRow[]): Slice[] {
  const m = new Map<string, Slice>();
  for (const r of rows) {
    if (!r.partyId) continue;
    const paidDirect = (r.type === "PURCHASE" || r.type === "EXPENSE") && r.paymentMode !== "CREDIT";
    if (!paidDirect && r.type !== "SUPPLIER_PAYMENT") continue;
    const cur = m.get(r.partyId) ?? { key: r.partyId, label: r.partyName ?? "?", amountMinor: 0, count: 0 };
    cur.amountMinor += r.amountMinor;
    cur.count++;
    m.set(r.partyId, cur);
  }
  return [...m.values()].sort((a, b) => b.amountMinor - a.amountMinor);
}

/** Purchases and costs per supplier, whenever incurred (the supplier-wise expenditure report). */
export function spendByParty(rows: TxnRow[]): Slice[] {
  const m = new Map<string, Slice>();
  for (const r of rows) {
    if (!r.partyId) continue;
    const c = contribution(r);
    const amt = c.purchases + c.opex;
    if (amt <= 0) continue;
    const cur = m.get(r.partyId) ?? { key: r.partyId, label: r.partyName ?? "?", amountMinor: 0, count: 0 };
    cur.amountMinor += amt;
    cur.count++;
    m.set(r.partyId, cur);
  }
  return [...m.values()].sort((a, b) => b.amountMinor - a.amountMinor);
}

export function salesByCustomer(rows: TxnRow[]): Slice[] {
  const m = new Map<string, Slice>();
  for (const r of rows) {
    if (!r.partyId || (r.type !== "INCOME" && r.type !== "CREDIT_GIVEN")) continue;
    const cur = m.get(r.partyId) ?? { key: r.partyId, label: r.partyName ?? "?", amountMinor: 0, count: 0 };
    cur.amountMinor += r.amountMinor;
    cur.count++;
    m.set(r.partyId, cur);
  }
  return [...m.values()].sort((a, b) => b.amountMinor - a.amountMinor);
}

export type DayPoint = { date: DateStr; sales: number; spend: number; net: number };
export function byDay(rows: TxnRow[], from: DateStr, to: DateStr): DayPoint[] {
  const idx = new Map<DateStr, DayPoint>(eachDay(from, to).map((d) => [d, { date: d, sales: 0, spend: 0, net: 0 }]));
  for (const r of rows) {
    const p = idx.get(r.date);
    if (!p) continue;
    const c = contribution(r);
    p.sales += c.sales;
    p.spend += c.purchases + c.opex + c.salary;
    p.net = p.sales - p.spend;
  }
  return [...idx.values()];
}

export function byWeek(points: DayPoint[]): DayPoint[] {
  const m = new Map<DateStr, DayPoint>();
  for (const p of points) {
    const k = startOfWeek(p.date);
    const cur = m.get(k) ?? { date: k, sales: 0, spend: 0, net: 0 };
    cur.sales += p.sales; cur.spend += p.spend; cur.net = cur.sales - cur.spend;
    m.set(k, cur);
  }
  return [...m.values()];
}
export function byMonth(rows: TxnRow[]): { month: string; sales: number; spend: number; net: number }[] {
  const m = new Map<string, { month: string; sales: number; spend: number; net: number }>();
  for (const r of rows) {
    const k = monthKey(r.date);
    const cur = m.get(k) ?? { month: k, sales: 0, spend: 0, net: 0 };
    const c = contribution(r);
    cur.sales += c.sales;
    cur.spend += c.purchases + c.opex + c.salary;
    cur.net = cur.sales - cur.spend;
    m.set(k, cur);
  }
  return [...m.values()].sort((a, b) => a.month.localeCompare(b.month));
}

export type Change = { key: string; label: string; nowMinor: number; beforeMinor: number; changePct: number | null; deltaMinor: number };
/** Categories whose spend changed between two periods, biggest rise first. A category new this period has no percentage (nothing to compare against). */
export function categoryChanges(now: TxnRow[], before: TxnRow[]): Change[] {
  const a = new Map(spendByCategory(now).map((s) => [s.key, s]));
  const b = new Map(spendByCategory(before).map((s) => [s.key, s]));
  const keys = new Set([...a.keys(), ...b.keys()]);
  return [...keys]
    .map((k) => {
      const n = a.get(k)?.amountMinor ?? 0;
      const o = b.get(k)?.amountMinor ?? 0;
      return { key: k, label: a.get(k)?.label ?? b.get(k)?.label ?? k, nowMinor: n, beforeMinor: o, changePct: pct(o, n), deltaMinor: n - o };
    })
    .sort((x, y) => y.deltaMinor - x.deltaMinor);
}

export type Unusual = { row: TxnRow; usualMinor: number };
/** An entry is unusual when it is at least 3x the typical entry of its category AND the category has 5+ earlier entries. Typical = median, so one bad month does not hide the next. */
export function unusualExpenses(window: TxnRow[], history: TxnRow[]): Unusual[] {
  const byCat = new Map<string, number[]>();
  for (const r of history) {
    const c = contribution(r);
    if (c.purchases + c.opex <= 0 || !r.categorySlug) continue;
    byCat.set(r.categorySlug, [...(byCat.get(r.categorySlug) ?? []), r.amountMinor]);
  }
  const out: Unusual[] = [];
  for (const r of window) {
    const c = contribution(r);
    if (c.purchases + c.opex <= 0 || !r.categorySlug) continue;
    const hist = (byCat.get(r.categorySlug) ?? []).filter((_, i, arr) => arr.length >= 5);
    if (!hist.length) continue;
    const sorted = [...hist].sort((x, y) => x - y);
    const median = sorted[Math.floor(sorted.length / 2)];
    if (r.amountMinor >= median * 3 && r.amountMinor - median >= 50_000) out.push({ row: r, usualMinor: median });
  }
  return out.sort((a, b) => b.row.amountMinor - a.row.amountMinor);
}

export type InsightKey =
  | { kind: "increase"; cat: string; pct: number; delta: number }
  | { kind: "no_sales_today" }
  | { kind: "sales_down"; now: number; before: number }
  | { kind: "unpaid_suppliers"; n: number; amount: number }
  | { kind: "unusual"; cat: string; amount: number; usual: number };

/**
 * Observations worth sending. Each has a guard so incomplete records never produce a misleading claim:
 *  - "increase" needs real amounts in both periods
 *  - "sales down" needs sales recorded on at least 4 of the last 14 days
 *  - "no sales today" only after the owner has recorded something today
 */
export function insights(o: { today: DateStr; last14: TxnRow[]; thisWeek: TxnRow[]; prevWeek: TxnRow[]; todayRows: TxnRow[]; payables: { name: string; amountMinor: number }[] }): InsightKey[] {
  const out: InsightKey[] = [];
  const t = summarize(o.todayRows);
  if (t.counts.spend > 0 && t.counts.sales === 0) out.push({ kind: "no_sales_today" });

  for (const c of categoryChanges(o.thisWeek, o.prevWeek)) {
    if (c.beforeMinor >= 50_000 && c.changePct !== null && c.changePct >= 15 && c.deltaMinor >= 20_000) out.push({ kind: "increase", cat: c.label, pct: c.changePct, delta: c.deltaMinor });
  }
  const last7 = o.last14.filter((r) => diffDays(r.date, o.today) < 7);
  const prev7 = o.last14.filter((r) => diffDays(r.date, o.today) >= 7);
  const a = summarize(last7);
  const b = summarize(prev7);
  if (summarize(o.last14).daysWithSales >= 4 && b.sales > 0 && a.sales < b.sales * 0.8) out.push({ kind: "sales_down", now: a.sales, before: b.sales });

  const owed = o.payables.filter((p) => p.amountMinor > 0);
  if (owed.length >= 2) out.push({ kind: "unpaid_suppliers", n: owed.length, amount: owed.reduce((s, p) => s + p.amountMinor, 0) });
  return out;
}

export const windowDays = (from: DateStr, to: DateStr) => daysIn({ from, to });
export { addDays };

/**
 * Since when has each customer had udhaar open? Payments clear the oldest credit first, so the answer is the date of the oldest credit that
 * payments have not yet covered. Customers with nothing open are not in the result.
 */
export function openCreditDates(rows: Pick<TxnRow, "type" | "amountMinor" | "date" | "partyId">[]): Map<string, DateStr> {
  const by = new Map<string, { credits: { date: DateStr; amount: number }[]; paid: number }>();
  for (const r of rows) {
    if (!r.partyId || (r.type !== "CREDIT_GIVEN" && r.type !== "CUSTOMER_PAYMENT")) continue;
    const e = by.get(r.partyId) ?? { credits: [], paid: 0 };
    if (r.type === "CREDIT_GIVEN") e.credits.push({ date: r.date, amount: r.amountMinor });
    else e.paid += r.amountMinor;
    by.set(r.partyId, e);
  }
  const out = new Map<string, DateStr>();
  for (const [id, e] of by) {
    let left = e.paid;
    for (const c of e.credits.sort((a, b) => a.date.localeCompare(b.date))) {
      if (left >= c.amount) { left -= c.amount; continue; }
      out.set(id, c.date);
      break;
    }
  }
  return out;
}

const weekdayOf = (d: DateStr) => new Date(`${d}T00:00:00Z`).getUTCDay();

/**
 * Today's sales against this shop's own usual for the same weekday (the last 8 weeks). Said only with at least 3 comparable days with sales
 * and a clear gap (15% and ₹100), so a thin history never makes a claim.
 */
export function vsUsualDay(todayRows: TxnRow[], history: TxnRow[], today: DateStr): { nowMinor: number; usualMinor: number; pct: number } | null {
  const now = summarize(todayRows).sales;
  if (now <= 0) return null;
  const dow = weekdayOf(today);
  const byDate = new Map<string, TxnRow[]>();
  for (const r of history) if (r.date < today && diffDays(r.date, today) <= 56 && weekdayOf(r.date) === dow) byDate.set(r.date, [...(byDate.get(r.date) ?? []), r]);
  const days = [...byDate.values()].map((rs) => summarize(rs).sales).filter((s) => s > 0);
  if (days.length < 3) return null;
  const usual = Math.round(days.reduce((s, x) => s + x, 0) / days.length);
  const pct = Math.round(((now - usual) / usual) * 100);
  return Math.abs(pct) >= 15 && Math.abs(now - usual) >= 10_000 ? { nowMinor: now, usualMinor: usual, pct } : null;
}

/** The item that brought in the most money, when there are at least two named items to compare. */
export function bestSeller(rows: TxnRow[]): { name: string; amountMinor: number } | null {
  const by = new Map<string, { name: string; amountMinor: number }>();
  for (const r of rows) {
    if (r.type !== "INCOME" || !r.description) continue;
    const k = r.description.trim().toLowerCase();
    const e = by.get(k) ?? { name: r.description.trim(), amountMinor: 0 };
    e.amountMinor += r.amountMinor;
    by.set(k, e);
  }
  const list = [...by.values()].sort((x, y) => y.amountMinor - x.amountMinor);
  return list.length >= 2 ? list[0] : null;
}
