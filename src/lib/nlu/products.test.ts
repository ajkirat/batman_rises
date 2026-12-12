import { describe, expect, it } from "vitest";
import { productOf } from "./products";

describe("things a shop sells", () => {
  it("finished food and drink are products, longest match wins", () => {
    expect(productOf("veg puff")?.name).toBe("Veg puff");
    expect(productOf("puff")?.name).toBe("Puff");
    expect(productOf("Egg Puffs")?.name).toBe("Egg puff");
    expect(productOf("samosa")?.income).toBe("snack_sales");
    expect(productOf("cake")?.income).toBe("cake_sales");
    expect(productOf("chai")?.income).toBe("tea_sales");
    expect(productOf("ದೋಸೆ")?.name).toBe("Dosa");
  });
  it("ingredients, supplies and unknown words are not products", () => {
    expect(productOf("tea powder")).toBeNull();
    expect(productOf("coffee powder")).toBeNull();
    expect(productOf("milk")).toBeNull();
    expect(productOf("flour")).toBeNull();
    expect(productOf("cups")).toBeNull();
    expect(productOf("ginger")).toBeNull();
  });
});

describe("a product name is never read as its first word", () => {
  it("'veg puff' with or without an amount is a puff sale, not Vegetables", async () => {
    const { interpret } = await import("./interpret");
    const { seedCategories } = await import("../catalog");
    const cats = seedCategories("other").map((c) => ({ slug: c.slug, name: c.name, kind: c.kind, aliases: [] }));
    for (const text of ["veg puff", "veg puff 30"]) {
      const r = await interpret(text, { today: "2026-12-12", businessType: "other", parties: [], categories: cats });
      expect(r.drafts[0]).toMatchObject({ type: "INCOME", description: "Veg puff" });
    }
  });
});
