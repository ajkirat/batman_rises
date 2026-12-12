// What a shop has taught the app about its own words. Nothing extra is stored: it is read back from the shop's own live entries, where a
// correction (change category, "it was an expense", "it was a sale") counts three times as much as an entry nobody changed. So "puff" in a
// flower shop that flipped it once is an expense there from the next message on, while every other shop is untouched.
import { groupOfWords, itemMatchLen } from "../catalog";
import { fold, normalize } from "../text";
import { incomeFor, productOf } from "./products";
import type { Draft, Interpretation } from "./schema";

export type MemoryHit = { kind: "sale" | "expense"; slug: string };
export type PriceStat = { medianMinor: number; n: number; /** up to three amounts this shop uses for it, lowest first (for one-tap answers) */ common?: number[] };
export type ItemRow = { description: string | null; type: string; amountMinor: number; slug: string | null; corrected: boolean; at: number };
export type ItemKnowledge = { memory: Record<string, MemoryHit>; prices: Record<string, PriceStat> };

const words = (s: string) => normalize(s).split(" ").map(fold).filter(Boolean).join(" ");

/** The same key for "Veg puff", "veg puffs" typed later, and the model's wording: known things by their English name, anything else by its words. */
export function itemKey(description: string | null | undefined): string | null {
  if (!description) return null;
  const d = description.trim();
  if (!d || d.length > 60) return null;
  const p = productOf(d);
  if (p) return words(p.name);
  if (itemMatchLen(d) > 0) {
    const g = groupOfWords(d);
    if (g) return words(g.item.names.en);
  }
  return words(d) || null;
}

const isSale = (type: string) => type === "INCOME";
export const priceKey = (type: string, key: string) => `${isSale(type) ? "s" : "e"}:${key}`;

/** Fold a shop's recent live entries into per-item decisions and typical prices. */
export function learnItems(rows: ItemRow[]): ItemKnowledge {
  const votes = new Map<string, Map<string, { w: number; last: number; hit: MemoryHit }>>();
  const amounts = new Map<string, number[]>();
  for (const r of rows) {
    const key = itemKey(r.description);
    if (!key || !["INCOME", "EXPENSE", "PURCHASE"].includes(r.type)) continue;
    const pk = priceKey(r.type, key);
    amounts.set(pk, [...(amounts.get(pk) ?? []), r.amountMinor]);
    if (!r.slug) continue;
    const hit: MemoryHit = { kind: isSale(r.type) ? "sale" : "expense", slug: r.slug };
    const v = votes.get(key) ?? new Map();
    const id = `${hit.kind}:${hit.slug}`;
    const cur = v.get(id) ?? { w: 0, last: 0, hit };
    v.set(id, { w: cur.w + (r.corrected ? 3 : 1), last: Math.max(cur.last, r.at), hit });
    votes.set(key, v);
  }
  const memory: Record<string, MemoryHit> = {};
  for (const [key, v] of votes) {
    const best = [...v.values()].sort((a, b) => b.w - a.w || b.last - a.last)[0];
    if (best && best.w >= 2) memory[key] = best.hit;
  }
  const prices: Record<string, PriceStat> = {};
  for (const [k, list] of amounts) {
    if (list.length < 3) continue;
    const s = [...list].sort((a, b) => a - b);
    // the most repeated amounts first, newest first among ties (the rows arrive newest first); then whatever is most recent
    const count = new Map<string, number>();
    for (const a of list) count.set(String(a), (count.get(String(a)) ?? 0) + 1);
    const distinct = [...count.keys()].map(Number);
    const common = [...distinct].sort((x, y) => (count.get(String(y)) ?? 0) - (count.get(String(x)) ?? 0)).slice(0, 3).sort((x, y) => x - y);
    prices[k] = { medianMinor: s[Math.floor(s.length / 2)], n: s.length, common };
  }
  return { memory, prices };
}

/** Is this amount wildly off for this item? Six times either way and at least ₹50 apart, with 3+ earlier entries to go on. Null = fine. */
export function priceSurprise(type: string, description: string | null, amountMinor: number, prices: Record<string, PriceStat> | undefined): number | null {
  const key = itemKey(description);
  const st = key ? prices?.[priceKey(type, key)] : undefined;
  if (!st || st.n < 3 || st.medianMinor <= 0) return null;
  const far = amountMinor >= st.medianMinor * 6 || amountMinor * 6 <= st.medianMinor;
  return far && Math.abs(amountMinor - st.medianMinor) >= 5000 ? st.medianMinor : null;
}

const BUY = /\b(bought|buy|purchase|purchased|paid|spent|kharcha|kharida|expense)\b|खरीद|खर्च|ಖರೀದಿ|ಖರ್ಚು|కొన్న|ఖర్చు|വാങ്ങി|ചെലവ്/iu;

/** Apply what this shop has taught us to plain item entries. Saying "bought" still wins over a remembered sale; a person or a special type is never touched. */
export function applyMemory(i: Interpretation, text: string, cats: { slug: string; kind: string }[], memory: Record<string, MemoryHit> | undefined): Interpretation {
  if (i.intent !== "record" || !memory || !Object.keys(memory).length) return i;
  const bySlug = new Map(cats.map((c) => [c.slug, c.kind]));
  const buying = BUY.test(text);
  const drafts = i.drafts.map((d): Draft => {
    const key = itemKey(d.description);
    const hit = key ? memory[key] : undefined;
    if (!hit || d.party) return d;
    if (d.type !== null && !["INCOME", "EXPENSE", "PURCHASE"].includes(d.type)) return d;
    if (hit.kind === "sale") {
      if (buying) return d;
      const prod = d.description ? productOf(d.description) : null;
      const line = bySlug.get(hit.slug) === "INCOME" ? hit.slug : prod ? incomeFor(prod, new Set(bySlug.keys())) : "sales";
      return { ...d, type: "INCOME", category: line, ambiguity: null, confidence: Math.max(d.confidence, 0.85) };
    }
    // taught in words ("I buy sugar") there is no category yet: the item's broad group when the shop has it, else a plain expense
    const group = d.description ? groupOfWords(d.description)?.group : undefined;
    const slug = hit.slug || (group && bySlug.has(group) ? group : d.category && bySlug.get(d.category) !== "INCOME" ? d.category : null);
    const kind = slug ? bySlug.get(slug) : undefined;
    if (slug && (!kind || kind === "INCOME")) return d;
    return { ...d, type: kind === "STOCK" ? "PURCHASE" : "EXPENSE", category: slug, ambiguity: null, confidence: Math.max(d.confidence, 0.85) };
  });
  return { ...i, drafts };
}

export type Habit = { partyId?: string; mode?: string; n: number };
export type HabitRow = { description: string | null; paymentMode: string; partyId: string | null };

/** What a shop usually does with an item: always the same supplier, always paid by UPI. Only said when it is clearly a habit. */
export function learnHabits(rows: HabitRow[]): Record<string, Habit> {
  const by = new Map<string, HabitRow[]>();
  for (const r of rows) {
    const k = itemKey(r.description);
    if (k && r.paymentMode !== "CREDIT") by.set(k, [...(by.get(k) ?? []), r]);
  }
  const out: Record<string, Habit> = {};
  for (const [k, rs] of by) {
    const top = (vals: string[]) => {
      const c = new Map<string, number>();
      for (const v of vals) c.set(v, (c.get(v) ?? 0) + 1);
      const [v, n] = [...c.entries()].sort((a, b) => b[1] - a[1])[0] ?? [null, 0];
      return { v, n: n as number };
    };
    const m = top(rs.map((r) => r.paymentMode));
    const p = top(rs.filter((r) => r.partyId).map((r) => r.partyId!));
    const h: Habit = { n: rs.length };
    if (m.v && m.v !== "CASH" && rs.length >= 4 && m.n / rs.length >= 0.8) h.mode = m.v;
    if (p.v && p.n >= 3 && p.n / rs.length >= 0.75) h.partyId = p.v;
    if (h.mode || h.partyId) out[k] = h;
  }
  return out;
}
