// Gentle, optional guidance. Everything here is about being kind and rare: at most one tip a day, each kind of tip shown only a couple of times, a
// one-tap "No more tips", and never a tip in place of an answer. What a person has seen is kept on their member record (no message content).

export type Feature = "photo" | "voice" | "udhaar" | "plan";
export type TipKey = "what_for" | "amount" | "type" | "person";

export type Coach = {
  off?: boolean; // "No more tips"
  lastTipOn?: string; // YYYY-MM-DD of the last tip of any kind
  seen?: Partial<Record<TipKey, number>>; // how often each "you could say it like this" tip was shown
  shown?: Feature[]; // feature tips already shown
  used?: Feature[]; // features this person has used on their own
  undoAt?: number[]; // recent Undo times (ms)
  helpOfferedOn?: string;
  tour?: "undo" | "done"; // "undo" = waiting for them to tap Undo on the sample
};

const MAX_SEEN = 2; // each tip at most twice, ever
const FEATURE_ORDER: Feature[] = ["photo", "voice", "udhaar", "plan"];
const EARLY_DAYS = 21; // feature tips only in the first three weeks

export const coachOf = (raw: unknown): Coach => (raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Coach) : {});

/** The question kinds that mean "the message was missing something", mapped to the tip that would have avoided it. */
const TIP_FOR: Record<string, TipKey> = { what_for: "what_for", amount: "amount", type: "type", type_party: "person", direction: "person", party: "person", payee: "person" };

/** After an entry that needed follow-up questions: which tip (if any) to attach? */
export function clarifyTip(c: Coach, askedKinds: string[], today: string): { key: TipKey; next: Coach } | null {
  if (c.off || c.lastTipOn === today) return null;
  for (const kind of askedKinds) {
    const key = TIP_FOR[kind];
    if (!key || (c.seen?.[key] ?? 0) >= MAX_SEEN) continue;
    return { key, next: { ...c, lastTipOn: today, seen: { ...c.seen, [key]: (c.seen?.[key] ?? 0) + 1 } } };
  }
  return null;
}

/** After a normal recording, early on: one feature they have not tried and have not been told about. */
export function featureTip(c: Coach, o: { today: string; daysSinceSignup: number; entries: number }): { feature: Feature; next: Coach } | null {
  if (c.off || c.lastTipOn === o.today || o.entries < 3 || o.daysSinceSignup > EARLY_DAYS) return null;
  const feature = FEATURE_ORDER.find((f) => !c.used?.includes(f) && !c.shown?.includes(f));
  if (!feature) return null;
  return { feature, next: { ...c, lastTipOn: o.today, shown: [...(c.shown ?? []), feature] } };
}

export function markUsed(c: Coach, f: Feature): Coach | null {
  return c.used?.includes(f) ? null : { ...c, used: [...(c.used ?? []), f] };
}

/** Two Undos within an hour: offer (once a day, and only if they have not switched tips off) some examples. */
export function undoStruggle(c: Coach, nowMs: number, today: string): { offer: boolean; next: Coach } {
  const undoAt = [...(c.undoAt ?? []).filter((t) => nowMs - t < 3_600_000), nowMs].slice(-5);
  const offer = !c.off && undoAt.length >= 2 && c.helpOfferedOn !== today;
  return { offer, next: { ...c, undoAt, ...(offer ? { helpOfferedOn: today } : {}) } };
}
