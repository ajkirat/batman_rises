import { describe, expect, it } from "vitest";
import { dbUp, newBusiness } from "@/test/helpers";
import { autoRemind, cronAuthorized, kindsFor, maintenance, periodKey, runDaily, sendSummaries } from "./cron";
import { handleMessage } from "./engine/conversation";
import { rawDb } from "./db";
import { encrypt } from "./crypto";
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
    const [pic, full] = mine[0].m;
    expect(pic.image?.mime).toBe("image/jpeg"); // the receipt-style picture first, then the full text
    expect(full.text).toContain("₹2,000");
    expect(full.text.toLowerCase()).toContain("not profit");
    await sendSummaries("DAILY", send);
    expect(sent.filter((s) => s.to === a.phone)).toHaveLength(1);
  });
  it("sends the udhaar nudge once a week, only when someone is overdue, with a one-tap button", { timeout: 120_000 }, async () => {
    const a = await newBusiness("tea_shop");
    await a.db.business.update({ where: { id: "" }, data: { preferredLanguage: "en" } });
    await handleMessage({ from: a.phone, messageId: `u${Date.now()}`, method: "TEXT", text: "ramesh ko 1500 udhaar diya" });
    const sent: { to: string; m: OutMsg[] }[] = [];
    const send = async (to: string, m: OutMsg[]) => void sent.push({ to, m });
    await sendSummaries("UDHAAR", send);
    expect(sent.filter((s) => s.to === a.phone)).toHaveLength(0); // recent: not overdue
    await a.db.transaction.updateMany({ data: { txnDate: new Date(Date.now() - 30 * 86_400_000) } });
    await sendSummaries("UDHAAR", send);
    await sendSummaries("UDHAAR", send);
    const mine = sent.filter((s) => s.to === a.phone);
    expect(mine).toHaveLength(1);
    expect(mine[0].m[0].text).toContain("Ramesh");
    expect(mine[0].m[0].buttons![0].id).toBe("a:remindall");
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

  it("each evening sends what is due: daily always, weekly on Sunday, udhaar on Saturday, monthly on the 1st", () => {
    expect(kindsFor("2026-12-09")).toEqual(["DAILY"]); // Wednesday
    expect(kindsFor("2026-12-13")).toEqual(["DAILY", "WEEKLY"]); // Sunday
    expect(kindsFor("2026-12-12")).toEqual(["DAILY", "UDHAAR"]); // Saturday
    expect(kindsFor("2027-01-01")).toEqual(["DAILY", "MONTHLY"]);
  });

  it("the daily job reports what it did and is safe to run twice", async () => {
    const sent: string[] = [];
    const now = new Date("2026-12-09T15:30:00Z");
    const a = await runDaily(async (to) => { sent.push(to); }, now);
    const b = await runDaily(async (to) => { sent.push(to); }, now);
    expect(a.today).toBe("2026-12-09");
    expect(a).toHaveProperty("DAILY");
    expect(a).toHaveProperty("maintenance");
    expect((b as unknown as { DAILY: { sent: number } }).DAILY.sent).toBe(0);
  }, 60_000);

  it("automatic reminders: only when switched on, only to overdue customers with a number, once a week, never after STOP", { timeout: 120_000 }, async () => {
    const a = await newBusiness("tea_shop");
    await a.db.business.update({ where: { id: "" }, data: { preferredLanguage: "en" } });
    await handleMessage({ from: a.phone, messageId: `ar1${Date.now()}`, method: "TEXT", text: "ramesh ko 1500 udhaar diya" });
    const party = await a.db.party.findFirstOrThrow();
    await a.db.party.update({ where: { id: party.id }, data: { phoneEnc: encrypt("9876501234") } });
    // make the credit old enough to count as overdue
    await a.db.transaction.updateMany({ where: { partyId: party.id }, data: { txnDate: new Date(Date.now() - 30 * 86_400_000) } });
    const tpl = { name: "udhaar_reminder", langs: ["en"] };
    const sentTo: { to: string; params: string[] }[] = [];
    const sendTpl = async (to: string, x: { name: string; lang: string; params: string[] }) => void sentTo.push({ to, params: x.params });
    const notes: string[] = [];
    const send = async (_to: string, m: OutMsg[]) => void notes.push(m[0].text);

    await autoRemind(tpl, sendTpl, send); // switched off: nothing
    expect(sentTo.filter((s) => s.to.endsWith("9876501234"))).toHaveLength(0);

    const on = await handleMessage({ from: a.phone, messageId: `ar2${Date.now()}`, method: "TEXT", text: "auto reminders on" });
    expect(on[0].text).toMatch(/unavailable|not switched on|ON/);
    process.env.WHATSAPP_UDHAAR_TEMPLATE = "udhaar_reminder";
    const on2 = await handleMessage({ from: a.phone, messageId: `ar3${Date.now()}`, method: "TEXT", text: "auto reminders on" });
    expect(on2[0].text).toMatch(/ON/);

    await autoRemind(tpl, sendTpl, send);
    const mine = sentTo.filter((s) => s.to.endsWith("9876501234"));
    expect(mine).toHaveLength(1);
    expect(mine[0].params[0]).toBe("Ramesh");
    expect(mine[0].params[2]).toBe("₹1,500");
    expect(notes.join(" ")).toMatch(/Ramesh/);
    await autoRemind(tpl, sendTpl, send); // same day: no second send
    expect(sentTo.filter((s) => s.to.endsWith("9876501234"))).toHaveLength(1);

    // the customer replies STOP: no more, and they are not signed up as a shop
    const stop = await handleMessage({ from: "919876501234", messageId: `ar4${Date.now()}`, method: "TEXT", text: "STOP" });
    expect(stop[0].text).toMatch(/not get payment reminders/);
    expect((await a.db.party.findFirstOrThrow()).remindOptOut).toBe(true);
    const chat = await handleMessage({ from: "919876501234", messageId: `ar5${Date.now()}`, method: "TEXT", text: "hello" });
    expect(chat[0].text).toMatch(/automatic payment reminder/);
    delete process.env.WHATSAPP_UDHAAR_TEMPLATE;
  });
});
