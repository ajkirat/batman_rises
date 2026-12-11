import { describe, expect, it } from "vitest";
import { dbUp, newBusiness } from "@/test/helpers";
import { consumeLoginLink, issueLoginLink, issueOtp, rateLimit, verifyOtp } from "./auth";

const up = await dbUp();
describe.skipIf(!up)("dashboard sign-in", () => {
  it("a login link works exactly once and expires", async () => {
    const { owner } = await newBusiness();
    const url = await issueLoginLink(owner.id, "https://x.test");
    const t = new URL(url).searchParams.get("t")!;
    expect((await consumeLoginLink(t))?.id).toBe(owner.id);
    expect(await consumeLoginLink(t)).toBeNull();
    const url2 = await issueLoginLink(owner.id, "https://x.test", new Date(Date.now() - 20 * 60_000));
    expect(await consumeLoginLink(new URL(url2).searchParams.get("t")!)).toBeNull();
    expect(await consumeLoginLink("nonsense")).toBeNull();
  });

  it("an OTP is bound to its number, single-use, and locks after 5 wrong tries", async () => {
    const { owner, phone } = await newBusiness();
    const other = await newBusiness();
    const o = (await issueOtp(phone))!;
    expect(await verifyOtp(other.phone, o.code)).toBeNull();
    expect((await verifyOtp(phone, o.code))?.id).toBe(owner.id);
    expect(await verifyOtp(phone, o.code)).toBeNull();
    const o2 = (await issueOtp(phone))!;
    const wrong = o2.code === "000000" ? "111111" : "000000";
    for (let i = 0; i < 5; i++) await verifyOtp(phone, wrong);
    expect(await verifyOtp(phone, o2.code)).toBeNull(); // locked even with the right code
  });

  it("unknown numbers get no code", async () => {
    expect(await issueOtp("9000000000")).toBeNull();
  });

  it("rate limit allows N then refuses, and resets", async () => {
    const k = `t:${Date.now()}`;
    const r = [] as boolean[];
    for (let i = 0; i < 4; i++) r.push(await rateLimit(k, 3, 60));
    expect(r).toEqual([true, true, true, false]);
    expect(await rateLimit(k, 3, 60, new Date(Date.now() + 61_000))).toBe(true);
  });
});
