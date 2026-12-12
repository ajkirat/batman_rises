import { describe, expect, it } from "vitest";
import { buildPostings } from "../postings";
import { openCreditDates, byDay, categoryChanges, contribution, insights, paidToParties, spendByCategory, summarize, unusualExpenses, bestSeller, vsUsualDay, type TxnRow } from "./analytics";
import { TXN_TYPES } from "../domain";

let n = 0;
const row = (o: Partial<TxnRow>): TxnRow => ({ id: `r${n++}`, seq: n, type: "EXPENSE", amountMinor: 10000, date: "2026-12-11", paymentMode: "CASH", categorySlug: "petrol", categoryName: "Petrol", partyId: null, partyName: null, description: null, meta: {}, createdAt: new Date(), ...o });

describe("analytics", () => {
  it("the spec's example day: sales 2500, milk 600, sugar 200, petrol 150", () => {
    const s = summarize([
      row({ type: "INCOME", amountMinor: 250000, categorySlug: "sales" }),
      row({ type: "PURCHASE", amountMinor: 60000, categorySlug: "milk" }),
      row({ type: "PURCHASE", amountMinor: 20000, categorySlug: "sugar" }),
      row({ type: "EXPENSE", amountMinor: 15000 }),
    ]);
    expect(s.sales).toBe(250000);
    expect(s.totalSpend).toBe(95000);
    expect(s.net).toBe(155000);
  });
  it("cash movements never touch results", () => {
    const rows = ["OWNER_WITHDRAWAL", "OWNER_INVESTMENT", "TRANSFER", "SUPPLIER_PAYMENT", "CUSTOMER_PAYMENT", "LOAN_RECEIVED", "LOAN_REPAYMENT", "EMPLOYEE_ADVANCE"].map((type) => row({ type: type as TxnRow["type"], amountMinor: 200000 }));
    const s = summarize(rows);
    expect([s.sales, s.totalSpend, s.net]).toEqual([0, 0, 0]);
    expect(s.ownerWithdrawals).toBe(200000);
  });
  it("wastage is shown but changes no total", () => {
    const s = summarize([row({ type: "PURCHASE", amountMinor: 100000 }), row({ type: "WASTAGE", amountMinor: 20000 })]);
    expect(s.totalSpend).toBe(100000);
    expect(s.wastage).toBe(20000);
  });
  it("refunds reduce sales or purchases", () => {
    const s = summarize([row({ type: "INCOME", amountMinor: 100000 }), row({ type: "REFUND", amountMinor: 10000, meta: { refundFrom: "CUSTOMER" } }), row({ type: "PURCHASE", amountMinor: 50000 }), row({ type: "REFUND", amountMinor: 5000, meta: { refundFrom: "SUPPLIER" } })]);
    expect(s.sales).toBe(90000);
    expect(s.purchases).toBe(45000);
  });
  it("collections split cash / digital / credit", () => {
    const s = summarize([row({ type: "INCOME", amountMinor: 100, paymentMode: "CASH" }), row({ type: "INCOME", amountMinor: 200, paymentMode: "UPI" }), row({ type: "CREDIT_GIVEN", amountMinor: 300, paymentMode: "CREDIT" })]);
    expect(s.collections).toEqual({ cash: 100, digital: 200, credit: 300 });
  });
  it("category breakdown and supplier payments", () => {
    const rows = [row({ type: "PURCHASE", categorySlug: "milk", categoryName: "Milk", amountMinor: 500, partyId: "b", partyName: "Babu" }), row({ type: "SUPPLIER_PAYMENT", amountMinor: 700, partyId: "b", partyName: "Babu" }), row({ type: "PURCHASE", categorySlug: "milk", categoryName: "Milk", amountMinor: 100, paymentMode: "CREDIT", partyId: "c", partyName: "Cee" })];
    expect(spendByCategory(rows)[0]).toMatchObject({ key: "milk", amountMinor: 600, count: 2 });
    expect(paidToParties(rows)).toEqual([expect.objectContaining({ label: "Babu", amountMinor: 1200 })]);
  });
  it("daily series fills empty days", () => {
    const p = byDay([row({ type: "INCOME", amountMinor: 100, date: "2026-12-10" })], "2026-12-09", "2026-12-11");
    expect(p.map((x) => x.sales)).toEqual([0, 100, 0]);
  });
  it("category change percentages", () => {
    const c = categoryChanges([row({ type: "PURCHASE", categorySlug: "milk", categoryName: "Milk", amountMinor: 118000 })], [row({ type: "PURCHASE", categorySlug: "milk", categoryName: "Milk", amountMinor: 100000 })]);
    expect(c[0]).toMatchObject({ changePct: 18, deltaMinor: 18000 });
  });
  it("unusual spend needs history and is relative to the typical entry", () => {
    const hist = Array.from({ length: 6 }, () => row({ type: "PURCHASE", categorySlug: "milk", amountMinor: 30000 }));
    const big = row({ type: "PURCHASE", categorySlug: "milk", amountMinor: 200000 });
    expect(unusualExpenses([big], hist)).toHaveLength(1);
    expect(unusualExpenses([big], hist.slice(0, 2))).toHaveLength(0);
  });
  it("insights stay quiet without enough evidence", () => {
    const quiet = insights({ today: "2026-12-11", last14: [], thisWeek: [], prevWeek: [], todayRows: [row({ type: "INCOME" })], payables: [] });
    expect(quiet).toEqual([]);
    const noSales = insights({ today: "2026-12-11", last14: [], thisWeek: [], prevWeek: [], todayRows: [row({ type: "PURCHASE" })], payables: [] });
    expect(noSales).toEqual([{ kind: "no_sales_today" }]);
  });
  it("sales-down insight needs 4 days of sales data", () => {
    const old = [0, 1, 2, 3].map((i) => row({ type: "INCOME", amountMinor: 100000, date: `2026-12-0${i + 1}` }));
    const recent = [row({ type: "INCOME", amountMinor: 20000, date: "2026-12-10" })];
    const i = insights({ today: "2026-12-11", last14: [...old, ...recent], thisWeek: [], prevWeek: [], todayRows: [], payables: [] });
    expect(i.some((x) => x.kind === "sales_down")).toBe(true);
    const few = insights({ today: "2026-12-11", last14: [old[0], ...recent], thisWeek: [], prevWeek: [], todayRows: [], payables: [] });
    expect(few.some((x) => x.kind === "sales_down")).toBe(false);
  });
  it("contribution agrees with the double-entry postings for every type", () => {
    // P&L classes derived from postings must match the analytics classes.
    for (const type of TXN_TYPES) {
      const meta = type === "REFUND" ? { refundFrom: "CUSTOMER" as const } : type === "TRANSFER" ? { transfer: { from: "CASH" as const, to: "BANK" as const } } : {};
      const lines = buildPostings({ type, amountMinor: 1000, paymentMode: "CASH", partyId: "p", meta });
      const net = (a: string) => lines.filter((l) => l.account === a).reduce((s, l) => s + l.debitMinor - l.creditMinor, 0) + 0;
      const c = contribution({ type, amountMinor: 1000, meta });
      const z = (n: number) => n + 0;
      expect(z(c.sales), type).toBe(z(-net("SALES") - net("SALES_RETURNS")));
      expect(z(c.opex), type).toBe(z(net("OPERATING_EXPENSE")));
      expect(z(c.salary), type).toBe(z(net("SALARY")));
      // Wastage moves cost out of purchases into losses: together they equal what the contribution says is purchases
      expect(z(c.purchases), type).toBe(z(net("PURCHASES") + net("WASTAGE")));
    }
  });
});

describe("openCreditDates", () => {
  const r = (type: "CREDIT_GIVEN" | "CUSTOMER_PAYMENT", amountMinor: number, date: string, partyId = "p1") => ({ type, amountMinor, date, partyId }) as never;
  it("payments clear the oldest credit first", () => {
    const m = openCreditDates([r("CREDIT_GIVEN", 1000, "2026-01-01"), r("CREDIT_GIVEN", 500, "2026-02-01"), r("CUSTOMER_PAYMENT", 1000, "2026-02-10")]);
    expect(m.get("p1")).toBe("2026-02-01");
  });
  it("part payment leaves the oldest credit open; fully paid parties are absent", () => {
    expect(openCreditDates([r("CREDIT_GIVEN", 1000, "2026-01-01"), r("CUSTOMER_PAYMENT", 400, "2026-01-05")]).get("p1")).toBe("2026-01-01");
    expect(openCreditDates([r("CREDIT_GIVEN", 1000, "2026-01-01"), r("CUSTOMER_PAYMENT", 1000, "2026-01-05")]).has("p1")).toBe(false);
  });
});

describe("smarter daily summary", () => {
  const today = "2026-12-12";
  const back = (n: number) => new Date(Date.parse(`${today}T00:00:00Z`) - n * 86_400_000).toISOString().slice(0, 10);
  const sale = (date: string, amountMinor: number, description: string | null = null) => row({ type: "INCOME", date, amountMinor, categorySlug: "sales", description });

  it("compares with the usual same weekday, and says nothing on thin history", () => {
    const hist = [7, 14, 21].map((d) => sale(back(d), 100000));
    expect(vsUsualDay([sale(today, 150000)], hist, today)).toMatchObject({ usualMinor: 100000, pct: 50 });
    expect(vsUsualDay([sale(today, 150000)], hist.slice(0, 2), today)).toBeNull();
    expect(vsUsualDay([sale(today, 105000)], hist, today)).toBeNull(); // within 15%
    expect(vsUsualDay([sale(today, 150000)], [1, 2, 3].map((d) => sale(back(d), 100000)), today)).toBeNull(); // other weekdays do not count
  });

  it("names the best seller only when there is something to compare", () => {
    expect(bestSeller([sale(today, 3000, "Veg puff")])).toBeNull();
    expect(bestSeller([sale(today, 3000, "Veg puff"), sale(today, 3000, "veg puff"), sale(today, 4000, "Tea")])).toEqual({ name: "Veg puff", amountMinor: 6000 });
  });
});

import { cashForecast, readBulkFix } from "../nlu/dialogue";
describe("cash forecast and bulk fixes", () => {
  const days = (n: number, sales: number, spend: number) => Array.from({ length: n }, (_, i) => ({ date: `2026-12-${String(i + 1).padStart(2, "0")}`, sales, spend }));
  it("estimates month end from the recent pace, and says nothing on thin history", () => {
    expect(cashForecast({ nowMinor: 600000, dueMinor: 0, rows: days(5, 100000, 50000), today: "2026-12-12", daysLeft: 19 })).toBeNull();
    const f = cashForecast({ nowMinor: 600000, dueMinor: 1200000, rows: days(10, 100000, 80000), today: "2026-12-10", daysLeft: 20 })!;
    expect(f.endMinor).toBe(600000 + (100000 * 10 / 10 - 80000 * 10 / 10) * 20 - 1200000);
    expect(f.endMinor).toBeLessThan(0);
  });
  it("reads 'move all milk to supplies' and 'mark all milk from yesterday as upi'", () => {
    expect(readBulkFix("move all milk to supplies")).toEqual({ item: "milk", period: null, set: { category: "supplies" } });
    expect(readBulkFix("mark all milk from yesterday as UPI")).toEqual({ item: "milk", period: "yesterday", set: { mode: "UPI" } });
    expect(readBulkFix("change all tea powder entries this month to groceries")).toMatchObject({ item: "tea powder", period: "this_month" });
    expect(readBulkFix("move milk to supplies")).toBeNull(); // needs "all"
  });
});
