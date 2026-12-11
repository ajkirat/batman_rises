// Double-entry engine. Pure and deterministic: a transaction in, balanced postings out.
// The user never sees debits and credits; they exist so cash movements, dues and profit can never be confused.
import type { Account, PaymentMode, TxnMeta, TxnType } from "./domain";

export type PostingLine = { account: Account; debitMinor: number; creditMinor: number; partyId?: string | null };

export type PostingInput = {
  type: TxnType;
  amountMinor: number;
  paymentMode: PaymentMode;
  partyId?: string | null;
  meta?: TxnMeta;
};

/** Cash and the till are CASH; UPI, bank transfer, cards and cheques all land in the bank. */
export const moneyAccount = (mode: PaymentMode): "CASH" | "BANK" => (mode === "CASH" ? "CASH" : "BANK");

const dr = (account: Account, amountMinor: number, partyId?: string | null): PostingLine => ({ account, debitMinor: amountMinor, creditMinor: 0, partyId: partyId ?? null });
const cr = (account: Account, amountMinor: number, partyId?: string | null): PostingLine => ({ account, debitMinor: 0, creditMinor: amountMinor, partyId: partyId ?? null });

export class PostingError extends Error {}

export function buildPostings(t: PostingInput): PostingLine[] {
  const a = t.amountMinor;
  if (!Number.isInteger(a) || a <= 0) throw new PostingError("Amount must be a positive whole number of paise");
  const p = t.partyId ?? null;
  const money = moneyAccount(t.paymentMode);
  const onCredit = t.paymentMode === "CREDIT";
  const need = (what: string) => {
    if (!p) throw new PostingError(`${what} needs a person`);
  };

  switch (t.type) {
    case "INCOME":
      // A sale on credit is a receivable, never cash.
      if (onCredit) {
        need("A sale on credit");
        return [dr("RECEIVABLE", a, p), cr("SALES", a)];
      }
      return [dr(money, a), cr("SALES", a)];
    case "CREDIT_GIVEN":
      need("Credit given");
      return [dr("RECEIVABLE", a, p), cr("SALES", a)];
    case "EXPENSE":
      if (onCredit) {
        need("An expense on credit");
        return [dr("OPERATING_EXPENSE", a), cr("PAYABLE", a, p)];
      }
      return [dr("OPERATING_EXPENSE", a), cr(money, a)];
    case "PURCHASE":
      if (onCredit) {
        need("A purchase on credit");
        return [dr("PURCHASES", a), cr("PAYABLE", a, p)];
      }
      return [dr("PURCHASES", a), cr(money, a)];
    case "CREDIT_RECEIVED":
      need("Credit received");
      return [dr(t.meta?.costKind === "OPERATING" ? "OPERATING_EXPENSE" : "PURCHASES", a), cr("PAYABLE", a, p)];
    // Settling something already owed moves cash against a due. It is not a second expense and not new revenue.
    case "SUPPLIER_PAYMENT":
      need("A supplier payment");
      return [dr("PAYABLE", a, p), cr(money, a)];
    case "CUSTOMER_PAYMENT":
      need("A customer payment");
      return [dr(money, a), cr("RECEIVABLE", a, p)];
    case "LOAN_RECEIVED":
      return [dr(money, a), cr("LOAN", a, p)];
    case "LOAN_REPAYMENT":
      return [dr("LOAN", a, p), cr(money, a)];
    case "OWNER_WITHDRAWAL":
      return [dr("OWNER_EQUITY", a), cr(money, a)];
    case "OWNER_INVESTMENT":
      return [dr(money, a), cr("OWNER_EQUITY", a)];
    case "EMPLOYEE_SALARY":
      return [dr("SALARY", a, p), cr(money, a)];
    case "EMPLOYEE_ADVANCE":
      need("An advance");
      return [dr("EMPLOYEE_ADVANCE", a, p), cr(money, a)];
    case "REFUND":
      if (t.meta?.refundFrom === "SUPPLIER") return [dr(money, a), cr("PURCHASES", a)]; // money back from a supplier
      if (t.meta?.refundFrom === "CUSTOMER") return [dr("SALES_RETURNS", a), cr(money, a)]; // money given back to a customer
      throw new PostingError("A refund must say whether it was to a customer or from a supplier");
    case "TRANSFER": {
      const tr = t.meta?.transfer;
      if (!tr || tr.from === tr.to) throw new PostingError("A transfer must say from where to where");
      return [dr(tr.to, a), cr(tr.from, a)];
    }
    case "WASTAGE":
      // Stock thrown away was already counted in purchases; this moves it from "bought" to "lost" so it is visible. Profit-neutral, cash-neutral.
      return [dr("WASTAGE", a), cr("PURCHASES", a)];
  }
}

/** The mirror image of a transaction's postings, for a reversal. */
export const reversePostings = (lines: PostingLine[]): PostingLine[] => lines.map((l) => ({ ...l, debitMinor: l.creditMinor, creditMinor: l.debitMinor }));

export function isBalanced(lines: PostingLine[]): boolean {
  const d = lines.reduce((s, l) => s + l.debitMinor, 0);
  const c = lines.reduce((s, l) => s + l.creditMinor, 0);
  return d === c && d > 0;
}

/** Balance of an account as debit minus credit. Assets/expenses read positive when normal; liabilities/income read negative. */
export function netDebit(lines: { account: Account; debitMinor: number; creditMinor: number }[], account: Account): number {
  return lines.filter((l) => l.account === account).reduce((s, l) => s + l.debitMinor - l.creditMinor, 0);
}
