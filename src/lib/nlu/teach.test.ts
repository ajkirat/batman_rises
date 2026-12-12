import { describe, expect, it } from "vitest";
import { looksLikeNarration, narrationByRules } from "./teach";

describe("one-voice-note narration", () => {
  it("splits what is sold from what is bought", () => {
    expect(narrationByRules("I sell tea, veg puff and samosa. I buy milk, sugar, tea powder and cups.")).toEqual({ sells: ["tea", "veg puff", "samosa"], buys: ["milk", "sugar", "tea powder", "cups"] });
  });
  it("copes with the order reversed and Hinglish", () => {
    expect(narrationByRules("hum milk aur sugar kharidte hain, chai aur samosa bechte hain")).toEqual({ sells: ["chai", "samosa"], buys: ["milk", "sugar"] });
  });
  it("only messages without amounts that name a side count as narration", () => {
    expect(looksLikeNarration("I sell tea and I buy milk and sugar")).toBe(true);
    expect(looksLikeNarration("sold tea 20 and bought milk 40")).toBe(false);
    expect(looksLikeNarration("hello there")).toBe(false);
    expect(looksLikeNarration("tea")).toBe(false);
  });
});
