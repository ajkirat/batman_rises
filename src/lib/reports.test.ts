import { describe, expect, it } from "vitest";
import * as XLSX from "xlsx";
import { ledgerTable, safeCell, toCsv, toXlsx } from "./reports";
import type { TxnRow } from "./engine/analytics";

const row = (o: Partial<TxnRow>): TxnRow => ({ id: "1", seq: 1, type: "EXPENSE", amountMinor: 15000, date: "2026-12-11", paymentMode: "CASH", categorySlug: "petrol", categoryName: "Petrol", partyId: null, partyName: null, description: null, meta: {}, createdAt: new Date(), ...o });

describe("reports", () => {
  it("neutralises spreadsheet formulas in user-typed text", () => {
    expect(safeCell("=HYPERLINK(\"http://evil\")")).toBe("'=HYPERLINK(\"http://evil\")");
    expect(safeCell("+91 98")).toBe("'+91 98");
    expect(safeCell("Ramesh")).toBe("Ramesh");
    const csv = toCsv(ledgerTable([row({ partyName: "=cmd|' /C calc'!A0" })]));
    expect(csv).toContain("'=cmd");
  });
  it("csv quotes commas and quotes; excel has summary, categories and transactions", () => {
    const rows = [row({ description: 'milk, "fresh"' }), row({ seq: 2, type: "INCOME", categorySlug: "sales", categoryName: "Sales", amountMinor: 100000 })];
    expect(toCsv(ledgerTable(rows))).toContain('"milk, ""fresh"""');
    const wb = XLSX.read(toXlsx(rows, "Test"), { type: "buffer" });
    expect(wb.SheetNames).toEqual(["Summary", "By category", "Transactions"]);
    const summary = XLSX.utils.sheet_to_json<string[]>(wb.Sheets.Summary, { header: 1 });
    expect(JSON.stringify(summary)).toContain("not profit");
  });
});
