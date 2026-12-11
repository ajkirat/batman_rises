import { afterEach, describe, expect, it, vi } from "vitest";
import { dbUp, newBusiness } from "@/test/helpers";
import { handleMessage } from "./conversation";
import { summarize } from "./analytics";
import { loadRows } from "./ledger";
import { itemsAddUp } from "../vision/receipt";

const up = await dbUp();
let n = 0;
const bill = { readable: true, merchant: "Sri Dairy", date: "2026-12-10", total: 1180, tax: 180, kind: "expense", items: [{ name: "Milk 20 L", amount: 1000 }] };
const stubVision = (r: object) => {
  process.env.ANTHROPIC_API_KEY = "test";
  vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ content: [{ type: "tool_use", input: r }] }), { status: 200 }));
};
afterEach(() => { vi.unstubAllGlobals(); delete process.env.ANTHROPIC_API_KEY; });
const photo = (phone: string, bytes: string) => handleMessage({ from: phone, messageId: `d${Date.now()}${++n}`, method: "IMAGE", text: null, media: { bytes: Buffer.from(bytes), mime: "image/jpeg" } });
const yes = (phone: string, id: string) => handleMessage({ from: phone, messageId: `d${Date.now()}${++n}`, method: "TEXT", text: null, buttonId: id });

describe("receipt arithmetic", () => {
  it("items + tax must agree with the total", () => {
    expect(itemsAddUp({ ...bill, kind: "expense" } as never)).toBe(true);
    expect(itemsAddUp({ ...bill, total: 7180, kind: "expense" } as never)).toBe(false);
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

  it("an unreadable or inconsistent bill is never recorded", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    stubVision({ ...bill, total: 9999 });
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
