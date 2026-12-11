import "server-only";
import { findAmounts } from "../money";
import { interpretWithLlm, llmEnabled } from "./llm";
import { interpretByRules } from "./rules";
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

export async function interpret(text: string, ctx: NluContext): Promise<Interpretation> {
  const rules = interpretByRules(text, ctx);
  if (RULE_ONLY.has(rules.intent) || !llmEnabled() || isClean(rules, text)) return rules;
  const llm = await interpretWithLlm(text, ctx);
  if (!llm) return rules; // offline or failing: the rule reading still protects the books by asking
  return { ...llm, language: llm.language ?? rules.language };
}
