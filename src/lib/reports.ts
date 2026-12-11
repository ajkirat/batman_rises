import "server-only";
import * as XLSX from "xlsx";
import { formatINR } from "./money";
import { TYPE_LABEL } from "./lang/messages";
import { contribution, summarize, spendByCategory, type TxnRow } from "./engine/analytics";

const rupees = (minor: number) => minor / 100;
/** Spreadsheet formula injection: a cell that starts with = + - @ is read as a formula by Excel. Names and notes are user-typed, so neutralise them. */
export const safeCell = (v: string | null | undefined): string => (v && /^[=+\-@\t\r]/.test(v) ? `'${v}` : (v ?? ""));

const HEAD = ["No.", "Date", "Type", "Category", "Party", "Note", "Mode", "Amount (₹)", "Sales (₹)", "Purchases (₹)", "Expenses (₹)", "Salary (₹)"];
export function ledgerTable(rows: TxnRow[]): (string | number)[][] {
  return [HEAD, ...rows.map((r) => {
    const c = contribution(r);
    return [r.seq, r.date, TYPE_LABEL[r.type].en, safeCell(r.categoryName), safeCell(r.partyName), safeCell(r.description), r.paymentMode, rupees(r.amountMinor), rupees(c.sales), rupees(c.purchases), rupees(c.opex), rupees(c.salary)];
  })];
}

const csvEscape = (v: string | number) => { const s = String(v); return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
export const toCsv = (table: (string | number)[][]): string => "﻿" + table.map((r) => r.map(csvEscape).join(",")).join("\r\n") + "\r\n";

export function toXlsx(rows: TxnRow[], title: string): Buffer {
  const s = summarize(rows);
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([
    [safeCell(title)], [],
    ["Sales", rupees(s.sales)], ["Purchases", rupees(s.purchases)], ["Operating expenses", rupees(s.opex)], ["Salary", rupees(s.salary)], ["Total spend", rupees(s.totalSpend)],
    ["Net difference (an estimate, not profit)", rupees(s.net)],
  ]), "Summary");
  const cats = spendByCategory(rows);
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(cats.length ? [["Category", "Amount (₹)"], ...cats.map((c) => [safeCell(c.label), rupees(c.amountMinor)])] : [["No spending in this period"]]), "By category");
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(ledgerTable(rows)), "Transactions");
  return XLSX.write(wb, { type: "buffer", bookType: "xlsx" }) as Buffer;
}
export { formatINR };
