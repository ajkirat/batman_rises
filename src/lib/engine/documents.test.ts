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

  it("a bill is always an expense, even if the reader calls it a sale", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    stubVision({ ...bill, vendor: "Raju Stores", kind: "sale" });
    const r = await photo(phone, "bytes-S");
    await yes(phone, r[0].buttons![0].id);
    const t = await db.transaction.findFirstOrThrow();
    expect(["EXPENSE", "PURCHASE"]).toContain(t.type);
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
    const id = r[0].buttons![1].id;
    expect((await yes(phone, id))[0].text).toBeTruthy();
    expect(await db.transaction.count()).toBe(0);
  });
});
