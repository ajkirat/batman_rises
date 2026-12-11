import { describe, expect, it } from "vitest";
import { LANGS, TXN_TYPES } from "../domain";
import { MSG, TYPE_LABEL, placeholders, t } from "./messages";

describe("messages", () => {
  it("every message exists in all five languages with the same placeholders", () => {
    for (const [key, v] of Object.entries(MSG)) {
      const want = placeholders(v.en);
      for (const l of LANGS) {
        expect(v[l], `${key}.${l}`).toBeTruthy();
        expect(placeholders(v[l]), `${key}.${l}`).toEqual(want);
      }
    }
  });
  it("every transaction type has a label in every language", () => {
    for (const ty of TXN_TYPES) for (const l of LANGS) expect(TYPE_LABEL[ty][l]).toBeTruthy();
  });
  it("regional messages are written in their own script, not English", () => {
    for (const [key, v] of Object.entries(MSG)) {
      if (["opt.employee", "opt.supplier", "q.compare_head"].includes(key)) continue;
      expect(/[ऀ-ॿ]/.test(v.hi), `${key}.hi`).toBe(true);
      expect(/[ಀ-೿]/.test(v.kn), `${key}.kn`).toBe(true);
      expect(/[ఀ-౿]/.test(v.te), `${key}.te`).toBe(true);
      expect(/[ഀ-ൿ]/.test(v.ml), `${key}.ml`).toBe(true);
    }
  });
  it("fills placeholders and leaves unknown ones visible", () => {
    expect(t("en", "line.total_expenses", { amt: "₹550" })).toBe("Total expenses: ₹550");
    expect(t("hi", "line.total_expenses", {})).toContain("{amt}");
  });
});
