// Plain domain vocabulary shared by every pure module. No database, no framework: safe to unit test anywhere.

export const LANGS = ["en", "hi", "kn", "te", "ml"] as const;
export type Lang = (typeof LANGS)[number];
export const LANG_NAMES: Record<Lang, string> = { en: "English", hi: "हिन्दी", kn: "ಕನ್ನಡ", te: "తెలుగు", ml: "മലയാളം" };
export const isLang = (v: unknown): v is Lang => typeof v === "string" && (LANGS as readonly string[]).includes(v);

export const TXN_TYPES = [
  "INCOME",
  "EXPENSE",
  "PURCHASE",
  "SUPPLIER_PAYMENT",
  "CUSTOMER_PAYMENT",
  "CREDIT_GIVEN",
  "CREDIT_RECEIVED",
  "LOAN_RECEIVED",
  "LOAN_REPAYMENT",
  "OWNER_WITHDRAWAL",
  "OWNER_INVESTMENT",
  "EMPLOYEE_SALARY",
  "EMPLOYEE_ADVANCE",
  "REFUND",
  "TRANSFER",
  "WASTAGE",
] as const;
export type TxnType = (typeof TXN_TYPES)[number];

export const PAYMENT_MODES = ["CASH", "UPI", "BANK", "CARD", "CREDIT"] as const;
export type PaymentMode = (typeof PAYMENT_MODES)[number];

export const ACCOUNTS = [
  "CASH",
  "BANK",
  "RECEIVABLE",
  "PAYABLE",
  "EMPLOYEE_ADVANCE",
  "LOAN",
  "OWNER_EQUITY",
  "SALES",
  "SALES_RETURNS",
  "PURCHASES",
  "OPERATING_EXPENSE",
  "SALARY",
  "WASTAGE",
] as const;
export type Account = (typeof ACCOUNTS)[number];

export type PartyKind = "SUPPLIER" | "CUSTOMER" | "EMPLOYEE" | "LENDER" | "OTHER";
export type CategoryKind = "INCOME" | "STOCK" | "OPERATING";
export type Role = "OWNER" | "MANAGER" | "ACCOUNTANT" | "STAFF";
export type InputMethod = "TEXT" | "VOICE" | "IMAGE" | "DOCUMENT" | "DASHBOARD";

/**
 * How a transaction type shows up in the business's results. This is the line between "money moved" and "business earned or spent":
 *  - revenue: counts as sales
 *  - purchase: goods and ingredients bought to sell or make
 *  - operating: running costs (rent, fuel, electricity)
 *  - salary: staff pay
 *  - loss: stock thrown away
 *  - none: only moves cash or changes who owes whom. Never income, never expense.
 */
export type PnlClass = "revenue" | "purchase" | "operating" | "salary" | "loss" | "none";

export function pnlClass(type: TxnType): PnlClass {
  switch (type) {
    case "INCOME":
    case "CREDIT_GIVEN":
      return "revenue";
    case "PURCHASE":
    case "CREDIT_RECEIVED":
      return "purchase";
    case "EXPENSE":
      return "operating";
    case "EMPLOYEE_SALARY":
      return "salary";
    case "WASTAGE":
      return "loss";
    default:
      return "none";
  }
}

/** Who a type needs on the other side. */
export const PARTY_KIND_FOR: Partial<Record<TxnType, PartyKind>> = {
  SUPPLIER_PAYMENT: "SUPPLIER",
  CUSTOMER_PAYMENT: "CUSTOMER",
  CREDIT_GIVEN: "CUSTOMER",
  CREDIT_RECEIVED: "SUPPLIER",
  LOAN_RECEIVED: "LENDER",
  LOAN_REPAYMENT: "LENDER",
  EMPLOYEE_SALARY: "EMPLOYEE",
  EMPLOYEE_ADVANCE: "EMPLOYEE",
};

/** Types that cannot be saved without naming the other person. */
export const NEEDS_PARTY: readonly TxnType[] = ["SUPPLIER_PAYMENT", "CUSTOMER_PAYMENT", "CREDIT_GIVEN", "CREDIT_RECEIVED", "LOAN_RECEIVED", "LOAN_REPAYMENT", "EMPLOYEE_ADVANCE"];

export type TransferLeg = "CASH" | "BANK";
export type TxnMeta = {
  refundFrom?: "CUSTOMER" | "SUPPLIER"; // who the refund was paid to or received from
  transfer?: { from: TransferLeg; to: TransferLeg };
  // CREDIT_RECEIVED: is the goods bought on credit stock (purchase) or a running cost
  costKind?: "STOCK" | "OPERATING";
  quantity?: number;
  unit?: string;
  taxMinor?: number;
  lineItems?: { name: string; amountMinor: number; quantity?: number }[];
  merchant?: string;
};
