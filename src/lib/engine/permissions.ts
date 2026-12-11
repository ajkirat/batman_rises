import type { Role } from "../domain";

// Who may do what. Being the owner of a WhatsApp number is not enough for every action: see needsStepUp.
export type Cap = "record" | "query.today" | "query.full" | "edit" | "reverse.own" | "reverse.any" | "owner_money" | "export" | "settings" | "members";

const MATRIX: Record<Cap, Role[]> = {
  record: ["OWNER", "MANAGER", "ACCOUNTANT", "STAFF"],
  "query.today": ["OWNER", "MANAGER", "ACCOUNTANT", "STAFF"],
  "query.full": ["OWNER", "MANAGER", "ACCOUNTANT"],
  edit: ["OWNER", "MANAGER", "ACCOUNTANT"],
  "reverse.own": ["OWNER", "MANAGER", "ACCOUNTANT", "STAFF"],
  "reverse.any": ["OWNER", "MANAGER"],
  owner_money: ["OWNER"],
  export: ["OWNER", "MANAGER", "ACCOUNTANT"],
  settings: ["OWNER", "MANAGER"],
  members: ["OWNER"],
};
export const can = (role: Role, cap: Cap): boolean => MATRIX[cap].includes(role);

/**
 * Changing or cancelling money records needs more than the phone: a PIN when the amount is large or the entry is old.
 * Small, fresh corrections stay frictionless (a shopkeeper fixing a 450 vs 500 slip should not need a PIN).
 */
export function needsStepUp(o: { amountMinor: number; ageHours: number; thresholdMinor: number }): boolean {
  return o.amountMinor >= o.thresholdMinor || o.ageHours > 24;
}

/** Queries that reveal the whole business are not for every role. STAFF see today's own numbers. */
export const QUERY_NEEDS_FULL = new Set(["owed_to_party", "owed_by_party", "receivables", "payables", "top_suppliers", "compare", "savings", "category_increase", "salary_paid", "cash_balance"]);
