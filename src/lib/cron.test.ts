import { describe, expect, it } from "vitest";
import { dbUp, newBusiness } from "@/test/helpers";
import { cronAuthorized, maintenance, periodKey, sendSummaries } from "./cron";
import { handleMessage } from "./engine/conversation";
import { rawDb } from "./db";
import type { OutMsg } from "./engine/respond";

const up = await dbUp();
describe("cron", () => {
  it("authorises only the exact bearer secret", () => {
    const r = (h?: string) => new Request("http://x", { headers: h ? { authorization: h } : {} });
    expect(cronAuthorized(r("Bearer abc"), "abc")).toBe(true);
    expect(cronAuthorized(r("Bearer abd"), "abc")).toBe(false);
    expect(cronAuthorized(r(), "abc")).toBe(false);
    expect(cronAuthorized(r("Bearer "), "")).toBe(false);
  });
  it("period keys", () => {
    expect(periodKey("DAILY", "2026-12-11")).toBe("2026-12-11");
    expect(periodKey("MONTHLY", "2026-12-11")).toBe("2026-11");
    expect(periodKey("MONTHLY", "2026-01-03")).toBe("2025-12");
    expect(periodKey("WEEKLY", "2026-12-11")).toBe("2026-W50");
  });
});
describe.skipIf(!up)("cron (real Postgres)", () => {
  it("sends a daily summary once per day, only to businesses that recorded something", { timeout: 120_000 }, async () => {
    const a = await newBusiness("tea_shop");
    await newBusiness("bakery"); // quiet
    await handleMessage({ from: a.phone, messageId: `c${Date.now()}`, method: "TEXT", text: "sold 2000, milk 300" });
    const sent: { to: string; m: OutMsg[] }[] = [];
    const send = async (to: string, m: OutMsg[]) => void sent.push({ to, m });
    await sendSummaries("DAILY", send);
    const mine = sent.filter((s) => s.to === a.phone);
    expect(mine).toHaveLength(1);
    expect(mine[0].m[0].text).toContain("₹2,000");
    expect(mine[0].m[0].text.toLowerCase()).toContain("not profit");
    await sendSummaries("DAILY", send);
    expect(sent.filter((s) => s.to === a.phone)).toHaveLength(1);
  });
  it("maintenance purges old message text but keeps the ledger", async () => {
    const a = await newBusiness("tea_shop");
    await handleMessage({ from: a.phone, messageId: `c${Date.now()}x`, method: "TEXT", text: "milk 300" });
    await a.db.message.updateMany({ data: { createdAt: new Date(Date.now() - 100 * 86_400_000) } });
    const r = await maintenance();
    expect(r.messages).toBeGreaterThan(0);
    expect(await a.db.message.count({ where: { createdAt: { lt: new Date(Date.now() - 90 * 86_400_000) } } })).toBe(0);
    expect(await a.db.transaction.count()).toBe(1);
    void rawDb;
  });
});
