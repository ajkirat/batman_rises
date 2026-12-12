// Financial validation. The interpreter proposes; this decides. Nothing reaches the ledger without passing through here, and anything uncertain
// becomes a question or a confirmation. Pure functions: no database, no network, fully testable.
import { CATEGORY_BY_SLUG, ITEM_BY_SLUG } from "../catalog";
import { NEEDS_PARTY, PARTY_KIND_FOR, type CategoryKind, type PartyKind, type PaymentMode, type TxnMeta, type TxnType } from "../domain";
import { addDays, diffDays, type DateStr } from "../dates";
import { rupeesToMinor } from "../money";
import { editDistance, fold, normalize } from "../text";
import type { Draft } from "../nlu/schema";
import { itemKey, priceSurprise, type Habit, type PriceStat } from "../nlu/memory";
import type { MsgKey } from "../lang/messages";

export type PartyInfo = { id: string; name: string; kind: PartyKind; aliases: string[]; receivableMinor: number; payableMinor: number };
export type CatInfo = { slug: string; name: string; kind: CategoryKind; aliases: string[] };

export type ValidationCtx = {
  today: DateStr;
  parties: PartyInfo[];
  categories: CatInfo[];
  /** Typical amount per category slug, from this business's own history */
  categoryStats: Record<string, { avgMinor: number; n: number }>;
  /** Typical price per item for this business (median of its own live entries) */
  itemPrices?: Record<string, PriceStat>;
  /** Usual supplier / way of paying per item */
  habits?: Record<string, Habit>;
  stepUpThresholdMinor: number;
  /** Rupee amounts that really appear in what the person said. null = not checked (e.g. dashboard entry) */
  grounded: Set<number> | null;
  isDuplicate?: (t: Resolved) => boolean;
};

export type Resolved = {
  type: TxnType;
  amountMinor: number;
  categorySlug: string | null;
  description: string | null;
  date: DateStr;
  time: string | null;
  paymentMode: PaymentMode;
  partyId: string | null;
  partyName: string | null;
  partyKind: PartyKind | null;
  meta: TxnMeta;
  confidence: number;
  notes: string | null;
};

export type Option = { id: string; label: MsgKey; patch: Partial<Draft>; skip?: string[]; rawLabel?: string; cat?: { slug: string; name: string } };
export type QuestionKind = "amount" | "payee" | "advance_role" | "type" | "party" | "refund" | "transfer" | "withdraw" | "personal" | "direction" | "type_party" | "what_for" | "supplier_no_due" | "customer_no_due" | "which_party" | "date" | "item" | "number" | "fix";
export type Question = { kind: QuestionKind; options: Option[]; params: Record<string, string | number> };
export type ConfirmReason = "low" | "unusual" | "future" | "old" | "duplicate" | "ungrounded" | "big" | "price" | "habit";

export type Outcome =
  | { status: "ready"; txn: Resolved }
  | { status: "confirm"; txn: Resolved; reason: ConfirmReason; params: Record<string, string | number>; onYes?: Partial<Draft>; alt?: Resolved }
  | { status: "ask"; draft: Draft; question: Question };

const opt = (id: string, label: MsgKey, patch: Partial<Draft>, skip?: string[]): Option => ({ id, label, patch, skip });

/** Amounts this shop usually pays or charges for the item, as one-tap answers. Not offered when a quantity is known (the total would be a guess). */
function amountChips(d: Draft, ctx: ValidationCtx): Option[] {
  if (d.quantity || !d.description || !ctx.itemPrices) return [];
  const k = itemKey(d.description);
  if (!k) return [];
  const sides = d.type === "INCOME" ? ["s"] : d.type ? ["e"] : ["e", "s"];
  const st = sides.map((s) => ctx.itemPrices![`${s}:${k}`]).find((x) => x?.common?.length);
  return (st?.common ?? []).map((c) => ({ ...opt(`amt${c}`, "opt.keep", { amount: c / 100 }), rawLabel: fmt(c) }));
}

const key = (s: string) => normalize(s).split(" ").map(fold).join(" ");

/** Find who a name refers to. Exact name or alias first, then a unique first-name match, then one typo on a name of 5+ letters. */
export function findParty(name: string, parties: PartyInfo[], kind?: PartyKind | null): { party: PartyInfo | null; candidates: PartyInfo[] } {
  const k = key(name);
  const pool = kind ? parties.filter((p) => p.kind === kind) : parties;
  const exact = pool.filter((p) => [p.name, ...p.aliases].some((n) => key(n) === k));
  if (exact.length === 1) return { party: exact[0], candidates: [] };
  if (exact.length > 1) return { party: null, candidates: exact };
  const first = pool.filter((p) => key(p.name).split(" ")[0] === k && !k.includes(" "));
  if (first.length === 1) return { party: first[0], candidates: [] };
  if (first.length > 1) return { party: null, candidates: first };
  const fuzzy = k.length >= 5 ? pool.filter((p) => [p.name, ...p.aliases].some((n) => editDistance(key(n), k, 1) <= 1)) : [];
  if (fuzzy.length === 1) return { party: fuzzy[0], candidates: [] };
  return { party: null, candidates: fuzzy.length > 1 ? fuzzy : [] };
}

export function findCategory(text: string | null, cats: CatInfo[]): CatInfo | null {
  if (!text) return null;
  const k = key(text.replace(/_/g, " "));
  const bySlug = cats.find((c) => c.slug === text);
  if (bySlug) return bySlug;
  const hit = cats.find((c) => key(c.name) === k || key(c.slug.replace(/_/g, " ")) === k || c.aliases.some((a) => key(a) === k));
  if (hit) return hit;
  const cat = CATEGORY_BY_SLUG.get(text);
  if (cat) return { slug: cat.slug, name: cat.names.en, kind: cat.kind, aliases: [] };
  // An item named where a category was expected ("milk"): its category is the group it belongs to
  const item = ITEM_BY_SLUG.get(text);
  const group = item ? CATEGORY_BY_SLUG.get(item.group) : null;
  return group ? { slug: group.slug, name: group.names.en, kind: group.kind, aliases: [] } : null;
}

/** Same rule everywhere: what was bought decides whether it is stock or a running cost. */
export function normalizeType(type: TxnType, kind: CategoryKind | null): TxnType {
  if (type === "EXPENSE" && kind === "STOCK") return "PURCHASE";
  if (type === "PURCHASE" && kind === "OPERATING") return "EXPENSE";
  return type;
}

const MAX_SANE_RUPEES = 10_000_000; // one crore
const OLD_DAYS = 90;

export function validateDraft(input: Draft, ctx: ValidationCtx, skip: string[] = []): Outcome {
  const d: Draft = { ...input };
  const skipped = new Set(skip);
  const what = d.description ?? d.category ?? d.party ?? "";

  // 1. Never assume an amount.
  if (d.amount === null || !Number.isFinite(d.amount) || d.amount <= 0) return ask(d, { kind: "amount", options: amountChips(d, ctx), params: { what: what || "this" } });
  const amountMinor = rupeesToMinor(d.amount);
  if (d.amount > MAX_SANE_RUPEES) return ask(d, { kind: "amount", options: [], params: { what: what || "this" } });
  const amt = fmt(amountMinor);
  if (d.ambiguity === "number" && d.amount && !d.quantity) {
    // "30 veg puff": thirty rupees, or thirty pieces? Say what was understood and let them change it
    return ask(d, {
      kind: "number",
      options: [opt("amt", "opt.n_amount", { ambiguity: null }), opt("qty", "opt.n_qty", { quantity: d.amount, amount: null, ambiguity: null })],
      params: { n: d.amount, what: d.description ?? what },
    });
  }

  // 2. Who is the other person?
  let party: PartyInfo | null = null;
  if (d.party) {
    const f = findParty(d.party, ctx.parties, d.partyKind ?? (d.type ? PARTY_KIND_FOR[d.type] ?? null : null));
    const any = f.party ?? (f.candidates.length ? null : findParty(d.party, ctx.parties).party);
    party = f.party ?? any;
    if (!party && f.candidates.length > 1 && !skipped.has("which_party")) {
      return ask(d, {
        kind: "which_party",
        options: f.candidates.slice(0, 8).map((c) => ({ ...opt(c.id, "opt.keep", { party: c.name, partyKind: c.kind }, ["which_party"]), rawLabel: `${c.name} (${c.kind.toLowerCase()})` })),
        params: { name: d.party },
      });
    }
    if (party && !d.partyKind) d.partyKind = party.kind;
  }

  // 3. Settle what kind of record this is, or ask.
  if (!d.type) {
    if (d.ambiguity === "payee_role" && d.party) {
      return ask(d, {
        kind: "payee",
        options: [
          opt("supplier", "opt.supplier_payment", { type: "SUPPLIER_PAYMENT", partyKind: "SUPPLIER", ambiguity: null }),
          opt("advance", "opt.employee_advance", { type: "EMPLOYEE_ADVANCE", partyKind: "EMPLOYEE", ambiguity: null }),
          opt("salary", "opt.salary", { type: "EMPLOYEE_SALARY", partyKind: "EMPLOYEE", ambiguity: null }),
          opt("other", "opt.other_expense", { type: "EXPENSE", ambiguity: null }),
        ],
        params: { party: d.party, amt },
      });
    }
    if (d.ambiguity === "item" && !d.party) {
      // a word we do not know: ask plainly whether the shop sells it or buys it
      const incomeCat = d.category && CATEGORY_BY_SLUG.get(d.category)?.kind === "INCOME" ? d.category : null;
      return ask(d, {
        kind: "item",
        options: [
          opt("sell", "opt.i_sell", { type: "INCOME", category: incomeCat ?? "sales", ambiguity: null, confidence: 0.95 }),
          opt("buy", "opt.i_buy", { type: "EXPENSE", category: incomeCat ? null : d.category, ambiguity: null, confidence: 0.95 }),
        ],
        params: { amt, what: d.description ?? what },
      });
    }
    if (d.ambiguity === "direction") {
      return ask(d, {
        kind: "direction",
        options: [opt("given", "opt.credit_given", { type: "CREDIT_GIVEN", partyKind: "CUSTOMER", paymentMode: "CREDIT", ambiguity: null }), opt("taken", "opt.credit_taken", { type: "CREDIT_RECEIVED", partyKind: "SUPPLIER", paymentMode: "CREDIT", ambiguity: null })],
        params: { amt, party: d.party ?? "" },
      });
    }
    if (d.party) {
      // Someone is named but not what happened: offer what can happen with a person, not "sale / expense"
      return ask(d, {
        kind: "type_party",
        options: [
          opt("gave", "opt.credit_given", { type: "CREDIT_GIVEN", partyKind: "CUSTOMER", paymentMode: "CREDIT", category: "sales", ambiguity: null }),
          opt("got", "opt.payment_in", { type: "CUSTOMER_PAYMENT", partyKind: "CUSTOMER", ambiguity: null }),
          opt("paid", "opt.supplier_payment", { type: "SUPPLIER_PAYMENT", partyKind: "SUPPLIER", ambiguity: null }),
          opt("took", "opt.credit_taken", { type: "CREDIT_RECEIVED", partyKind: "SUPPLIER", paymentMode: "CREDIT", ambiguity: null }),
        ],
        params: { party: d.party, amt },
      });
    }
    return ask(d, {
      kind: "type",
      options: [
        opt("sale", "opt.sale", { type: "INCOME", category: d.category && CATEGORY_BY_SLUG.get(d.category)?.kind === "INCOME" ? d.category : "sales", ambiguity: null }),
        opt("expense", "opt.expense", { type: "EXPENSE", ambiguity: null }),
        opt("purchase", "opt.purchase", { type: "PURCHASE", ambiguity: null }),
        opt("owner", "opt.owner_took", { type: "OWNER_WITHDRAWAL", ambiguity: null }),
      ],
      params: { amt, what: what ? ` (${what})` : "" },
    });
  }

  if (d.ambiguity === "personal") {
    return ask(d, { kind: "personal", options: [opt("biz", "opt.business", { ambiguity: null, confidence: 0.95 }), opt("own", "opt.personal", { type: "OWNER_WITHDRAWAL", category: null, ambiguity: null, confidence: 0.95 })], params: { amt, what: d.description ?? d.category?.replace(/_/g, " ") ?? "this" } });
  }
  if (d.type === "OWNER_WITHDRAWAL" && d.ambiguity === "type") {
    return ask(d, { kind: "withdraw", options: [opt("own", "opt.owner_took", { ambiguity: null, confidence: 0.95 }), opt("b2c", "opt.bank_to_cash", { type: "TRANSFER", transfer: { from: "BANK", to: "CASH" }, ambiguity: null })], params: { amt } });
  }
  if (d.type === "EMPLOYEE_ADVANCE" && d.ambiguity === "payee_role") {
    return ask(d, {
      kind: "advance_role",
      options: [
        opt("emp", "opt.employee", { partyKind: "EMPLOYEE", ambiguity: null }),
        opt("sup", "opt.supplier", { type: "SUPPLIER_PAYMENT", partyKind: "SUPPLIER", ambiguity: null }, ["no_due"]),
      ],
      params: { party: d.party ?? "", amt },
    });
  }
  if (d.type === "REFUND" && !d.refundFrom) {
    return ask(d, { kind: "refund", options: [opt("cust", "opt.refund_customer", { refundFrom: "CUSTOMER", ambiguity: null }), opt("sup", "opt.refund_supplier", { refundFrom: "SUPPLIER", ambiguity: null })], params: { amt } });
  }
  if (d.type === "TRANSFER" && (!d.transfer || d.transfer.from === d.transfer.to)) {
    return ask(d, { kind: "transfer", options: [opt("c2b", "opt.cash_to_bank", { transfer: { from: "CASH", to: "BANK" } }), opt("b2c", "opt.bank_to_cash", { transfer: { from: "BANK", to: "CASH" } })], params: { amt } });
  }

  // 4. Category decides stock vs running cost.
  const cat = findCategory(d.category, ctx.categories);
  let type = d.type;
  type = normalizeType(type, cat?.kind ?? null);
  let categorySlug = cat?.slug ?? null;
  if ((type === "INCOME" || type === "CREDIT_GIVEN") && cat && cat.kind !== "INCOME") categorySlug = "sales";
  if (!categorySlug) categorySlug = type === "INCOME" || type === "CREDIT_GIVEN" ? "sales" : type === "PURCHASE" || type === "CREDIT_RECEIVED" ? "goods" : type === "EXPENSE" ? "other_expense" : null;
  // An expense with no hint at all of what it was for: ask, offering this shop's own categories (most used first)
  if ((type === "EXPENSE" || type === "PURCHASE") && !cat && !d.description && !d.category && !d.party && !skipped.has("what_for")) {
    const pool = ctx.categories.filter((c) => c.kind === "STOCK" || c.kind === "OPERATING").sort((a, b) => (ctx.categoryStats[b.slug]?.n ?? 0) - (ctx.categoryStats[a.slug]?.n ?? 0)).slice(0, 8);
    return ask({ ...d, type }, { kind: "what_for", options: [...pool.map((c) => ({ ...opt(c.slug, "opt.keep", { category: c.slug, ambiguity: null }), cat: { slug: c.slug, name: c.name } })), opt("other_exp", "opt.other_expense", {}, ["what_for"])], params: { amt } });
  }
  const description = d.description ?? (cat ? null : d.category && !CATEGORY_BY_SLUG.has(d.category) ? d.category : null);

  // 5. The people a type needs.
  let paymentMode: PaymentMode = d.paymentMode ?? "CASH";
  if (type === "CREDIT_GIVEN" || type === "CREDIT_RECEIVED") paymentMode = "CREDIT";
  // Known people are offered as taps; a new name can still be typed.
  const partyChoices = (): Option[] => {
    const want: PartyKind | null = PARTY_KIND_FOR[type] ?? (type === "INCOME" || type === "CREDIT_GIVEN" ? "CUSTOMER" : "SUPPLIER");
    const pool = ctx.parties.filter((p) => !want || p.kind === want).slice(0, 8);
    return pool.length ? [...pool.map((p) => ({ ...opt(p.id, "opt.keep", { party: p.name, partyKind: p.kind }), rawLabel: p.name })), opt("other", "opt.someone_else", {})] : [];
  };
  if (NEEDS_PARTY.includes(type) && !d.party) return ask({ ...d, type }, { kind: "party", options: partyChoices(), params: { amt, kind: type } });
  if (paymentMode === "CREDIT" && !d.party) return ask({ ...d, type }, { kind: "party", options: partyChoices(), params: { amt, kind: "CREDIT" } });
  // Credit and on-credit entries are only for someone we can name; a plain unpaid sale/purchase needs the same.

  // 6. Settling a due only makes sense when there is one.
  if (type === "SUPPLIER_PAYMENT" && !skipped.has("no_due") && (party?.payableMinor ?? 0) < amountMinor) {
    return ask({ ...d, type }, {
      kind: "supplier_no_due",
      options: [opt("buy", "opt.bought_paid", { type: "PURCHASE", paymentMode: d.paymentMode ?? "CASH" }), opt("adv", "opt.advance_payment", {}, ["no_due"])],
      params: { party: d.party ?? "", amt: fmt(Math.min(amountMinor, party?.payableMinor ?? amountMinor)) },
    });
  }
  if (type === "CUSTOMER_PAYMENT" && !skipped.has("no_due") && (party?.receivableMinor ?? 0) < amountMinor) {
    return ask({ ...d, type }, {
      kind: "customer_no_due",
      options: [opt("sale", "opt.new_sale", { type: "INCOME", category: "sales" }), opt("pay", "opt.payment_in", {}, ["no_due"])],
      params: { party: d.party ?? "", amt: fmt(amountMinor) },
    });
  }

  // 7. Dates.
  let date = d.date ?? ctx.today;
  const resolved: Resolved = {
    type, amountMinor, categorySlug, description, date, time: d.time, paymentMode,
    partyId: party?.id ?? null, partyName: party?.name ?? d.party, partyKind: d.partyKind ?? (party?.kind ?? PARTY_KIND_FOR[type] ?? null),
    meta: {
      ...(d.refundFrom ? { refundFrom: d.refundFrom } : {}),
      ...(d.transfer ? { transfer: d.transfer } : {}),
      ...(type === "CREDIT_RECEIVED" ? { costKind: d.costKind ?? (cat?.kind === "OPERATING" ? "OPERATING" : "STOCK") } : {}),
      ...(d.quantity ? { quantity: d.quantity } : {}),
      ...(d.unit ? { unit: d.unit } : {}),
    },
    confidence: d.confidence, notes: d.notes,
  };
  if (date > ctx.today && !skipped.has("future")) return { status: "confirm", txn: { ...resolved, date: ctx.today }, reason: "future", params: { date }, onYes: { date: ctx.today } };
  if (diffDays(date, ctx.today) > OLD_DAYS && !skipped.has("old")) return { status: "confirm", txn: resolved, reason: "old", params: { date } };
  if (date > addDays(ctx.today, 0)) date = ctx.today;

  // 8. Anything we are not sure of gets a yes/no.
  if (d.confidence < 0.75 && !skipped.has("low")) return { status: "confirm", txn: resolved, reason: "low", params: {} };
  if (ctx.grounded && !ctx.grounded.has(d.amount) && !skipped.has("ungrounded")) return { status: "confirm", txn: resolved, reason: "ungrounded", params: { amt } };
  const st = categorySlug ? ctx.categoryStats[categorySlug] : undefined;
  if (st && st.n >= 5 && amountMinor > st.avgMinor * 5 && amountMinor >= 100_000 && !skipped.has("unusual")) return { status: "confirm", txn: resolved, reason: "unusual", params: { amt, cat: categorySlug ?? "" } };
  const usual = d.quantity ? null : priceSurprise(type, description, amountMinor, ctx.itemPrices);
  if (usual !== null && !skipped.has("price")) return { status: "confirm", txn: resolved, reason: "price", params: { amt, usual: fmt(usual), item: description ?? "" } };
  if ((type === "EXPENSE" || type === "PURCHASE") && !d.party && !d.paymentMode && !skipped.has("habit")) {
    const h = ctx.habits?.[itemKey(description) ?? ""];
    const hp = h?.partyId ? ctx.parties.find((p) => p.id === h.partyId) : null;
    if (h && (hp || h.mode)) {
      const mode = (h.mode as PaymentMode | undefined) ?? paymentMode;
      const withHabit: Resolved = { ...resolved, paymentMode: mode, ...(hp ? { partyId: hp.id, partyName: hp.name, partyKind: hp.kind } : {}) };
      const usual = [hp?.name, h.mode ? h.mode.toLowerCase() : null].filter(Boolean).join(", ");
      return { status: "confirm", txn: withHabit, reason: "habit", params: { usual }, alt: resolved };
    }
  }
  if ((amountMinor >= 10_000_000 || (type === "OWNER_WITHDRAWAL" && amountMinor >= ctx.stepUpThresholdMinor)) && !skipped.has("big")) return { status: "confirm", txn: resolved, reason: "big", params: {} };
  if (ctx.isDuplicate?.(resolved) && !skipped.has("duplicate")) return { status: "confirm", txn: resolved, reason: "duplicate", params: {} };

  return { status: "ready", txn: resolved };
}

const fmt = (minor: number) => `₹${(minor / 100).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
const ask = (draft: Draft, question: Question): Outcome => ({ status: "ask", draft, question });
