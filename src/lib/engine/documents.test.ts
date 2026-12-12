import { afterEach, describe, expect, it, vi } from "vitest";
import { dbUp, newBusiness } from "@/test/helpers";
import { handleMessage } from "./conversation";
import { summarize } from "./analytics";
import { loadRows } from "./ledger";
import { parseReceipt } from "../vision/receipt";

const up = await dbUp();
let n = 0;
const bill = { is_receipt: true, vendor: "Sri Dairy", date: "2026-12-10", total: 1180, tax: 180, kind: "expense", items: [{ name: "Milk 20 L", amount: 1000 }] };
const stubVision = (r: object) => {
  process.env.ANTHROPIC_API_KEY = "test";
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ content: [{ type: "tool_use", input: r }] }), { status: 200 }));
};
afterEach(() => { vi.unstubAllGlobals(); delete process.env.ANTHROPIC_API_KEY; });
const photo = (phone: string, bytes: string) => handleMessage({ from: phone, messageId: `d${Date.now()}${++n}`, method: "IMAGE", text: null, media: { bytes: Buffer.from(bytes), mime: "image/jpeg" } });
const yes = (phone: string, id: string) => handleMessage({ from: phone, messageId: `d${Date.now()}${++n}`, method: "TEXT", text: null, buttonId: id });

describe("reading the model's answer", () => {
  const now = new Date("2026-12-11T10:00:00Z");
  it("survives missing optional fields and a null items list", () => {
    const r = parseReceipt({ is_receipt: true, total: 450 }, now);
    expect(r.readable).toBe(true);
    expect(r.total).toBe(450);
    expect(parseReceipt({ total: 450, items: null, vendor: null }, now).readable).toBe(true);
  });
  it("uses the lines' sum when no total is printed, and flags lines that do not match the total", () => {
    expect(parseReceipt({ is_receipt: true, items: [{ name: "a", amount: 100 }, { name: "b", amount: 50 }] }, now).total).toBe(150);
    expect(parseReceipt({ is_receipt: true, total: 999, items: [{ name: "a", amount: 100 }, { name: "b", amount: 50 }] }, now).mismatch).toBe(true);
  });
  it("not a bill, or garbage, is unreadable", () => {
    expect(parseReceipt({ is_receipt: false, items: [] }, now).readable).toBe(false);
    expect(parseReceipt("nonsense", now).readable).toBe(false);
  });
  it("fixes a day/month swap so 08/11 read as 11 Aug becomes 8 Nov", () => {
    expect(parseReceipt({ is_receipt: true, total: 10, date: "2026-08-11" }, new Date("2026-11-10T00:00:00Z")).date).toBe("2026-11-08");
  });
});

describe.skipIf(!up)("bill photos (real Postgres, stubbed vision)", () => {
  it("reads a bill, asks, records on yes, and refuses the same bill again (same file and re-photo)", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    stubVision(bill);
    const r = await photo(phone, "bytes-A");
    expect(r[0].text).toContain("₹1,180");
    expect(await db.transaction.count()).toBe(0);
    const done = await yes(phone, r[0].buttons![0].id);
    expect(done[0].text).toContain("₹1,180");
    expect(summarize(await loadRows(db)).totalSpend).toBe(118000);
    expect((await photo(phone, "bytes-A"))[0].text.toLowerCase()).toContain("already");
    expect((await photo(phone, "bytes-B-different-photo"))[0].text.toLowerCase()).toContain("already"); // same merchant|date|total
    expect(await db.transaction.count()).toBe(1);
  });

  it("a supplier's bill is an expense, and a plain bill with no sign of being the shop's own is too", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    stubVision({ ...bill, vendor: "Raju Stores", kind: "unknown" });
    const r = await photo(phone, "bytes-S");
    await yes(phone, r[0].buttons![0].id);
    expect(["EXPENSE", "PURCHASE"]).toContain((await db.transaction.findFirstOrThrow()).type);
  });

  it("a bill the shop wrote for a customer is offered as a sale, and the other button flips it", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    stubVision({ ...bill, vendor: "Raju Stores", kind: "sale", items: [{ name: "Veg puff", amount: 1180 }] });
    const r = await photo(phone, "bytes-SALE");
    expect(r[0].text).toMatch(/sale/i);
    expect(r[0].buttons).toHaveLength(3);
    await yes(phone, r[0].buttons![0].id);
    expect((await db.transaction.findFirstOrThrow()).type).toBe("INCOME");
  });

  it("'It was spending' on a bill offered as a sale records an expense", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    stubVision({ ...bill, vendor: "Raju Stores", kind: "sale", items: [{ name: "Veg puff", amount: 1180 }] });
    const r = await photo(phone, "bytes-FLIP");
    await yes(phone, r[0].buttons![1].id);
    expect(["EXPENSE", "PURCHASE"]).toContain((await db.transaction.findFirstOrThrow()).type);
  });

  it("something that is not a bill is never recorded", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    stubVision({ is_receipt: false, items: [] });
    expect((await photo(phone, "bytes-C"))[0].text.toLowerCase()).toContain("clear");
    expect(await db.transaction.count()).toBe(0);
  });

  it("saying no discards it", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    stubVision({ ...bill, merchant: "Other Shop" });
    const r = await photo(phone, "bytes-D");
    const id = r[0].buttons![2].id;
    expect((await yes(phone, id))[0].text).toBeTruthy();
    expect(await db.transaction.count()).toBe(0);
  });
});

import { billDirection } from "./documents";
describe("billDirection", () => {
  const r = (o: object) => ({ merchant: "Raju Stores", items: [{ name: "Sugar", amount: 100 }], kind: "unknown" as const, ...o });
  it("adds up the evidence", () => {
    expect(billDirection(r({}), { caption: null }).side).toBe("expense");
    expect(billDirection(r({ merchant: "Sri Tea Stall" }), { bizName: "Sri Tea Stall", caption: null }).side).toBe("sale");
    expect(billDirection(r({ kind: "sale" }), { caption: null }).side).toBe("sale");
    expect(billDirection(r({ kind: "sale" }), { caption: "bought this", supplierNames: ["Raju Stores"] }).side).toBe("expense");
    expect(billDirection(r({ items: [{ name: "Tea", amount: 50 }] }), { caption: "sold to customer", memory: { tea: { kind: "sale" } } }).side).toBe("sale");
  });
});
