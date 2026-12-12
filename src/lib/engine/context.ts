import "server-only";
import { dateStr, categoryStats, itemHabits, itemKnowledge, loadParties } from "./ledger";
import type { Habit, PriceStat } from "../nlu/memory";
import type { CatInfo, PartyInfo, Resolved, ValidationCtx } from "./validate";
import type { NluContext } from "../nlu/schema";
import { amountsIn } from "../money";
import { addDays, type DateStr } from "../dates";
import type { TenantDb } from "../tenant-db";

/** Items the owner named in words ("I sell tea, I buy milk"), stored on the business as { itemKey: "sale" | "expense" }. */
export function vocabMemory(v: unknown): Record<string, { kind: "sale" | "expense"; slug: string }> {
  const out: Record<string, { kind: "sale" | "expense"; slug: string }> = {};
  if (v && typeof v === "object" && !Array.isArray(v)) for (const [k, kind] of Object.entries(v as Record<string, unknown>)) if (kind === "sale" || kind === "expense") out[k] = { kind, slug: "" };
  return out;
}

export type BizContext = { cats: CatInfo[]; parties: PartyInfo[]; stats: Awaited<ReturnType<typeof categoryStats>>; prices: Record<string, PriceStat>; habits: Record<string, Habit>; nlu: NluContext };

/** Everything the interpreter and validator need to know about one business. Loaded fresh per message; small for the businesses we serve. */
// What the shop has learned from its own history is the heaviest part of every message (thousands of rows) and changes slowly,
// so it is kept for a minute. Anything that changes the learning (a correction, an undo, a taught word) clears it at once.
type Learned = { stats: BizContext["stats"]; items: Awaited<ReturnType<typeof itemKnowledge>>; habits: BizContext["habits"] };
const learnedCache = new Map<string, { at: number; today: string; v: Promise<Learned> }>();
const LEARNED_TTL_MS = 60_000;
export const invalidateLearning = (businessId: string) => { learnedCache.delete(businessId); };

function loadLearned(db: TenantDb, key: string | undefined, today: DateStr): Promise<Learned> {
  const fresh = () => Promise.all([categoryStats(db, today), itemKnowledge(db, today), itemHabits(db, today)]).then(([stats, items, habits]) => ({ stats, items, habits }));
  if (!key || process.env.VITEST) return fresh();
  const hit = learnedCache.get(key);
  if (hit && hit.today === today && Date.now() - hit.at < LEARNED_TTL_MS) return hit.v;
  const v = fresh();
  learnedCache.set(key, { at: Date.now(), today, v });
  v.catch(() => learnedCache.delete(key));
  return v;
}

export async function loadContext(db: TenantDb, o: { today: DateStr; businessType: string; vocab?: unknown; key?: string }): Promise<BizContext> {
  const [catRows, parties, { stats, items, habits }] = await Promise.all([db.category.findMany({ where: { archived: false } }), loadParties(db), loadLearned(db, o.key, o.today)]);
  const cats: CatInfo[] = catRows.map((c) => ({ slug: c.slug, name: c.name, kind: c.kind, aliases: c.aliases }));
  return {
    cats, parties, stats, prices: items.prices, habits,
    nlu: {
      today: o.today, businessType: o.businessType,
      parties: parties.map((p) => ({ name: p.name, kind: p.kind, aliases: p.aliases })),
      categories: cats.map((c) => ({ slug: c.slug, name: c.name, kind: c.kind, aliases: c.aliases })),
      memory: { ...vocabMemory(o.vocab), ...items.memory },
    },
  };
}

type Recent = { type: string; amountMinor: number; date: string; categorySlug: string | null; partyId: string | null; sourceMessageId: string | null };

/** Transactions saved in the last few minutes, so "same thing recorded twice" can be spotted synchronously by the validator. */
export async function recentTxns(db: TenantDb, minutes = 10): Promise<Recent[]> {
  const rows = await db.transaction.findMany({
    where: { status: "CONFIRMED", reversesId: null, createdAt: { gte: new Date(Date.now() - minutes * 60_000) } },
    select: { type: true, amountMinor: true, txnDate: true, partyId: true, sourceMessageId: true, category: { select: { slug: true } } },
  });
  return rows.map((r) => ({ type: r.type, amountMinor: r.amountMinor, date: dateStr(r.txnDate), categorySlug: r.category?.slug ?? null, partyId: r.partyId, sourceMessageId: r.sourceMessageId }));
}

export function validationCtx(c: BizContext, o: { today: DateStr; stepUpThresholdMinor: number; text: string | null; recent: Recent[]; sourceMessageId: string | null }): ValidationCtx {
  return {
    today: o.today, parties: c.parties, categories: c.cats, categoryStats: c.stats, itemPrices: c.prices, habits: c.habits, stepUpThresholdMinor: o.stepUpThresholdMinor,
    grounded: o.text === null ? null : amountsIn(o.text),
    isDuplicate: (r: Resolved) =>
      o.recent.some((x) => x.type === r.type && x.amountMinor === r.amountMinor && x.date === r.date && x.categorySlug === r.categorySlug && x.partyId === r.partyId && (!o.sourceMessageId || x.sourceMessageId !== o.sourceMessageId)),
  };
}
export { addDays };
