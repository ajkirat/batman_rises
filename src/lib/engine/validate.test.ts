import { describe, expect, it } from "vitest";
import { seedCategories } from "../catalog";
import { blankDraft, type Draft } from "../nlu/schema";
import { validateDraft, type ValidationCtx } from "./validate";

const ctx = (o: Partial<ValidationCtx> = {}): ValidationCtx => ({
  today: "2026-12-11", parties: [], categories: seedCategories("tea_shop"), categoryStats: {}, stepUpThresholdMinor: 1_000_000, grounded: null, ...o,
});
const d = (p: Partial<Draft>): Draft => ({ ...blankDraft(), confidence: 0.9, ...p });
const party = (o: object) => ({ id: "p1", name: "Ramesh", kind: "SUPPLIER" as const, aliases: [], receivableMinor: 0, payableMinor: 0, ...o });

describe("validation", () => {
  it("a clear expense is ready, with date and cash defaults", () => {
    const o = validateDraft(d({ type: "EXPENSE", amount: 200, category: "petrol" }), ctx());
    expect(o.status).toBe("ready");
    if (o.status === "ready") expect(o.txn).toMatchObject({ amountMinor: 20000, categorySlug: "fuel", date: "2026-12-11", paymentMode: "CASH" });
  });
  it("milk bought is stock (purchase); petrol bought is a running cost (expense)", () => {
    const a = validateDraft(d({ type: "EXPENSE", amount: 300, category: "milk" }), ctx());
    const b = validateDraft(d({ type: "PURCHASE", amount: 300, category: "petrol" }), ctx());
    expect(a.status === "ready" && a.txn.type).toBe("PURCHASE");
    expect(b.status === "ready" && b.txn.type).toBe("EXPENSE");
  });
  it("never assumes a missing amount", () => {
    const o = validateDraft(d({ type: "EXPENSE", amount: null, category: "milk" }), ctx());
    expect(o.status === "ask" && o.question.kind).toBe("amount");
  });
  it("'I paid Ramesh 3000' asks supplier / advance / salary / other", () => {
    const o = validateDraft(d({ type: null, amount: 3000, party: "Ramesh", ambiguity: "payee_role", confidence: 0.4 }), ctx());
    expect(o.status).toBe("ask");
    if (o.status === "ask") {
      expect(o.question.kind).toBe("payee");
      expect(o.question.options.map((x) => x.label)).toEqual(["opt.supplier_payment", "opt.employee_advance", "opt.salary", "opt.other_expense"]);
    }
  });
  it("an advance to someone unknown asks whether they are an employee", () => {
    const o = validateDraft(d({ type: "EMPLOYEE_ADVANCE", amount: 300, party: "Ramesh", ambiguity: "payee_role" }), ctx());
    expect(o.status === "ask" && o.question.kind).toBe("advance_role");
  });
  it("paying a supplier with nothing due is questioned, not silently booked", () => {
    const o = validateDraft(d({ type: "SUPPLIER_PAYMENT", amount: 500, party: "Ramesh", partyKind: "SUPPLIER" }), ctx({ parties: [party({})] }));
    expect(o.status === "ask" && o.question.kind).toBe("supplier_no_due");
  });
  it("paying a supplier what is due is a settlement, ready", () => {
    const o = validateDraft(d({ type: "SUPPLIER_PAYMENT", amount: 500, party: "Ramesh", partyKind: "SUPPLIER" }), ctx({ parties: [party({ payableMinor: 80000 })] }));
    expect(o.status).toBe("ready");
  });
  it("a customer paying with nothing due may be a new sale", () => {
    const o = validateDraft(d({ type: "CUSTOMER_PAYMENT", amount: 500, party: "Suresh" }), ctx());
    expect(o.status === "ask" && o.question.kind).toBe("customer_no_due");
  });
  it("credit sale needs a name", () => {
    const o = validateDraft(d({ type: "INCOME", amount: 500, paymentMode: "CREDIT", category: "sales" }), ctx());
    expect(o.status === "ask" && o.question.kind).toBe("party");
  });
  it("two people called Ramesh: asks which", () => {
    const o = validateDraft(d({ type: null, amount: 500, party: "Ramesh", ambiguity: "payee_role" }), ctx({ parties: [party({ id: "a" }), party({ id: "b", kind: "EMPLOYEE" })] }));
    expect(o.status === "ask" && o.question.kind).toBe("which_party");
  });
  it("a learned alias resolves to the person", () => {
    const o = validateDraft(d({ type: "SUPPLIER_PAYMENT", amount: 500, party: "babu" }), ctx({ parties: [party({ id: "b", name: "Babu Dairy", aliases: [], payableMinor: 90000 })] }));
    expect(o.status === "ready" && o.txn.partyId).toBe("b");
  });
  it("home spending asks business or personal", () => {
    const o = validateDraft(d({ type: "PURCHASE", amount: 800, category: "rice_dal", ambiguity: "personal" }), ctx());
    expect(o.status === "ask" && o.question.kind).toBe("personal");
  });
  it("refund and transfer need direction", () => {
    expect((validateDraft(d({ type: "REFUND", amount: 100 }), ctx()) as { question: { kind: string } }).question.kind).toBe("refund");
    expect((validateDraft(d({ type: "TRANSFER", amount: 100 }), ctx()) as { question: { kind: string } }).question.kind).toBe("transfer");
  });
  it("low confidence, future date, ungrounded amount and big owner withdrawals need a yes", () => {
    expect((validateDraft(d({ type: "EXPENSE", amount: 100, category: "petrol", confidence: 0.6 }), ctx()) as { reason: string }).reason).toBe("low");
    expect((validateDraft(d({ type: "EXPENSE", amount: 100, category: "petrol", date: "2026-12-20" }), ctx()) as { reason: string }).reason).toBe("future");
    expect((validateDraft(d({ type: "EXPENSE", amount: 100, category: "petrol", date: "2026-06-01" }), ctx()) as { reason: string }).reason).toBe("old");
    expect((validateDraft(d({ type: "EXPENSE", amount: 999, category: "petrol" }), ctx({ grounded: new Set([100]) })) as { reason: string }).reason).toBe("ungrounded");
    expect((validateDraft(d({ type: "OWNER_WITHDRAWAL", amount: 50000 }), ctx()) as { reason: string }).reason).toBe("big");
  });
  it("an amount far above usual for that category is questioned", () => {
    const o = validateDraft(d({ type: "PURCHASE", amount: 9000, category: "milk" }), ctx({ categoryStats: { groceries: { avgMinor: 30000, n: 20 } } }));
    expect(o.status === "confirm" && o.reason).toBe("unusual");
  });
  it("a repeat of a just-recorded entry asks", () => {
    const o = validateDraft(d({ type: "EXPENSE", amount: 100, category: "petrol" }), ctx({ isDuplicate: () => true }));
    expect(o.status === "confirm" && o.reason).toBe("duplicate");
  });
  it("an absurd amount is not accepted", () => {
    expect(validateDraft(d({ type: "EXPENSE", amount: 5e9, category: "petrol" }), ctx()).status).toBe("ask");
  });
});
