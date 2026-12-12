// The one contract between "understanding a message" and "doing something with it".
// The LLM and the rule parser both produce an Interpretation; nothing downstream knows or cares which one it came from.
import { z } from "zod";
import { LANGS, PAYMENT_MODES, TXN_TYPES } from "../domain";
import { PERIOD_NAMES } from "../dates";

const nul = <T extends z.ZodTypeAny>(t: T) => t.nullish().transform((v) => v ?? null);

export const DraftSchema = z.object({
  type: nul(z.enum(TXN_TYPES)),
  // Rupees as said by the person. Converted to paise only after validation.
  amount: nul(z.number().finite().positive()),
  // A category slug when sure, otherwise the words used for it
  category: nul(z.string().max(80)),
  description: nul(z.string().max(200)),
  date: nul(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)),
  time: nul(z.string().regex(/^\d{2}:\d{2}$/)),
  paymentMode: nul(z.enum(PAYMENT_MODES)),
  party: nul(z.string().max(80)),
  partyKind: nul(z.enum(["SUPPLIER", "CUSTOMER", "EMPLOYEE", "LENDER", "OTHER"])),
  quantity: nul(z.number().positive()),
  unit: nul(z.string().max(20)),
  refundFrom: nul(z.enum(["CUSTOMER", "SUPPLIER"])),
  transfer: nul(z.object({ from: z.enum(["CASH", "BANK"]), to: z.enum(["CASH", "BANK"]) })),
  costKind: nul(z.enum(["STOCK", "OPERATING"])),
  notes: nul(z.string().max(200)),
  confidence: z.number().min(0).max(1).default(0.8),
  // What the reader could not settle by itself
  ambiguity: nul(z.enum(["payee_role", "type", "amount", "direction", "party", "personal", "item", "number"])),
});
export type Draft = z.infer<typeof DraftSchema>;

export const METRICS = [
  "summary", // income, spend and net for a period
  "spend",
  "income",
  "net",
  "cash_balance",
  "owed_to_party", // how much do I owe Ramesh
  "owed_by_party", // how much does Suresh owe me
  "receivables", // who has not paid me
  "payables", // who do I owe
  "top_suppliers",
  "top_expenses",
  "list",
  "compare",
  "salary_paid",
  "savings",
  "category_increase",
] as const;
export type Metric = (typeof METRICS)[number];

export const QuerySchema = z.object({
  metric: z.enum(METRICS),
  period: nul(z.enum(PERIOD_NAMES)),
  from: nul(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)),
  to: nul(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)),
  category: nul(z.string().max(80)), // a broad category (groceries, supplies, fuel...)
  item: nul(z.string().max(80)), // a specific item the person named (milk, cups); use this OR category, not both
  party: nul(z.string().max(80)),
  minAmount: nul(z.number().nonnegative()),
  maxAmount: nul(z.number().nonnegative()),
  breakdown: z.boolean().default(false),
  limit: nul(z.number().int().min(1).max(50)),
});
export type QuerySpec = z.infer<typeof QuerySchema>;

/** How a person points at an existing record: "yesterday's milk expense of 500". Matched deterministically against the books. */
export const TargetSchema = z.object({
  which: nul(z.enum(["last"])),
  category: nul(z.string().max(80)),
  item: nul(z.string().max(80)),
  party: nul(z.string().max(80)),
  date: nul(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)),
  amount: nul(z.number().positive()),
  type: nul(z.enum(TXN_TYPES)),
});
export type Target = z.infer<typeof TargetSchema>;

export const INTENTS = ["record", "query", "edit", "undo", "yes", "no", "greeting", "help", "dashboard", "set_language", "add_category", "set_pin", "export", "cash_count", "unknown"] as const;

export const InterpretationSchema = z.object({
  intent: z.enum(INTENTS),
  language: nul(z.enum(LANGS)),
  drafts: z.array(DraftSchema).max(25).default([]),
  query: nul(QuerySchema),
  edit: nul(
    z.object({
      target: TargetSchema,
      change: z.object({ amount: nul(z.number().positive()), category: nul(z.string()), party: nul(z.string()), date: nul(z.string().regex(/^\d{4}-\d{2}-\d{2}$/)), description: nul(z.string()) }),
    }),
  ),
  undo: nul(z.object({ target: TargetSchema })),
  setLanguage: nul(z.enum(["auto", ...LANGS])),
  cashCount: nul(z.number().nonnegative()),
  addCategory: nul(z.object({ name: z.string().min(1).max(60), kind: z.enum(["INCOME", "STOCK", "OPERATING"]).default("OPERATING"), parent: nul(z.string()) })),
  source: z.enum(["llm", "rules"]).default("rules"),
});
export type Interpretation = z.infer<typeof InterpretationSchema>;

export const emptyInterpretation = (intent: Interpretation["intent"], source: Interpretation["source"] = "rules"): Interpretation => ({
  intent,
  language: null,
  drafts: [],
  query: null,
  edit: null,
  undo: null,
  setLanguage: null,
  cashCount: null,
  addCategory: null,
  source,
});

export const blankDraft = (): Draft => ({
  type: null, amount: null, category: null, description: null, date: null, time: null, paymentMode: null, party: null, partyKind: null,
  quantity: null, unit: null, refundFrom: null, transfer: null, costKind: null, notes: null, confidence: 0.8, ambiguity: null,
});

/** What the interpreter is told about this business, so it can match spoken names and categories. Never contains other businesses' data. */
export type NluContext = {
  today: string;
  businessType: string;
  parties: { name: string; kind: "SUPPLIER" | "CUSTOMER" | "EMPLOYEE" | "LENDER" | "OTHER"; aliases: string[] }[];
  categories: { slug: string; name: string; kind: "INCOME" | "STOCK" | "OPERATING"; aliases: string[] }[];
  /** What this shop has taught us about its own item words (see nlu/memory.ts) */
  memory?: Record<string, { kind: "sale" | "expense"; slug: string }>;
};
