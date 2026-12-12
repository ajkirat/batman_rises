import { describe, expect, it } from "vitest";
import { writeFileSync } from "node:fs";
import { renderSummaryJpeg } from "./summary-image";

describe("summary receipt image", () => {
  it("renders a JPEG", async () => {
    const jpg = await renderSummaryJpeg({
      kind: "DAILY", bizName: "Sri Ganesh Tea Stall", title: "DAILY SUMMARY", dateLabel: "12 Dec 2026", billNo: "NP-20261212-D",
      sales: "₹3,040", spent: "₹1,720", net: "₹1,320", netNegative: false,
      topSpend: [{ label: "Groceries & Ingredients", amount: "₹900" }, { label: "Fuel & Gas", amount: "₹520" }, { label: "Salaries", amount: "₹300" }],
      best: { label: "Veg puff", amount: "₹1,200" }, owed: { amount: "₹500", over: 1 }, topay: "₹2,000",
    });
    if (process.env.RECEIPT_OUT) writeFileSync(process.env.RECEIPT_OUT, jpg);
    expect(jpg.subarray(0, 2).toString("hex")).toBe("ffd8");
  });
});
