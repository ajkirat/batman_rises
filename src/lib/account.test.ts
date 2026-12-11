import { describe, expect, it } from "vitest";
import { dbUp, newBusiness } from "@/test/helpers";
import { deleteBusiness, exportBusinessData } from "./account";
import { handleMessage } from "./engine/conversation";
import { rawDb } from "./db";

const up = await dbUp();
describe.skipIf(!up)("export and deletion", () => {
  it("exports only this business, with postings; hides hashes", async () => {
    const a = await newBusiness("tea_shop");
    const b = await newBusiness("tea_shop");
    await handleMessage({ from: a.phone, messageId: `a${Date.now()}`, method: "TEXT", text: "sold 1000, milk 300" });
    await handleMessage({ from: b.phone, messageId: `b${Date.now()}`, method: "TEXT", text: "sold 777" });
    const out = await exportBusinessData(a.business.id);
    expect(out.transactions).toHaveLength(2);
    expect(JSON.stringify(out)).not.toContain("phoneHash");
    expect(JSON.stringify(out)).not.toContain("pinHash");
    expect(out.members[0].phone).toBe(a.phone);
  });
  it("deletes everything for one business, leaves another untouched, logs the deletion", async () => {
    const a = await newBusiness("tea_shop");
    const b = await newBusiness("tea_shop");
    for (const x of [a, b]) await handleMessage({ from: x.phone, messageId: `d${Date.now()}${x.phone}`, method: "TEXT", text: "sold 500, milk 100" });
    await deleteBusiness(a.business.id);
    expect(await rawDb.transaction.count({ where: { businessId: a.business.id } })).toBe(0);
    expect(await rawDb.posting.count({ where: { businessId: a.business.id } })).toBe(0);
    expect(await rawDb.auditLog.count({ where: { businessId: a.business.id } })).toBe(0);
    expect(await rawDb.member.count({ where: { businessId: a.business.id } })).toBe(0);
    expect(await rawDb.deletionLog.count({ where: { businessId: a.business.id } })).toBe(1);
    expect(await rawDb.transaction.count({ where: { businessId: b.business.id } })).toBe(2);
    // and the ledger still cannot be deleted without that path
    await expect(rawDb.posting.deleteMany({ where: { businessId: b.business.id } })).rejects.toThrow();
  });
});
