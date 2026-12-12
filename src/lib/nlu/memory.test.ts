import { describe, expect, it } from "vitest";
import { itemKey, learnItems, priceSurprise, applyMemory, type ItemRow } from "./memory";
import type { Interpretation } from "./schema";

const row = (description: string, type: string, amountMinor: number, slug: string | null, corrected = false, at = 1): ItemRow => ({ description, type, amountMinor, slug, corrected, at });

describe("item keys", () => {
  it("spellings of one thing share a key", () => {
    expect(itemKey("Veg puff")).toBe(itemKey("veg puffs"));
    expect(itemKey("Milk")).toBe(itemKey("milk"));
    expect(itemKey("")).toBeNull();
  });
});

describe("learning a shop's own words", () => {
  it("one untouched entry teaches nothing; one correction teaches a lot", () => {
    expect(learnItems([row("ginger", "PURCHASE", 4000, "groceries")]).memory).toEqual({});
    expect(learnItems([row("ginger", "EXPENSE", 4000, "supplies", true)]).memory.ginger).toEqual({ kind: "expense", slug: "supplies" });
  });
  it("a correction outweighs two entries nobody changed", () => {
    const m = learnItems([row("puff", "INCOME", 3000, "snack_sales"), row("puff", "INCOME", 3000, "snack_sales"), row("puff", "EXPENSE", 3000, "other_expense", true)]).memory;
    expect(m[itemKey("puff")!]).toEqual({ kind: "expense", slug: "other_expense" });
  });
  it("typical price needs 3+ entries and is the median, per direction", () => {
    const k = learnItems([row("tea", "INCOME", 1000, "tea_sales"), row("tea", "INCOME", 1000, "tea_sales"), row("tea", "INCOME", 1500, "tea_sales"), row("tea", "EXPENSE", 90000, "groceries")]).prices;
    const key = itemKey("tea")!;
    expect(k[`s:${key}`]).toMatchObject({ medianMinor: 1000, n: 3 });
    expect(k[`e:${key}`]).toBeUndefined();
  });
});

describe("price surprise", () => {
  const k = `s:${itemKey("Veg puff")}`;
  const prices = { [k]: { medianMinor: 3000, n: 6 } };
  it("flags a missing-zero typo, either way, but not a normal swing", () => {
    expect(priceSurprise("INCOME", "Veg puff", 30000, prices)).toBe(3000);
    expect(priceSurprise("INCOME", "Veg puff", 4000, prices)).toBeNull();
    expect(priceSurprise("INCOME", "Veg puff", 300, prices)).toBeNull(); // 10x lower but under ₹50 apart? 3000-300 = 2700 < 5000
    expect(priceSurprise("EXPENSE", "Veg puff", 30000, prices)).toBeNull(); // other direction: no history
    expect(priceSurprise("INCOME", "Veg puff", 30000, { [k]: { medianMinor: 3000, n: 2 } })).toBeNull();
  });
});

describe("applying memory", () => {
  const cats = [{ slug: "sales", kind: "INCOME" }, { slug: "snack_sales", kind: "INCOME" }, { slug: "groceries", kind: "STOCK" }, { slug: "other_expense", kind: "OPERATING" }];
  const rec = (description: string): Interpretation => ({ intent: "record", language: "en", confidence: 0.9, drafts: [{ type: "EXPENSE", amount: 30, description, category: null, party: null, partyKind: null, paymentMode: null, date: null, time: null, quantity: null, unit: null, ambiguity: null, confidence: 0.9 } as never] } as never);
  it("turns an expense into the shop's remembered sale, and a sale into its remembered expense", () => {
    const mem = { [itemKey("kulfi")!]: { kind: "sale" as const, slug: "snack_sales" }, [itemKey("puff")!]: { kind: "expense" as const, slug: "other_expense" } };
    expect(applyMemory(rec("kulfi"), "kulfi 30", cats, mem).drafts[0]).toMatchObject({ type: "INCOME", category: "snack_sales" });
    expect(applyMemory(rec("puff"), "puff 30", cats, mem).drafts[0]).toMatchObject({ type: "EXPENSE", category: "other_expense" });
  });
  it("'bought' beats a remembered sale; unknown words are left alone", () => {
    const mem = { [itemKey("kulfi")!]: { kind: "sale" as const, slug: "sales" } };
    expect(applyMemory(rec("kulfi"), "bought kulfi 30", cats, mem).drafts[0].type).toBe("EXPENSE");
    expect(applyMemory(rec("ginger"), "ginger 30", cats, mem).drafts[0].type).toBe("EXPENSE");
  });
});

describe("learnHabits", () => {
  const row = (partyId: string | null, paymentMode: string) => ({ description: "milk", partyId, paymentMode });
  it("needs a clear majority and enough entries", async () => {
    const { learnHabits } = await import("./memory");
    expect(learnHabits([row(null, "UPI"), row(null, "UPI"), row(null, "UPI")])).toEqual({});
    const h = Object.values(learnHabits([row("p1", "UPI"), row("p1", "UPI"), row("p1", "UPI"), row(null, "UPI")]));
    expect(h[0]).toMatchObject({ mode: "UPI", partyId: "p1" });
    expect(Object.keys(learnHabits([row(null, "UPI"), row(null, "UPI"), row(null, "CASH"), row(null, "CASH")]))).toHaveLength(0);
  });
  it("ignores credit entries", async () => {
    const { learnHabits } = await import("./memory");
    expect(learnHabits([row("p1", "CREDIT"), row("p1", "CREDIT"), row("p1", "CREDIT")])).toEqual({});
  });
});
