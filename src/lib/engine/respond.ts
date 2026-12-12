// Turns ledger facts into messages. Wording comes from the five-language templates; every number comes from deterministic maths.
import { categoryLabel, itemLabel } from "../catalog";
import { addDays, previousPeriod, resolvePeriod, shortDate, type DateStr, type Period } from "../dates";
import type { Lang, TxnType } from "../domain";
import { formatINR, pct } from "../money";
import { MODE_LABEL, TYPE_LABEL, t, type MsgKey } from "../lang/messages";
import type { QuerySpec } from "../nlu/schema";
import {
  bestSeller, byDay, categoryChanges, contribution, insights, paidToParties, spendByCategory, summarize, vsUsualDay, type InsightKey, type Summary, type TxnRow,
} from "./analytics";
import { balances, loadParties, loadRows, type Balances } from "./ledger";
import { OVERDUE_DAYS, udhaarBook } from "./udhaar";
import { findCategory, findParty, type CatInfo, type Question, type Resolved } from "./validate";
import type { TenantDb } from "../tenant-db";

export type OutMsg = { image?: { bytes: Buffer; mime: string }; text: string; buttons?: { id: string; title: string }[]; list?: { button: string; rows: { id: string; title: string; description?: string }[] } };

const trunc = (s: string, n: number) => (Array.from(s).length > n ? Array.from(s).slice(0, n - 1).join("") + "…" : s);
export const money = formatINR;
const bullet = (s: string) => `• ${s}`;

type LineItem = { type: TxnType; categorySlug: string | null; categoryName: string | null; partyName: string | null; description: string | null; meta?: { refundFrom?: string } };
const GENERIC = new Set(["other_expense", "other_income", "goods"]);

/** "Milk", "Sales", "Supplier payment · Ramesh": what to call an entry in the person's language. */
export function labelFor(x: LineItem, lang: Lang): string {
  const typeLabel = TYPE_LABEL[x.type][lang];
  const generic = !x.categorySlug || GENERIC.has(x.categorySlug);
  const cat = x.categorySlug ? categoryLabel(x.categorySlug, x.categoryName ?? x.categorySlug, lang) : null;
  switch (x.type) {
    case "REFUND": // always from the shopkeeper's side: money you got back, or money you gave back
      if (x.meta?.refundFrom) return t(lang, x.meta.refundFrom === "SUPPLIER" ? "lbl.refund_in" : "lbl.refund_out") + (x.partyName ? ` · ${x.partyName}` : "");
      return typeLabel;
    case "INCOME":
    case "CREDIT_GIVEN": {
      // a sale of a named item shows the item with its sales line beside it: "Veg puff (Snacks sales)"
      const item = x.type === "INCOME" && x.description ? cap(itemLabel(x.description, lang)) : null;
      const base = item ? (cat && item.toLowerCase() !== cat.toLowerCase() ? `${item} (${cat})` : item) : cat ?? typeLabel;
      return base + (x.type === "CREDIT_GIVEN" && x.partyName ? ` · ${x.partyName}` : "");
    }
    case "PURCHASE":
    case "EXPENSE":
    case "CREDIT_RECEIVED": {
      // The item is what they said ("Milk"); its category is shown beside it ("Groceries") so a wrong guess is easy to spot and fix
      const item = x.description ? cap(itemLabel(x.description, lang)) : null;
      const base = item ? (cat && !generic && item.toLowerCase() !== cat.toLowerCase() ? `${item} (${cat})` : item) : cat ?? typeLabel;
      return base + (x.partyName && x.type !== "EXPENSE" ? ` · ${x.partyName}` : "");
    }
    case "EMPLOYEE_SALARY":
    case "EMPLOYEE_ADVANCE":
    case "SUPPLIER_PAYMENT":
    case "CUSTOMER_PAYMENT":
    case "LOAN_RECEIVED":
    case "LOAN_REPAYMENT":
      return typeLabel + (x.partyName ? ` · ${x.partyName}` : "");
    default:
      return x.description && x.type === "WASTAGE" ? `${typeLabel} · ${cap(x.description)}` : cat && x.type === "WASTAGE" ? `${typeLabel} · ${cat}` : typeLabel;
  }
}
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function tagFor(x: LineItem & { paymentMode: string }, lang: Lang): string | null {
  switch (x.type) {
    case "OWNER_WITHDRAWAL": case "EMPLOYEE_ADVANCE": return t(lang, "tag.not_expense");
    case "OWNER_INVESTMENT": case "TRANSFER": case "LOAN_RECEIVED": case "LOAN_REPAYMENT": return t(lang, "tag.moves");
    case "SUPPLIER_PAYMENT": return t(lang, "tag.settles");
    case "CUSTOMER_PAYMENT": return t(lang, "tag.settles_in");
    case "CREDIT_GIVEN": return t(lang, "tag.on_credit", { party: x.partyName ?? "" });
    case "CREDIT_RECEIVED": return t(lang, "tag.on_credit_pay", { party: x.partyName ?? "" });
    default: return x.paymentMode === "CREDIT" && x.partyName ? t(lang, x.type === "INCOME" ? "tag.on_credit" : "tag.on_credit_pay", { party: x.partyName }) : null;
  }
}

export const lineFor = (x: LineItem & { amountMinor: number; paymentMode: string }, lang: Lang, withTag = true): string => {
  const tag = withTag ? tagFor(x, lang) : null;
  return `${labelFor(x, lang)}: ${money(x.amountMinor)}${tag ? ` (${tag})` : ""}`;
};

/** A one-line description for confirmations: "Milk ₹500 (10 Dec)". */
export const shortLine = (x: LineItem & { amountMinor: number; date: DateStr }, lang: Lang, today: DateStr): string =>
  `${labelFor(x, lang)} ${money(x.amountMinor)}${x.date === today ? "" : ` (${shortDate(x.date)})`}`;

export const periodLabel = (p: Period | null, lang: Lang): string =>
  !p ? t(lang, "per.today") : p.key === "custom" ? t(lang, "per.custom", { from: shortDate(p.from), to: shortDate(p.to) }) : t(lang, `per.${p.key}` as MsgKey);

// ---------------------------------------------------------------------------------------------------------------------------------
// After recording

export type SavedItem = Resolved & { seq: number; categoryName: string | null };

export function renderRecorded(items: SavedItem[], dayRows: TxnRow[], o: { lang: Lang; addr: string | null; today: DateStr; showHints: boolean }): string {
  const { lang } = o;
  const addr = o.addr ? `, ${cap(o.addr)}` : "";
  const out: string[] = [];
  const spend = items.filter((i) => { const c = contribution({ type: i.type, amountMinor: i.amountMinor, meta: i.meta }); return c.purchases + c.opex + c.salary > 0; });
  const income = items.filter((i) => contribution({ type: i.type, amountMinor: i.amountMinor, meta: i.meta }).sales > 0);
  const dates = [...new Set(items.map((i) => i.date))];

  let head: string;
  if (items.length === 1) head = t(lang, "rec.one", { addr });
  else if (spend.length === items.length) head = t(lang, "rec.expenses", { n: items.length });
  else if (income.length && spend.length && items.length >= 4) head = `${t(lang, "rec.one", { addr })}\n\n${t(lang, "rec.summary")}`;
  else head = t(lang, "rec.todays");
  if (dates.length === 1 && dates[0] !== o.today) head += `\n${t(lang, "rec.on_date", { date: shortDate(dates[0]) })}`;
  out.push(head);
  out.push(items.map((i) => bullet(lineFor({ ...i, partyName: i.partyName }, lang))).join("\n"));

  const sum = (xs: SavedItem[]) => xs.reduce((s, i) => { const c = contribution({ type: i.type, amountMinor: i.amountMinor, meta: i.meta }); return s + c.purchases + c.opex + c.salary; }, 0);
  const total = sum(items);
  const totals: string[] = [];
  if (spend.length >= 2 || (income.length && spend.length)) totals.push(t(lang, "line.total_expenses", { amt: money(total) }));
  if (income.length && spend.length) {
    const sales = income.reduce((s, i) => s + contribution({ type: i.type, amountMinor: i.amountMinor, meta: i.meta }).sales, 0);
    totals.push(`${t(lang, "line.net", { amt: money(sales - total) })} (${t(lang, "line.net_caveat")})`);
  }
  if (totals.length) out.push(totals.join("\n"));

  // When the day already held other entries, show where the whole day stands.
  if (dates.length === 1) {
    const day = summarize(dayRows.filter((r) => r.date === dates[0]));
    const batchIds = new Set(items.map((i) => i.seq));
    const others = dayRows.filter((r) => r.date === dates[0] && !batchIds.has(r.seq)).length;
    if (others > 0 && (day.sales || day.totalSpend)) out.push(t(lang, "day.so_far", { day: dates[0] === o.today ? t(lang, "per.today") : shortDate(dates[0]), inc: money(day.sales), exp: money(day.totalSpend), net: money(day.net) }));
  }
  if (o.showHints) out.push(t(lang, "hint.ask"));
  return out.join("\n\n");
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Questions

const QKEY: Record<Question["kind"], MsgKey> = {
  amount: "ask.amount", payee: "ask.payee", advance_role: "ask.advance_role", type: "ask.type", party: "ask.party", refund: "ask.refund", transfer: "ask.transfer",
  withdraw: "ask.withdraw", personal: "ask.personal", direction: "ask.direction", supplier_no_due: "ask.supplier_no_due", customer_no_due: "ask.customer_no_due",
  which_party: "ask.which_party", date: "ask.date", item: "ask.item", number: "ask.number", fix: "ask.fix", what_for: "ask.what_for", type_party: "ask.type_party",
};

/** What an option is called on its button: the shop's own category name, a person's name, or a translated label. */
export const optTitle = (o: { label: MsgKey; rawLabel?: string; cat?: { slug: string; name: string } }, lang: Lang): string =>
  o.cat ? categoryLabel(o.cat.slug, o.cat.name, lang) : o.rawLabel ?? t(lang, o.label);

export function renderQuestion(q: Question, pendingId: string, lang: Lang): OutMsg {
  const params: Record<string, string | number> = { ...q.params };
  if (q.kind === "party") params.kind = (TYPE_LABEL as Record<string, Record<Lang, string>>)[String(q.params.kind)]?.[lang] ?? MODE_LABEL[String(q.params.kind)]?.[lang] ?? String(q.params.kind);
  if (typeof params.amt === "number") params.amt = money(params.amt);
  const text = t(lang, QKEY[q.kind], params);
  if (!q.options.length) return { text };
  if (q.options.length <= 3) return { text, buttons: q.options.map((o, i) => ({ id: `q:${pendingId}:${i}`, title: trunc(optTitle(o, lang), 20) })) };
  return { text, list: { button: t(lang, "btn.choose"), rows: q.options.map((o, i) => ({ id: `q:${pendingId}:${i}`, title: trunc(optTitle(o, lang), 24) })) } };
}

export const yesNoButtons = (pendingId: string, lang: Lang) => [
  { id: `y:${pendingId}`, title: t(lang, "btn.yes") },
  { id: `n:${pendingId}`, title: t(lang, "btn.no") },
];

// ---------------------------------------------------------------------------------------------------------------------------------
// Queries

export type QueryEnv = { db: TenantDb; today: DateStr; lang: Lang; categories: CatInfo[] };

const periodFor = (spec: QuerySpec, today: DateStr, fallback: Parameters<typeof resolvePeriod>[0] | null): Period | null => {
  if (spec.from && spec.to) return { from: spec.from, to: spec.to, label: "custom", key: "custom" };
  const name = spec.period ?? fallback;
  return name ? resolvePeriod(name, today) : null;
};
const spendOf = (r: TxnRow) => { const c = contribution(r); return c.purchases + c.opex + c.salary; };
const change = (from: number, to: number, lang: Lang): string => {
  const p = pct(from, to);
  return p === null ? (to > 0 ? "new" : "–") : `${p > 0 ? "+" : ""}${p}%`;
};
const rowLine = (r: TxnRow, lang: Lang) => `${shortDate(r.date)} · ${labelFor(r, lang)} · ${money(r.amountMinor)}`;

export async function runQuery(spec: QuerySpec, env: QueryEnv): Promise<OutMsg> {
  const { db, today, lang } = env;
  const cat = spec.category ? findCategory(spec.category, env.categories) : null;
  const item = spec.item ?? null; // a specific item (milk) narrows more than its category (groceries)
  const catLabel = item ? itemLabel(item, lang) : cat ? categoryLabel(cat.slug, cat.name, lang) : null;
  const min = spec.minAmount != null ? Math.round(spec.minAmount * 100) : null;
  const max = spec.maxAmount != null ? Math.round(spec.maxAmount * 100) : null;
  const text = (s: string) => ({ text: s });

  switch (spec.metric) {
    case "spend": {
      const p = periodFor(spec, today, "today")!;
      const rows = (await loadRows(db, { from: p.from, to: p.to, categorySlug: item ? null : cat?.slug ?? null, item })).filter((r) => spendOf(r) > 0);
      const per = periodLabel(p, lang);
      if (!rows.length) return text(t(lang, "q.none", { per }));
      const total = rows.reduce((s, r) => s + spendOf(r), 0);
      const head = cat ? t(lang, "q.spend_cat", { cat: catLabel!, per, amt: money(total), n: rows.length }) : t(lang, "q.spend", { per, amt: money(total), n: rows.length });
      const body = cat || spec.breakdown ? [...rows].reverse().slice(0, 12).map((r) => bullet(rowLine(r, lang))) : spendByCategory(rows).slice(0, 5).map((s) => bullet(`${categoryLabel(s.key, s.label, lang)}: ${money(s.amountMinor)}`));
      return text([head, ...(spec.breakdown || !cat ? body : [])].join("\n"));
    }
    case "income": {
      const p = periodFor(spec, today, "today")!;
      const rows = await loadRows(db, { from: p.from, to: p.to });
      const s = summarize(rows);
      const per = periodLabel(p, lang);
      if (!s.counts.sales) return text(t(lang, "q.none", { per }));
      const lines = [t(lang, "q.income", { per, amt: money(s.sales), n: s.counts.sales }), t(lang, "q.income_split", { cash: money(s.collections.cash), digital: money(s.collections.digital), credit: money(s.collections.credit) })];
      return text(lines.join("\n"));
    }
    case "summary":
    case "net": {
      const p = periodFor(spec, today, "today")!;
      const s = summarize(await loadRows(db, { from: p.from, to: p.to }));
      return text(summaryText(s, periodLabel(p, lang), lang));
    }
    case "savings": {
      const p = periodFor(spec, today, "this_month")!;
      const s = summarize(await loadRows(db, { from: p.from, to: p.to }));
      const lines = [summaryText(s, periodLabel(p, lang), lang)];
      if (s.ownerWithdrawals) lines.push(t(lang, "q.owner_took", { amt: money(s.ownerWithdrawals) }));
      lines.push(t(lang, "q.not_profit"));
      return text(lines.join("\n"));
    }
    case "cash_balance": {
      const b = await balances(db);
      return text([t(lang, "q.cash", { amt: money(b.cashMinor) }), t(lang, "q.bank", { amt: money(b.bankMinor) }), t(lang, "q.cash_tip")].join("\n"));
    }
    case "owed_to_party":
    case "owed_by_party": {
      const parties = await loadParties(db);
      const f = spec.party ? findParty(spec.party, parties) : { party: null, candidates: [] };
      if (!f.party) return text(t(lang, "q.unknown_party", { party: spec.party ?? "?" }));
      const lines: string[] = [];
      if (f.party.payableMinor > 0) lines.push(t(lang, "q.owe_them", { party: f.party.name, amt: money(f.party.payableMinor) }));
      if (f.party.receivableMinor > 0) lines.push(t(lang, "q.owe_me", { party: f.party.name, amt: money(f.party.receivableMinor) }));
      return text(lines.length ? lines.join("\n") : t(lang, "q.owe_zero", { party: f.party.name }));
    }
    case "receivables":
    case "payables": {
      const parties = await loadParties(db);
      const rec = spec.metric === "receivables";
      const list = parties.map((p) => ({ name: p.name, amt: rec ? p.receivableMinor : p.payableMinor })).filter((p) => p.amt > 0).sort((a, b) => b.amt - a.amt);
      if (!list.length) return text(t(lang, rec ? "q.nobody_owes" : "q.you_owe_none"));
      const total = list.reduce((s, p) => s + p.amt, 0);
      return text([t(lang, rec ? "q.receivables" : "q.payables", { total: money(total) }), ...list.slice(0, 10).map((p) => bullet(`${p.name}: ${money(p.amt)}`))].join("\n"));
    }
    case "top_suppliers": {
      const p = periodFor(spec, today, "this_month")!;
      const top = paidToParties(await loadRows(db, { from: p.from, to: p.to })).slice(0, spec.limit ?? 5);
      const per = periodLabel(p, lang);
      if (!top.length) return text(t(lang, "q.none", { per }));
      return text([t(lang, "q.top_suppliers", { per }), ...top.map((s, i) => `${i + 1}. ${s.label}: ${money(s.amountMinor)}`)].join("\n"));
    }
    case "top_expenses": {
      const p = periodFor(spec, today, "today")!;
      const rows = (await loadRows(db, { from: p.from, to: p.to })).filter((r) => spendOf(r) > 0).sort((a, b) => spendOf(b) - spendOf(a)).slice(0, spec.limit ?? 5);
      const per = periodLabel(p, lang);
      if (!rows.length) return text(t(lang, "q.none", { per }));
      return text([t(lang, "q.top_expenses", { per }), ...rows.map((r, i) => `${i + 1}. ${labelFor(r, lang)}: ${money(spendOf(r))}`)].join("\n"));
    }
    case "list": {
      const p = periodFor(spec, today, "this_month")!;
      const rows = (await loadRows(db, { from: p.from, to: p.to, categorySlug: item ? null : cat?.slug ?? null, item, minMinor: min, maxMinor: max })).reverse();
      const per = periodLabel(p, lang);
      if (!rows.length) return text(t(lang, "q.none", { per }));
      const shown = rows.slice(0, 15).map((r) => bullet(rowLine(r, lang)));
      return text([t(lang, "q.list", { per, n: rows.length }), ...shown, ...(rows.length > 15 ? [t(lang, "q.list_more", { n: rows.length - 15 })] : [])].join("\n"));
    }
    case "compare": {
      const p = periodFor(spec, today, "this_month")!;
      const q = previousPeriod(p, today);
      const [a, b] = [summarize(await loadRows(db, { from: p.from, to: p.to })), summarize(await loadRows(db, { from: q.from, to: q.to }))];
      const line = (k: MsgKey, now: number, before: number) => bullet(t(lang, "q.compare_line", { what: t(lang, k), now: money(now), before: money(before), change: change(before, now, lang) }));
      return text([t(lang, "q.compare_head", { a: periodLabel(p, lang), b: periodLabel(q, lang) }), line("q.what_sales", a.sales, b.sales), line("q.what_spent", a.totalSpend, b.totalSpend), line("q.what_net", a.net, b.net)].join("\n"));
    }
    case "category_increase": {
      const p = periodFor(spec, today, "this_month")!;
      const q = previousPeriod(p, today);
      const ch = categoryChanges(await loadRows(db, { from: p.from, to: p.to }), await loadRows(db, { from: q.from, to: q.to })).filter((c) => c.deltaMinor > 0 && (c.changePct === null || c.changePct >= 10));
      if (!ch.length) return text(t(lang, "q.nothing_increased"));
      return text([t(lang, "q.increased", { per: periodLabel(q, lang) }), ...ch.slice(0, 5).map((c) => bullet(`${categoryLabel(c.key, c.label, lang)}: ${money(c.nowMinor)} (${money(c.beforeMinor)} → ${change(c.beforeMinor, c.nowMinor, lang)})`))].join("\n"));
    }
    case "salary_paid": {
      const p = periodFor(spec, today, "this_month")!;
      const rows = (await loadRows(db, { from: p.from, to: p.to, types: ["EMPLOYEE_SALARY"] }));
      const per = periodLabel(p, lang);
      if (!rows.length) return text(t(lang, "q.none", { per }));
      const total = rows.reduce((s, r) => s + r.amountMinor, 0);
      const by = new Map<string, number>();
      for (const r of rows) by.set(r.partyName ?? "–", (by.get(r.partyName ?? "–") ?? 0) + r.amountMinor);
      return text([t(lang, "q.salary_paid", { per, amt: money(total) }), ...(by.size > 1 || spec.breakdown ? [...by].map(([n, a]) => bullet(`${n}: ${money(a)}`)) : [])].join("\n"));
    }
  }
}

export function summaryText(s: Summary, per: string, lang: Lang): string {
  const lines = [t(lang, "q.summary_head", { per }), bullet(t(lang, "q.sales", { amt: money(s.sales) }))];
  if (s.purchases) lines.push(bullet(t(lang, "q.purchases", { amt: money(s.purchases) })));
  if (s.opex) lines.push(bullet(t(lang, "q.opex", { amt: money(s.opex) })));
  if (s.salary) lines.push(bullet(t(lang, "q.salary", { amt: money(s.salary) })));
  if (s.wastage) lines.push(bullet(t(lang, "q.loss", { amt: money(s.wastage) })));
  lines.push(t(lang, "line.total_expenses", { amt: money(s.totalSpend) }));
  lines.push(t(lang, "q.net_est", { amt: money(s.net) }));
  if (s.counts.sales === 0 && s.totalSpend > 0) lines.push(t(lang, "q.incomplete", { per }));
  return lines.join("\n");
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Insights and scheduled summaries

export function renderInsight(i: InsightKey, lang: Lang): string {
  switch (i.kind) {
    case "increase": return t(lang, "ins.increase", { cat: i.cat, pct: i.pct, per: t(lang, "per.last_week") });
    case "no_sales_today": return t(lang, "ins.no_sales");
    case "sales_down": return t(lang, "ins.sales_down", { now: money(i.now), before: money(i.before) });
    case "unpaid_suppliers": return t(lang, "ins.unpaid_suppliers", { n: i.n, amt: money(i.amount) });
    case "unusual": return t(lang, "ins.unusual", { amt: money(i.amount), cat: i.cat, usual: money(i.usual) });
  }
}

export async function gatherInsights(db: TenantDb, today: DateStr): Promise<InsightKey[]> {
  const [last14, parties] = await Promise.all([loadRows(db, { from: addDays(today, -13), to: today }), loadParties(db)]);
  const thisWeek = last14.filter((r) => r.date >= addDays(today, -6));
  const prevWeek = last14.filter((r) => r.date < addDays(today, -6));
  return insights({ today, last14, thisWeek, prevWeek, todayRows: last14.filter((r) => r.date === today), payables: parties.map((p) => ({ name: p.name, amountMinor: p.payableMinor })) });
}

const WEEKDAYS: Record<Lang, string[]> = {
  en: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"],
  hi: ["रविवार", "सोमवार", "मंगलवार", "बुधवार", "गुरुवार", "शुक्रवार", "शनिवार"],
  kn: ["ಭಾನುವಾರ", "ಸೋಮವಾರ", "ಮಂಗಳವಾರ", "ಬುಧವಾರ", "ಗುರುವಾರ", "ಶುಕ್ರವಾರ", "ಶನಿವಾರ"],
  te: ["ఆదివారం", "సోమవారం", "మంగళవారం", "బుధవారం", "గురువారం", "శుక్రవారం", "శనివారం"],
  ml: ["ഞായർ", "തിങ്കൾ", "ചൊവ്വ", "ബുധൻ", "വ്യാഴം", "വെള്ളി", "ശനി"],
};

/** The lines that make the daily message more than numbers: how today compares with a usual day, the best seller, and money waiting on either side. At most four. */
async function dailyExtras(db: TenantDb, today: DateStr, todayRows: TxnRow[], lang: Lang): Promise<string[]> {
  const [history, parties, insightList, recs, counts] = await Promise.all([
    loadRows(db, { from: addDays(today, -56), to: today }), loadParties(db), gatherInsights(db, today),
    db.recurring.findMany({ where: { dayOfMonth: { lte: Number(today.slice(8)) }, OR: [{ lastPeriod: null }, { lastPeriod: { not: today.slice(0, 7) } }] }, take: 2 }),
    db.cashCount.findMany({ where: { at: { gte: new Date(Date.parse(`${today}T00:00:00Z`) - 7 * 86_400_000) } }, orderBy: { at: "desc" }, take: 1 }),
  ]);
  const out: string[] = [];
  // things to look at before they become a problem: a monthly payment that is due but not recorded, a cash count that came up short
  for (const rc of recs) out.push(t(lang, "nudge.rec_missing", { name: categoryLabel(rc.categorySlug, rc.categorySlug, lang), amt: formatINR(rc.amountMinor) }));
  const cc = counts[0];
  if (cc && cc.expectedMinor - cc.countedMinor >= 10_000) out.push(t(lang, "nudge.cash_short", { diff: formatINR(cc.expectedMinor - cc.countedMinor) }));
  const vs = vsUsualDay(todayRows, history, today);
  if (vs) out.push(t(lang, vs.pct > 0 ? "sum.vs_up" : "sum.vs_down", { diff: formatINR(Math.abs(vs.nowMinor - vs.usualMinor)), day: WEEKDAYS[lang][new Date(`${today}T00:00:00Z`).getUTCDay()], usual: formatINR(vs.usualMinor) }));
  const best = bestSeller(todayRows);
  if (best) out.push(t(lang, "sum.best", { name: best.name, amt: formatINR(best.amountMinor) }));
  const owed = parties.reduce((s, p) => s + Math.max(0, p.receivableMinor), 0);
  const topay = parties.reduce((s, p) => s + Math.max(0, p.payableMinor), 0);
  if (owed > 0) {
    const over = (await udhaarBook(db, today)).filter((d) => d.ageDays >= OVERDUE_DAYS).length;
    out.push(over ? t(lang, "sum.owed_over", { amt: formatINR(owed), n: over, days: OVERDUE_DAYS }) : t(lang, "sum.owed", { amt: formatINR(owed) }));
  }
  if (topay > 0) out.push(t(lang, "sum.topay", { amt: formatINR(topay) }));
  const room = Math.max(0, 5 - out.length);
  return [...out, ...insightList.slice(0, Math.min(1, room)).map((i) => renderInsight(i, lang))];
}

export async function buildSummary(db: TenantDb, kind: "DAILY" | "WEEKLY" | "MONTHLY", today: DateStr, lang: Lang): Promise<string> {
  let p: Period;
  let head: string;
  if (kind === "DAILY") { p = resolvePeriod("today", today); head = t(lang, "sum.daily", { date: shortDate(today) }); }
  else if (kind === "WEEKLY") { p = resolvePeriod("last_7_days", today); head = t(lang, "sum.weekly", { from: shortDate(p.from), to: shortDate(p.to) }); }
  else { p = resolvePeriod("last_month", today); head = t(lang, "sum.monthly", { month: shortDate(p.from).split(" ")[1] + " " + p.from.slice(0, 4) }); }
  const rows = await loadRows(db, { from: p.from, to: p.to });
  if (!rows.length) return `${head}\n${t(lang, "sum.empty")}`;
  const s = summarize(rows);
  const body = summaryText(s, periodLabel(p, lang), lang).split("\n").slice(1).join("\n");
  const extra = kind === "DAILY" ? await dailyExtras(db, today, rows, lang) : [];
  const days = byDay(rows, p.from, p.to).filter((d) => d.sales || d.spend).length;
  return [head, body, ...extra, ...(kind !== "DAILY" && days < 3 ? [t(lang, "q.few_data", { n: days })] : []), t(lang, "q.not_profit")].join("\n\n");
}

export type { Balances };
