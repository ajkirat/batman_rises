import "server-only";
import { findAmounts } from "../money";
import { interpretWithLlm, llmEnabled } from "./llm";
import { interpretByRules } from "./rules";
import { classifyItems } from "./classify";
import { groupOfWords } from "../catalog";
import { applyProducts, productOf } from "./products";
import { applyMemory } from "./memory";
import { type Interpretation, type NluContext } from "./schema";

/** Intents the rule parser settles by itself; the LLM is never needed (or trusted) for these. */
const RULE_ONLY = new Set(["yes", "no", "greeting", "help", "dashboard", "export", "set_pin", "set_language", "add_category", "cash_count", "undo", "edit"]);

/**
 * A rule reading is "clean" when every transaction has a type and an amount, nothing is flagged ambiguous, confidence is high, and the amounts
 * it found are exactly the amounts in the message. Clean messages skip the LLM: faster, free, and fully deterministic.
 */
export function isClean(i: Interpretation, text: string): boolean {
  if (i.intent === "query") return !!i.query;
  if (i.intent !== "record" || !i.drafts.length) return false;
  const said = new Set(findAmounts(text).map((a) => a.rupees));
  const got = new Set(i.drafts.map((d) => d.amount));
  const sameAmounts = [...said].every((a) => got.has(a)) || i.drafts.every((d) => d.quantity !== null);
  return sameAmounts && i.drafts.every((d) => d.type !== null && d.amount !== null && !d.ambiguity && d.confidence >= 0.8);
}

/** "ginger 40": a word and an amount and nothing else, and nothing built in or learned about it. */
const isBareItem = (d: Interpretation["drafts"][number]) => d.type === null && d.amount !== null && (!d.ambiguity || d.ambiguity === "type") && !d.party && !d.category && !!d.description;

/** Unknown item words: the model decides when it is sure; otherwise the shopkeeper is asked whether they sell it or buy it. */
async function defaultToExpense(i: Interpretation, ctx: NluContext): Promise<Interpretation> {
  if (i.intent !== "record") return i;
  const bare = i.drafts.filter(isBareItem);
  if (!bare.length) return i;
  const picks = await classifyItems(bare.map((d) => d.description!), ctx);
  return {
    ...i,
    drafts: i.drafts.map((d) => {
      if (!isBareItem(d)) return d;
      const pick = picks[d.description!];
      // not sure what it is: say so and ask the shopkeeper, plainly, instead of guessing a side
      if (!pick || !pick.sure) return { ...d, type: null, category: null, ambiguity: "item", confidence: Math.max(d.confidence, 0.8) };
      if (pick.sale) return { ...d, type: "INCOME", category: pick.slug ?? "sales", ambiguity: null, confidence: Math.max(d.confidence, 0.8) };
      const slug = pick.slug ?? null;
      const kind = slug ? ctx.categories.find((c) => c.slug === slug)?.kind : null;
      return { ...d, type: kind === "STOCK" ? "PURCHASE" : "EXPENSE", category: slug, ambiguity: null, confidence: Math.max(d.confidence, 0.8) };
    }),
  };
}

/** Keep item and category apart: a known item word is named in English and gets its broad group when the model left it blank. */
function canonicalize(i: Interpretation): Interpretation {
  const drafts = i.drafts.map((d) => {
    // "veg puff" is a puff, not vegetables: things the shop sells keep their own name
    const hit = d.description && !productOf(d.description) ? groupOfWords(d.description) : null;
    if (!hit) return d;
    return { ...d, description: hit.item.names.en, category: d.category ?? hit.group };
  });
  let query = i.query;
  if (query?.item) {
    const hit = groupOfWords(query.item);
    query = hit ? { ...query, item: hit.item.names.en } : { ...query, item: null, category: query.category ?? null };
  }
  return { ...i, drafts, query };
}

export async function interpret(text: string, ctx: NluContext): Promise<Interpretation> {
  // things a shop sells ("veg puff 30") are sales: settled by rule before anything is asked or guessed
  const learned = (x: Interpretation) => applyMemory(x, text, ctx.categories, ctx.memory);
  const rules = learned(applyProducts(interpretByRules(text, ctx), text, ctx.categories));
  if (RULE_ONLY.has(rules.intent) || !llmEnabled() || isClean(rules, text)) return defaultToExpense(rules, ctx);
  const llm = await interpretWithLlm(text, ctx);
  if (!llm) return defaultToExpense(rules, ctx); // offline or failing: the rule reading still protects the books by asking
  return defaultToExpense(learned(applyProducts(canonicalize({ ...llm, language: llm.language ?? rules.language }), text, ctx.categories)), ctx);
}
