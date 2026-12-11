import { describe, expect, it } from "vitest";
import { labelFor } from "./respond";

const refund = (refundFrom?: "SUPPLIER" | "CUSTOMER") => ({ type: "REFUND" as const, categorySlug: null, categoryName: null, partyName: null, description: null, meta: refundFrom ? { refundFrom } : undefined });

describe("refund wording is always from the shopkeeper's side", () => {
  it("says whether money came back to you or went back to a customer", () => {
    expect(labelFor(refund("SUPPLIER"), "en")).toBe("Refund received from supplier");
    expect(labelFor(refund("CUSTOMER"), "en")).toBe("Refund given to customer");
    expect(labelFor(refund("SUPPLIER"), "hi")).toContain("सप्लायर से");
    expect(labelFor(refund("CUSTOMER"), "kn")).toContain("ಗ್ರಾಹಕರಿಗೆ");
  });
  it("falls back to plain 'Refund' only when direction is unknown", () => {
    expect(labelFor(refund(), "en")).toBe("Refund");
  });
});
