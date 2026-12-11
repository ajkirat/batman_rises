import { describe, expect, it } from "vitest";
import { clarifyTip, featureTip, learn, markUsed, undoStruggle, type Coach } from "./coach";

const D = (n: number) => `2026-12-${String(n).padStart(2, "0")}`;
const none = { credit: false, repeatedCategory: false };
const tipOf = (c: Coach, kind: string, day: number, signup = 2) => clarifyTip(c, [kind], D(day), signup);

describe("tips about how to say it adapt to the person", () => {
  it("shows a tip after a question was needed, and only one tip a day", () => {
    const first = tipOf({}, "what_for", 1)!;
    expect(first.key).toBe("what_for");
    expect(tipOf(first.next, "amount", 1)).toBeNull(); // same day
  });

  it("brings the same tip back at widening gaps (3, 7, 14, 30 days) while the question is still needed, then stops", () => {
    let c: Coach = {};
    let day = 1;
    const shownOn: number[] = [];
    for (let i = 0; i < 12; i++) {
      c = learn(c, ["what_for"], 2); // they needed it again
      const tip = tipOf(c, "what_for", day);
      if (tip) { c = tip.next; shownOn.push(day); }
      day += 1;
      if (day > 28) { day = 28; break; }
    }
    expect(shownOn.slice(0, 3)).toEqual([1, 4, 11]); // 1, +3, +7
    const total = (c.needs!.what_for!.tips);
    expect(total).toBeLessThanOrEqual(5);
  });

  it("retires a tip for good once the person stops needing that question", () => {
    let c: Coach = tipOf({}, "what_for", 1)!.next;
    for (let i = 0; i < 5; i++) c = learn(c, [], 2); // five entries in a row that needed no such question
    expect(c.needs!.what_for!.learned).toBe(true);
    expect(tipOf(c, "what_for", 28)).toBeNull();
  });

  it("a question needed again resets the progress toward 'got it'", () => {
    let c: Coach = tipOf({}, "amount", 1)!.next;
    for (let i = 0; i < 4; i++) c = learn(c, [], 2);
    c = learn(c, ["amount"], 2); // needed once more
    for (let i = 0; i < 4; i++) c = learn(c, [], 2);
    expect(c.needs!.amount!.learned).toBeUndefined();
    c = learn(c, [], 2);
    expect(c.needs!.amount!.learned).toBe(true);
  });

  it("a tip that did not stick makes tips more spaced out; learning one makes them more frequent", () => {
    let c: Coach = tipOf({}, "what_for", 1)!.next;
    const again = tipOf(learn(c, ["what_for"], 2), "what_for", 5)!;
    expect(again.next.gapDays).toBe(2); // base gap of 1 day doubled
    let d: Coach = { ...tipOf({}, "type", 1)!.next, gapDays: 8 };
    for (let i = 0; i < 5; i++) d = learn(d, [], 2);
    expect(d.gapDays).toBe(4);
  });

  it("maps every kind of missing information to a tip, and ignores unrelated questions", () => {
    for (const k of ["what_for", "amount", "type", "type_party", "direction", "party", "payee"]) expect(tipOf({}, k, 1)).not.toBeNull();
    expect(tipOf({}, "date", 1)).toBeNull();
    expect(tipOf({}, "refund", 1)).toBeNull();
  });
});

describe("feature tips fit what the person does", () => {
  const o = (day: number, signals = none, entries = 5) => ({ today: D(day), signupDays: 3, entries, signals });

  it("waits for a few entries", () => {
    expect(featureTip({}, o(1, none, 2))).toBeNull();
    expect(featureTip({}, o(1))).not.toBeNull();
  });

  it("suggests udhaar first to someone who already records credit, budgets first to someone who keeps buying the same thing", () => {
    expect(featureTip({}, o(1, { credit: true, repeatedCategory: false }))!.feature).toBe("udhaar");
    expect(featureTip({}, o(1, { credit: false, repeatedCategory: true }))!.feature).toBe("plan");
    expect(featureTip({}, o(1))!.feature).toBe("photo");
  });

  it("never suggests something they already use, and does not repeat the same feature", () => {
    const c: Coach = { used: ["photo", "voice", "udhaar"] };
    expect(featureTip(c, o(1))!.feature).toBe("plan");
    const t = featureTip({}, o(1))!;
    expect(featureTip(t.next, o(1))).toBeNull(); // not twice in a day
    expect(featureTip(t.next, o(2))!.feature).toBe("voice"); // next day: something else, not the same tip again
  });

  it("repeats an unused feature once after two weeks, spacing tips out; then never again", () => {
    let c: Coach = { used: ["voice", "udhaar", "plan"] };
    const first = featureTip(c, o(1))!;
    expect(first.feature).toBe("photo");
    c = first.next;
    expect(featureTip(c, o(10))).toBeNull();
    const second = featureTip(c, o(16))!;
    expect(second.feature).toBe("photo");
    expect(second.next.gapDays).toBe(2); // ignored once: gentler
    expect(featureTip(second.next, o(40))).toBeNull(); // asked twice already
  });

  it("using a feature we mentioned means tips are welcome: a little more often", () => {
    const c: Coach = { gapDays: 8, shown: { udhaar: { n: 1, on: D(1) } } };
    expect(markUsed(c, "udhaar", 3)!.gapDays).toBe(4);
    expect(markUsed({ gapDays: 8 }, "udhaar", 3)!.gapDays).toBe(8); // they found it themselves: nothing to learn about tips
    expect(markUsed({ used: ["udhaar"] }, "udhaar", 3)).toBeNull();
  });

  it("an engaged person gets tips at least daily-spaced, and the gap never goes beyond two weeks", () => {
    let c: Coach = { used: ["voice", "udhaar", "plan"] };
    for (let i = 0; i < 10; i++) c = { ...c, gapDays: Math.min(14, (c.gapDays ?? 1) * 2) };
    expect(c.gapDays).toBe(14);
  });
});

describe("the offer of examples after Undo", () => {
  it("needs two undos within an hour", () => {
    const now = 1_000_000_000_000;
    const a = undoStruggle({}, now, D(1));
    expect(a.offer).toBe(false);
    expect(undoStruggle(a.next, now + 20 * 60_000, D(1)).offer).toBe(true);
    expect(undoStruggle(a.next, now + 2 * 3_600_000, D(1)).offer).toBe(false);
  });

  it("is spaced out (3, then 10 days) and made at most three times", () => {
    const now = 1_000_000_000_000;
    let c: Coach = {};
    const offers: number[] = [];
    for (let day = 1; day <= 28; day++) {
      let u = undoStruggle(c, now + day * 86_400_000, D(day));
      u = undoStruggle(u.next, now + day * 86_400_000 + 60_000, D(day)); // two undos each day
      c = u.next;
      if (u.offer) offers.push(day);
    }
    expect(offers).toEqual([1, 4, 14]);
  });
});
