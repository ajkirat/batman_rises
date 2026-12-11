import { beforeAll, describe, expect, it } from "vitest";
import { dbUp, newBusiness } from "@/test/helpers";
import { rawDb } from "../db";
import { forBusiness, TenantViolation } from "../tenant-db";
import { balances, loadParties, loadRows, recordTransaction, reverseTransaction, replaceTransaction, findTargets, type Actor, type Provenance } from "./ledger";
import { summarize } from "./analytics";
import type { Resolved } from "./validate";

const up = await dbUp();
const actor: Actor = { id: null, name: "test", channel: "system" };
const prov = (o: Partial<Provenance> = {}): Provenance => ({ language: "en", method: "TEXT", confirmation: "AUTO", ...o });
const R = (o: Partial<Resolved>): Resolved => ({
  type: "EXPENSE", amountMinor: 30000, categorySlug: "petrol", description: null, date: "2026-12-11", time: null, paymentMode: "CASH",
  partyId: null, partyName: null, partyKind: null, meta: {}, confidence: 1, notes: null, ...o,
});

describe.skipIf(!up)("ledger (real Postgres)", () => {
  beforeAll(() => {});

  it("records with balanced postings and a running number; cash balance follows", async () => {
    const { db } = await newBusiness();
    const sale = await recordTransaction(db, R({ type: "INCOME", amountMinor: 250000, categorySlug: "sales" }), actor, prov());
    const exp = await recordTransaction(db, R({ type: "PURCHASE", amountMinor: 60000, categorySlug: "milk" }), actor, prov());
    expect([sale.seq, exp.seq]).toEqual([1, 2]);
    const b = await balances(db);
    expect(b.cashMinor).toBe(250000 - 60000);
    const s = summarize(await loadRows(db));
    expect([s.sales, s.totalSpend, s.net]).toEqual([250000, 60000, 190000]);
  });

  it("UPI goes to the bank, not the till; owner withdrawal and transfer are not income or expense", async () => {
    const { db } = await newBusiness();
    await recordTransaction(db, R({ type: "INCOME", amountMinor: 100000, paymentMode: "UPI", categorySlug: "sales" }), actor, prov());
    await recordTransaction(db, R({ type: "OWNER_WITHDRAWAL", amountMinor: 20000, categorySlug: null }), actor, prov());
    await recordTransaction(db, R({ type: "TRANSFER", amountMinor: 5000, categorySlug: null, meta: { transfer: { from: "BANK", to: "CASH" } } }), actor, prov());
    const b = await balances(db);
    expect(b.bankMinor).toBe(100000 - 5000);
    expect(b.cashMinor).toBe(-20000 + 5000);
    const s = summarize(await loadRows(db));
    expect([s.sales, s.totalSpend]).toEqual([100000, 0]);
    expect(s.ownerWithdrawals).toBe(20000);
  });

  it("credit sale, then the customer pays: due appears and clears, revenue counted once", async () => {
    const { db } = await newBusiness();
    await recordTransaction(db, R({ type: "CREDIT_GIVEN", amountMinor: 50000, categorySlug: "sales", partyName: "Suresh", partyKind: "CUSTOMER", paymentMode: "CREDIT" }), actor, prov());
    let p = (await loadParties(db)).find((x) => x.name === "Suresh")!;
    expect(p.receivableMinor).toBe(50000);
    expect((await balances(db)).cashMinor).toBe(0);
    await recordTransaction(db, R({ type: "CUSTOMER_PAYMENT", amountMinor: 50000, categorySlug: null, partyId: p.id, partyName: "Suresh", partyKind: "CUSTOMER" }), actor, prov());
    p = (await loadParties(db)).find((x) => x.name === "Suresh")!;
    expect(p.receivableMinor).toBe(0);
    expect((await balances(db)).cashMinor).toBe(50000);
    expect(summarize(await loadRows(db)).sales).toBe(50000);
  });

  it("supplier on credit: payable rises, paying it is not a second expense", async () => {
    const { db } = await newBusiness();
    await recordTransaction(db, R({ type: "CREDIT_RECEIVED", amountMinor: 90000, categorySlug: "milk", partyName: "Babu Dairy", partyKind: "SUPPLIER", paymentMode: "CREDIT" }), actor, prov());
    const p = (await loadParties(db)).find((x) => x.name === "Babu Dairy")!;
    expect(p.payableMinor).toBe(90000);
    await recordTransaction(db, R({ type: "SUPPLIER_PAYMENT", amountMinor: 90000, categorySlug: null, partyId: p.id, partyName: p.name, partyKind: "SUPPLIER" }), actor, prov());
    expect((await loadParties(db)).find((x) => x.name === "Babu Dairy")!.payableMinor).toBe(0);
    expect(summarize(await loadRows(db)).totalSpend).toBe(90000);
    expect((await balances(db)).cashMinor).toBe(-90000);
  });

  it("the same WhatsApp message line is never recorded twice", async () => {
    const { db } = await newBusiness();
    const a = await recordTransaction(db, R({}), actor, prov({ sourceMessageId: "wamid.X", sourceIndex: 0 }));
    const b = await recordTransaction(db, R({}), actor, prov({ sourceMessageId: "wamid.X", sourceIndex: 0 }));
    expect(a.created).toBe(true);
    expect(b.created).toBe(false);
    expect(b.id).toBe(a.id);
    expect((await loadRows(db)).length).toBe(1);
    expect((await balances(db)).cashMinor).toBe(-30000);
  });

  it("reversal keeps both records, leaves nothing in the totals, and is audited", async () => {
    const { db } = await newBusiness();
    const t = await recordTransaction(db, R({ amountMinor: 45000 }), actor, prov());
    await reverseTransaction(db, t.id, actor, "mistake");
    expect(await loadRows(db)).toHaveLength(0);
    expect((await balances(db)).cashMinor).toBe(0);
    const all = await db.transaction.findMany({ orderBy: { seq: "asc" } });
    expect(all.map((x) => [x.seq, x.status, x.reversesId ? "reversal" : "original"])).toEqual([[1, "REVERSED", "original"], [2, "CONFIRMED", "reversal"]]);
    await expect(reverseTransaction(db, t.id, actor)).rejects.toThrow();
    const log = await db.auditLog.findMany({ where: { entityId: t.id }, orderBy: { at: "asc" } });
    expect(log.map((l) => l.action)).toEqual(["transaction.created", "transaction.reversed"]);
  });

  it("an edit replaces: old stays as reversed history, new is linked, totals show only the new", async () => {
    const { db } = await newBusiness();
    const t = await recordTransaction(db, R({ type: "PURCHASE", categorySlug: "milk", amountMinor: 50000 }), actor, prov());
    const n = await replaceTransaction(db, t.id, R({ type: "PURCHASE", categorySlug: "milk", amountMinor: 45000 }), actor, prov());
    const rows = await loadRows(db);
    expect(rows).toHaveLength(1);
    expect(rows[0].amountMinor).toBe(45000);
    expect((await balances(db)).cashMinor).toBe(-45000);
    const linked = await db.transaction.findFirst({ where: { id: n.id } });
    expect(linked?.supersedesId).toBe(t.id);
    expect(await db.transaction.count()).toBe(3);
  });

  it("finds yesterday's milk by words, and 'the last one'", async () => {
    const { db } = await newBusiness();
    await recordTransaction(db, R({ type: "PURCHASE", categorySlug: "groceries", description: "Milk", date: "2026-12-10", amountMinor: 50000 }), actor, prov());
    await recordTransaction(db, R({ amountMinor: 12000 }), actor, prov());
    const m = await findTargets(db, { which: null, category: null, item: "Milk", party: null, date: "2026-12-10", amount: 500, type: null }, []);
    expect(m).toHaveLength(1);
    const byGroup = await findTargets(db, { which: null, category: "groceries", item: null, party: null, date: "2026-12-10", amount: 500, type: null }, []);
    expect(byGroup).toHaveLength(1);
    const other = await findTargets(db, { which: null, category: null, item: "Sugar", party: null, date: "2026-12-10", amount: 500, type: null }, []);
    expect(other).toHaveLength(0);
    const last = await findTargets(db, { which: "last", category: null, item: null, party: null, date: null, amount: null, type: null }, []);
    expect(last[0].amountMinor).toBe(12000);
  });

  describe("database-level integrity (holds even if application code is wrong)", () => {
    it("unbalanced postings are rejected at commit", async () => {
      const { business } = await newBusiness();
      await expect(
        rawDb.$transaction(async (tx) => {
          const t = await tx.transaction.create({ data: { businessId: business.id, seq: 99, type: "EXPENSE", amountMinor: 100, txnDate: new Date("2026-12-11") } });
          await tx.posting.create({ data: { businessId: business.id, transactionId: t.id, account: "CASH", debitMinor: 0, creditMinor: 100, txnDate: new Date("2026-12-11") } });
        }),
      ).rejects.toThrow(/balance/i);
    });
    it("zero or negative amounts are rejected", async () => {
      const { business } = await newBusiness();
      await expect(rawDb.transaction.create({ data: { businessId: business.id, seq: 98, type: "EXPENSE", amountMinor: 0, txnDate: new Date("2026-12-11") } })).rejects.toThrow();
    });
    it("postings and the audit log cannot be edited or deleted", async () => {
      const { db, business } = await newBusiness();
      const t = await recordTransaction(db, R({}), actor, prov());
      await expect(rawDb.posting.deleteMany({ where: { transactionId: t.id } })).rejects.toThrow(/post a reversal/i);
      await expect(rawDb.posting.updateMany({ where: { transactionId: t.id }, data: { debitMinor: 1 } })).rejects.toThrow();
      await expect(rawDb.auditLog.deleteMany({ where: { businessId: business.id } })).rejects.toThrow(/append-only/i);
      await expect(rawDb.auditLog.updateMany({ where: { businessId: business.id }, data: { action: "x" } })).rejects.toThrow(/append-only/i);
    });
  });
});

describe.skipIf(!up)("tenant isolation", () => {
  it("one business never sees or changes another's records", async () => {
    const a = await newBusiness();
    const b = await newBusiness();
    const ta = await recordTransaction(a.db, R({ amountMinor: 11100 }), actor, prov());
    await recordTransaction(b.db, R({ amountMinor: 22200 }), actor, prov());
    expect((await loadRows(a.db)).map((r) => r.amountMinor)).toEqual([11100]);
    expect((await loadRows(b.db)).map((r) => r.amountMinor)).toEqual([22200]);
    // B cannot read A's record by id
    expect(await b.db.transaction.findFirst({ where: { id: ta.id } })).toBeNull();
    expect(await b.db.transaction.findUnique({ where: { id: ta.id } })).toBeNull();
    // B cannot change or delete it
    expect((await b.db.transaction.updateMany({ where: { id: ta.id }, data: { notes: "pwned" } })).count).toBe(0);
    await expect(reverseTransaction(b.db, ta.id, actor)).rejects.toThrow();
    expect((await a.db.transaction.findFirst({ where: { id: ta.id } }))?.notes).toBeNull();
    // Naming the other business explicitly is refused outright
    await expect(b.db.transaction.findMany({ where: { businessId: a.business.id } })).rejects.toThrow(TenantViolation);
    await expect(b.db.transaction.create({ data: { businessId: a.business.id, seq: 77, type: "EXPENSE", amountMinor: 1, txnDate: new Date() } })).rejects.toThrow(TenantViolation);
    // Counts and aggregates are scoped
    expect(await b.db.transaction.count()).toBe(1);
    expect((await b.db.posting.aggregate({ _sum: { debitMinor: true } }))._sum.debitMinor).toBe(22200);
    // Categories, parties, members, audit
    expect((await b.db.category.findMany()).every((c) => c.businessId === b.business.id)).toBe(true);
    expect((await b.db.member.findMany()).map((m) => m.businessId)).toEqual([b.business.id]);
    expect((await b.db.auditLog.findMany()).every((l) => l.businessId === b.business.id)).toBe(true);
    // Operations that could escape scope are not exposed
    await expect((b.db.transaction as unknown as { deleteMany: (a: object) => Promise<unknown> }).deleteMany({ where: { id: ta.id } })).resolves.toMatchObject({ count: 0 });
    expect(forBusiness(a.business.id)).toBeTruthy();
  });

  it("the same phone number cannot be registered to two businesses", async () => {
    const a = await newBusiness();
    const { createBusiness } = await import("./ledger");
    await expect(createBusiness({ name: "dup", type: "bakery", language: null, ownerName: "X", ownerPhone: a.phone })).rejects.toThrow(/already/);
  });
});
