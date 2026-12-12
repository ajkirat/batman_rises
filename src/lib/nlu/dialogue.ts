import { findAmounts } from "../money";
import { findPeriod } from "../lang/cues";
import { normalize } from "../text";
import type { QuerySpec } from "./schema";

// How people talk to someone who is keeping their books: "no, 350", "again", "milk same", "and yesterday?". Each reader looks at one short
// message and says what it asks for; the engine decides whether there is anything for it to refer to (the entry just made, the question just asked).

export type Correction = { undo: true } | { amount: number } | { item: string };

const LEAD = /^(no|nope|nahi|nahin|sorry|oops|actually|i meant|meant|it was|it is|it's|make it|should be|change it to|change to)\b[\s,.:-]*/i;
const MONEY_NOISE = /rs\.?|rupees?|rupaye|₹|only|ka|ke|ki/gi;

/** "no, 350", "I meant sugar", "350 not 300", "oops": a fix to the entry just made, said the way a person would say it. */
export function readCorrection(text: string): Correction | null {
  const t = text.trim();
  if (!t || t.split(/\s+/).length > 6) return null;
  if (/^(oops|wrong|galat|galti|mistake|wrong entry|that was wrong|that is wrong)\W*$/i.test(t)) return { undo: true };
  const nn = t.match(/^(?:₹\s*)?(\d[\d,]*(?:\.\d+)?)\s*(?:not|nahi|nahin|instead of)\s*(?:₹\s*)?\d[\d,]*(?:\.\d+)?\W*$/i);
  if (nn) return { amount: Number(nn[1].replace(/,/g, "")) };
  const m = t.match(LEAD);
  if (!m) return null;
  const rest = t.slice(m[0].length).trim().replace(/[?.!]+$/, "").trim();
  if (!rest) return null;
  const found = findAmounts(rest);
  if (found.length === 1) return /\p{L}/u.test(rest.replace(found[0].text, "").replace(MONEY_NOISE, "")) ? null : { amount: found[0].rupees };
  if (/\d/.test(rest)) return null;
  const item = rest.replace(/^not\s+\S+[\s,]+/i, "").trim();
  return item && item.split(" ").length <= 3 && /^[\p{L}\p{M} ]+$/u.test(item) ? { item } : null;
}

export type Repeat = { kind: "last" } | { kind: "item"; item: string };

const AGAIN = "again|same again|same|same thing|repeat|repeat that|one more|another one|another|once more|ek aur|phir se|wahi|wohi|same as before";

/** "again", "one more", "milk again", "same milk": do that entry once more, dated today. */
export function readRepeat(text: string): Repeat | null {
  const t = normalize(text).replace(/[?.!]+$/, "").trim();
  if (!t || t.split(" ").length > 5 || /\d/.test(t) || /\bas\b/.test(t)) return null;
  if (new RegExp(`^(${AGAIN})$`).test(t)) return { kind: "last" };
  const a = t.match(new RegExp(`^(.+?) (again|same|once more|ek aur|phir se)$`)) ?? t.match(new RegExp(`^(?:again|same|another|one more|ek aur) (.+)$`));
  return a && a[1].split(" ").length <= 3 && !new RegExp(`^(${AGAIN})$`).test(a[1]) ? { kind: "item", item: a[1] } : null;
}

/** "sugar 100 same": the same way as the entry before (same person, same way of paying). Returns the message without the word, or null. */
export function stripSameWay(text: string): string | null {
  const m = text.match(/^(.*\d.*?)[\s,]+(same way|same supplier|same person|same|wahi|aise hi)\W*$/i);
  return m ? m[1].trim() : null;
}

const PHRASE: Partial<Record<QuerySpec["metric"], string>> = { spend: "did I spend", income: "did I earn", summary: "summary", top_expenses: "top expenses", salary_paid: "salary paid" };
const METRIC_WORD: [RegExp, QuerySpec["metric"]][] = [[/^(sales|income|earning|earnings|kamai|bikri)$/, "income"], [/^(spending|expenses?|kharcha|kharch)$/, "spend"]];

/** "and yesterday?", "what about milk?", "and sales?": the question just asked, with one thing changed. `ask` reads a full question into a spec. */
export function readQueryFollowUp(text: string, last: QuerySpec, ask: (q: string) => QuerySpec | null): QuerySpec | null {
  const t = normalize(text).replace(/[?.!]+$/, "").trim();
  const lead = t.match(/^(and what about|and how about|what about|how about|and|aur|also|phir|then)\s+/);
  if (!lead && !/\?\s*$/.test(text.trim())) return null;
  const rest = lead ? t.slice(lead[0].length).trim() : t;
  if (!rest || rest.split(" ").length > 4) return null;
  const mw = METRIC_WORD.find(([re]) => re.test(rest));
  if (mw) return { ...last, metric: mw[1] };
  const period = findPeriod(rest);
  const asked = ask(`how much ${PHRASE[last.metric] ?? "did I spend"} ${rest}?`);
  const hasThing = !!(asked && (asked.item || asked.category || asked.party));
  if (!period && !hasThing) return null;
  return {
    ...last,
    ...(period ? { period, from: null, to: null } : {}),
    ...(hasThing ? { item: asked!.item, category: asked!.category, party: asked!.party } : {}),
  };
}

const UNITS = "units?|pcs|pc|pieces?|nos|numbers?|kgs?|kilos?|gm|grams?|g|litres?|liters?|ltr|l|dozens?|packets?|plates?|cups?|boxes|box|bottles?";

/** "90 units", "2 kg": how many, said after an entry was made. */
export function readQuantityOnly(text: string): { quantity: number; unit: string } | null {
  const m = text.trim().match(new RegExp(`^(\\d+(?:\\.\\d+)?)\\s*(${UNITS})\\W*$`, "i"));
  return m && Number(m[1]) > 0 ? { quantity: Number(m[1]), unit: m[2].toLowerCase() } : null;
}

export type BulkFix = { item: string; period: "today" | "yesterday" | "this_week" | "last_week" | "this_month" | null; set: { category: string } | { mode: "CASH" | "UPI" | "CARD" | "BANK" } };

const PERIOD_WORDS: [RegExp, NonNullable<BulkFix["period"]>][] = [[/\btoday\b/, "today"], [/\byesterday\b/, "yesterday"], [/\bthis week\b/, "this_week"], [/\blast week\b/, "last_week"], [/\bthis month\b/, "this_month"]];

/** "move all milk to supplies", "mark all milk from yesterday as upi": one fix for many entries, said in plain words. Needs the word "all". */
export function readBulkFix(text: string): BulkFix | null {
  let t = normalize(text).replace(/[?.!]+$/, "").trim();
  if (!/\ball\b/.test(t) || t.split(" ").length > 14) return null;
  let period: BulkFix["period"] = null;
  for (const [re, p] of PERIOD_WORDS) if (re.test(t)) { period = p; t = t.replace(re, " ").replace(/\b(of|from|on|for)\s*(?=\b(to|as|into)\b|$)/, " ").replace(/\s+/g, " ").trim(); break; }
  const mode = t.match(/^(?:mark|set|make|change|put)\s+all\s+(.+?)(?:\s+(?:entries|expenses|payments))?\s+(?:from\s+|of\s+)?(?:as|to|was)\s+(upi|cash|card|bank)$/);
  if (mode) return { item: mode[1].replace(/^the\s+/, "").trim(), period, set: { mode: mode[2].toUpperCase() as "UPI" } };
  const cat = t.match(/^(?:move|change|put|shift|set|make)\s+all\s+(.+?)(?:\s+(?:entries|expenses|items))?\s+(?:to|as|into|under)\s+(.+)$/);
  if (cat && !/^(upi|cash|card|bank)$/.test(cat[2])) return { item: cat[1].replace(/^the\s+/, "").trim(), period, set: { category: cat[2].trim() } };
  return null;
}

export type Forecast = { nowMinor: number; dueMinor: number; perDayIn: number; perDayOut: number; daysLeft: number; endMinor: number; basedOnDays: number };

/**
 * Money at the end of the month if the last two weeks carry on, after the monthly payments still to come. An estimate: said only with a week or
 * more of entries, and the pace is averaged over the days since the first entry in the window.
 */
export function cashForecast(o: { nowMinor: number; dueMinor: number; rows: { date: string; sales: number; spend: number }[]; today: string; daysLeft: number }): Forecast | null {
  const days = new Set(o.rows.filter((r) => r.sales || r.spend).map((r) => r.date));
  if (days.size < 7) return null;
  const first = [...days].sort()[0];
  const window = Math.max(7, Math.min(14, diffDaysSimple(first, o.today) + 1));
  const sales = o.rows.reduce((s, r) => s + r.sales, 0);
  const spend = o.rows.reduce((s, r) => s + r.spend, 0);
  const perDayIn = Math.round(sales / window), perDayOut = Math.round(spend / window);
  return { nowMinor: o.nowMinor, dueMinor: o.dueMinor, perDayIn, perDayOut, daysLeft: o.daysLeft, endMinor: o.nowMinor + (perDayIn - perDayOut) * o.daysLeft - o.dueMinor, basedOnDays: window };
}
const diffDaysSimple = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
