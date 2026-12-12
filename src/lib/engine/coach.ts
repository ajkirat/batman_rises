import { diffDays, type DateStr } from "../dates";

// Gentle, optional guidance that adapts to the person. Nothing here is a setting they must manage: the bot watches what happens after a tip and
// adjusts. What is kept is counts and dates on the member record, never message content.
//
//  * A tip about "how to say it" is shown after an entry that needed a follow-up question. If the person then stops needing that question,
//    the tip is retired for good; if they still need it, it comes back later, with a wider gap each time (3, 7, 14, 30 days), then stops.
//  * Feature tips ("you can also send a bill photo") pick the feature most relevant to what the person actually does, skip anything they already
//    use, and may be repeated once, a fortnight later, if still unused.
//  * The minimum gap between any two tips adapts: it widens when tips seem ignored and narrows when they are taken up.

export type Feature = "photo" | "voice" | "udhaar" | "plan";
export type TipKey = "what_for" | "amount" | "type" | "person";

type Need = { tips: number; lastOn?: DateStr; clean: number; learned?: boolean };

export type Coach = {
  gapDays?: number; // adaptive minimum days between tips
  lastTipOn?: DateStr;
  needs?: Partial<Record<TipKey, Need>>;
  shown?: Partial<Record<Feature, { n: number; on: DateStr }>>;
  used?: Feature[];
  undoAt?: number[];
  helpOffers?: number;
  helpOfferedOn?: DateStr;
  tour?: "undo" | "done"; // "undo" = waiting for them to tap Undo on the sample
  lastQuery?: { spec: Record<string, unknown>; at: number }; // the question just answered, so "and yesterday?" can follow it
  teach?: "offered" | "done"; // the one-time "tell me everything you sell and buy in one voice note" tip
};

const ALL_KEYS: TipKey[] = ["what_for", "amount", "type", "person"];
const FEATURES: Feature[] = ["photo", "voice", "udhaar", "plan"];
const EARLY_DAYS = 21;
const MAX_GAP = 14;
const CLEAN_TO_LEARN = 5; // this many entries in a row without needing that question = they have got it
const TIP_SPACING = [0, 3, 7, 14, 30]; // days to wait before the n-th showing of the same tip
const FEATURE_REPEAT_DAYS = 14;
const HELP_SPACING = [0, 3, 10]; // days between "want some examples?" offers, at most three

export const coachOf = (raw: unknown): Coach => (raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Coach) : {});

/** The question kinds that mean "the message was missing something", mapped to the tip that would have avoided it. */
const TIP_FOR: Record<string, TipKey> = { what_for: "what_for", amount: "amount", type: "type", type_party: "person", direction: "person", party: "person", payee: "person" };

const baseGap = (signupDays: number) => (signupDays <= EARLY_DAYS ? 1 : 3);
const gapOf = (c: Coach, signupDays: number) => c.gapDays ?? baseGap(signupDays);
const widen = (c: Coach, signupDays: number) => Math.min(MAX_GAP, gapOf(c, signupDays) * 2);
const narrow = (c: Coach, signupDays: number) => Math.max(baseGap(signupDays), Math.floor(gapOf(c, signupDays) / 2));
const dueForTip = (c: Coach, today: DateStr, signupDays: number) => !c.lastTipOn || diffDays(c.lastTipOn, today) >= gapOf(c, signupDays);

/** After every recording: watch which questions were needed. Enough clean entries in a row after a tip means it worked. */
export function learn(c: Coach, askedKinds: string[], signupDays: number): Coach {
  const asked = new Set(askedKinds.map((k) => TIP_FOR[k]).filter(Boolean));
  const needs: Coach["needs"] = { ...c.needs };
  let learnedNow = false;
  for (const key of ALL_KEYS) {
    const n = needs[key];
    if (!n) {
      if (asked.has(key)) needs[key] = { tips: 0, clean: 0 };
      continue;
    }
    if (n.learned) continue;
    if (asked.has(key)) needs[key] = { ...n, clean: 0 };
    else if (n.tips > 0) {
      const clean = n.clean + 1;
      const learned = clean >= CLEAN_TO_LEARN;
      learnedNow ||= learned;
      needs[key] = { ...n, clean, ...(learned ? { learned: true } : {}) };
    }
  }
  return { ...c, needs, ...(learnedNow ? { gapDays: narrow(c, signupDays) } : {}) };
}

/** After an entry that needed follow-up questions: which "you could say it like this" tip, if any, is worth showing now? */
export function clarifyTip(c: Coach, askedKinds: string[], today: DateStr, signupDays: number): { key: TipKey; next: Coach } | null {
  if (!dueForTip(c, today, signupDays)) return null;
  for (const kind of askedKinds) {
    const key = TIP_FOR[kind];
    const n = c.needs?.[key];
    if (!key || n?.learned) continue;
    const tips = n?.tips ?? 0;
    if (tips >= TIP_SPACING.length) continue;
    if (tips > 0 && n?.lastOn && diffDays(n.lastOn, today) < TIP_SPACING[tips]) continue;
    // Still needing it after we showed it once: the tip did not stick, so be gentler with how often we bring things up
    const next: Coach = { ...c, lastTipOn: today, needs: { ...c.needs, [key]: { tips: tips + 1, lastOn: today, clean: 0 } }, ...(tips > 0 ? { gapDays: widen(c, signupDays) } : {}) };
    return { key, next };
  }
  return null;
}

export type Signals = { credit: boolean; repeatedCategory: boolean };

/** After a normal recording: one feature that fits what this person does, that they have not tried. */
export function featureTip(c: Coach, o: { today: DateStr; signupDays: number; entries: number; signals: Signals }): { feature: Feature; next: Coach } | null {
  if (o.entries < 3 || !dueForTip(c, o.today, o.signupDays)) return null;
  const score: Record<Feature, number> = { photo: 5, voice: 3, udhaar: o.signals.credit ? 10 : 2, plan: o.signals.repeatedCategory ? 8 : 1 };
  let best: { f: Feature; s: number; again: boolean } | null = null;
  for (const f of FEATURES) {
    if (c.used?.includes(f)) continue;
    const seen = c.shown?.[f];
    if (seen && (seen.n >= 2 || diffDays(seen.on, o.today) < FEATURE_REPEAT_DAYS)) continue;
    const s = score[f] - (seen ? 2 : 0);
    if (!best || s > best.s) best = { f, s, again: !!seen };
  }
  if (!best) return null;
  const n = (c.shown?.[best.f]?.n ?? 0) + 1;
  // Showing something again means the first time did not lead to using it: space tips out more
  const next: Coach = { ...c, lastTipOn: o.today, shown: { ...c.shown, [best.f]: { n, on: o.today } }, ...(best.again ? { gapDays: widen(c, o.signupDays) } : {}) };
  return { feature: best.f, next };
}

/** They used a feature on their own. If we had told them about it, tips are being taken up: share a little more often. */
export function markUsed(c: Coach, f: Feature, signupDays: number): Coach | null {
  if (c.used?.includes(f)) return null;
  return { ...c, used: [...(c.used ?? []), f], ...(c.shown?.[f] ? { gapDays: narrow(c, signupDays) } : {}) };
}

/** Two Undos within an hour: a kind offer of examples, spaced out and at most three times. */
export function undoStruggle(c: Coach, nowMs: number, today: DateStr): { offer: boolean; next: Coach } {
  const undoAt = [...(c.undoAt ?? []).filter((t) => nowMs - t < 3_600_000), nowMs].slice(-5);
  const offers = c.helpOffers ?? 0;
  const spaced = offers < HELP_SPACING.length && (!c.helpOfferedOn || diffDays(c.helpOfferedOn, today) >= HELP_SPACING[offers]);
  const offer = undoAt.length >= 2 && spaced;
  return { offer, next: { ...c, undoAt, ...(offer ? { helpOffers: offers + 1, helpOfferedOn: today } : {}) } };
}
