import { describe, expect, it } from "vitest";
import { TXN_TYPES, type TxnType } from "./domain";
import { buildPostings, isBalanced, netDebit, PostingError, reversePostings } from "./postings";

const base = { amountMinor: 50_000, paymentMode: "CASH" as const, partyId: "p1" };
const meta = (t: TxnType) => (t === "REFUND" ? { refundFrom: "CUSTOMER" as const } : t === "TRANSFER" ? { transfer: { from: "CASH" as const, to: "BANK" as const } } : {});

describe("postings", () => {
  it("every one of the 16 transaction types balances", () => {
    for (const type of TXN_TYPES) {
      const lines = buildPostings({ ...base, type, meta: meta(type) });
      expect(isBalanced(lines), type).toBe(true);
    }
  });

  it("a sale in cash raises cash and sales", () => {
    const l = buildPostings({ ...base, type: "INCOME", partyId: null });
    expect(netDebit(l, "CASH")).toBe(50_000);
    expect(netDebit(l, "SALES")).toBe(-50_000);
  });

  it("UPI sales land in the bank, not the till", () => {
    const l = buildPostings({ ...base, type: "INCOME", paymentMode: "UPI", partyId: null });
    expect(netDebit(l, "BANK")).toBe(50_000);
    expect(netDebit(l, "CASH")).toBe(0);
  });

  it("owner withdrawal is not an expense", () => {
    const l = buildPostings({ ...base, type: "OWNER_WITHDRAWAL", partyId: null });
    expect(netDebit(l, "OPERATING_EXPENSE")).toBe(0);
    expect(netDebit(l, "PURCHASES")).toBe(0);
    expect(netDebit(l, "OWNER_EQUITY")).toBe(50_000);
  });

  it("cash to bank transfer is not income", () => {
    const l = buildPostings({ ...base, type: "TRANSFER", partyId: null, meta: { transfer: { from: "CASH", to: "BANK" } } });
    expect(netDebit(l, "SALES")).toBe(0);
    expect(netDebit(l, "CASH")).toBe(-50_000);
    expect(netDebit(l, "BANK")).toBe(50_000);
  });

  it("paying an existing supplier due reduces what we owe and is not a second expense", () => {
    const l = buildPostings({ ...base, type: "SUPPLIER_PAYMENT" });
    expect(netDebit(l, "PAYABLE")).toBe(50_000);
    expect(netDebit(l, "PURCHASES") + netDebit(l, "OPERATING_EXPENSE")).toBe(0);
  });

  it("a customer paying an existing due is not new revenue", () => {
    const l = buildPostings({ ...base, type: "CUSTOMER_PAYMENT" });
    expect(netDebit(l, "SALES")).toBe(0);
    expect(netDebit(l, "RECEIVABLE")).toBe(-50_000);
  });

  it("credit given is revenue plus a receivable", () => {
    const l = buildPostings({ ...base, type: "CREDIT_GIVEN" });
    expect(netDebit(l, "SALES")).toBe(-50_000);
    expect(netDebit(l, "RECEIVABLE")).toBe(50_000);
  });

  it("an expense on credit creates a payable and no cash movement", () => {
    const l = buildPostings({ ...base, type: "EXPENSE", paymentMode: "CREDIT" });
    expect(netDebit(l, "PAYABLE")).toBe(-50_000);
    expect(netDebit(l, "CASH")).toBe(0);
  });

  it("wastage changes no cash and keeps total cost the same", () => {
    const l = buildPostings({ ...base, type: "WASTAGE", partyId: null });
    expect(netDebit(l, "WASTAGE") + netDebit(l, "PURCHASES")).toBe(0);
    expect(netDebit(l, "CASH")).toBe(0);
  });

  it("a reversal cancels the original exactly", () => {
    const l = buildPostings({ ...base, type: "EXPENSE", partyId: null });
    const both = [...l, ...reversePostings(l)];
    expect(netDebit(both, "CASH")).toBe(0);
    expect(netDebit(both, "OPERATING_EXPENSE")).toBe(0);
    expect(isBalanced(reversePostings(l))).toBe(true);
  });

  it("refuses what it cannot book honestly", () => {
    expect(() => buildPostings({ ...base, type: "SUPPLIER_PAYMENT", partyId: null })).toThrow(PostingError);
    expect(() => buildPostings({ ...base, type: "REFUND" })).toThrow(PostingError);
    expect(() => buildPostings({ ...base, type: "TRANSFER", meta: { transfer: { from: "CASH", to: "CASH" } } })).toThrow(PostingError);
    expect(() => buildPostings({ ...base, type: "EXPENSE", amountMinor: 0 })).toThrow(PostingError);
    expect(() => buildPostings({ ...base, type: "EXPENSE", amountMinor: 10.5 })).toThrow(PostingError);
  });
});
