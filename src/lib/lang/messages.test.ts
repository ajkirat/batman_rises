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

// The same code-mixed rules as the Neravu repo (docs/LOCALISATION.md): everyday English business words stay as everyday words,
// written in the regional script, never replaced by formal vocabulary. This fails if a formal word creeps back in.
describe("code-mixed glossary", () => {
  const PURE: Record<"hi" | "kn" | "te" | "ml", Record<string, string>> = {
    hi: { कर्मचारी: "स्टाफ़", किराया: "रेंट", भुगतान: "पेमेंट", रसीद: "रिसीट", नकद: "कैश" },
    kn: { ಸಿಬ್ಬಂದಿ: "ಸ್ಟಾಫ್", ಬಾಡಿಗೆ: "ರೆಂಟ್", ಪಾವತಿ: "ಪೇಮೆಂಟ್", ರಸೀದಿ: "ರಿಸೀಟ್", ನಗದು: "ಕ್ಯಾಶ್" },
    te: { సిబ్బంది: "స్టాఫ్", అద్దె: "రెంట్", చెల్లింపు: "పేమెంట్", రసీదు: "రిసీట్", నగదు: "క్యాష్" },
    ml: { ജീവനക്കാർ: "സ്റ്റാഫ്", വാടക: "റെന്റ്", രസീത്: "റസീറ്റ്" },
  };
  for (const lang of ["hi", "kn", "te", "ml"] as const) {
    it(`${lang}: everyday business words are not replaced by formal ones`, () => {
      const bad: string[] = [];
      for (const [key, v] of Object.entries(MSG)) for (const [pure, use] of Object.entries(PURE[lang])) if (v[lang].includes(pure)) bad.push(`${key}: ${pure} -> ${use}`);
      for (const [type, v] of Object.entries(TYPE_LABEL)) for (const [pure, use] of Object.entries(PURE[lang])) if (v[lang].includes(pure)) bad.push(`${type}: ${pure} -> ${use}`);
      expect(bad).toEqual([]);
    });
  }
  it("PIN, UPI and WhatsApp are written in the regional script, not Latin letters (typed commands in quotes may stay)", () => {
    const bad: string[] = [];
    for (const [key, v] of Object.entries(MSG)) for (const l of ["hi", "kn", "te", "ml"] as const) if (/\b(PIN|UPI|WhatsApp)\b/.test(v[l].replace(/\{[^}]+\}|https?:\/\/\S+/g, ""))) bad.push(`${key}.${l}`);
    expect(bad).toEqual([]);
  });
});
