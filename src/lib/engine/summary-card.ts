import "server-only";
import { categoryLabel } from "../catalog";
import { resolvePeriod, shortDate, type DateStr } from "../dates";
import { formatINR } from "../money";
import { bestSeller, spendByCategory, summarize } from "./analytics";
import { loadParties, loadRows } from "./ledger";
import { OVERDUE_DAYS, udhaarBook } from "./udhaar";
import type { TenantDb } from "../tenant-db";

export type CardKind = "DAILY" | "WEEKLY" | "MONTHLY";
export type CardData = {
  kind: CardKind;
  bizName: string;
  title: string;
  dateLabel: string;
  billNo: string;
  sales: string;
  spent: string;
  net: string;
  netNegative: boolean;
  topSpend: { label: string; amount: string }[];
  best: { label: string; amount: string } | null;
  owed: { amount: string; over: number } | null;
  topay: string | null;
};

// The receipt image is drawn with a Latin font only, so anything in another script is left off it (the text message beside it carries everything).
const latin = (s: string | null | undefined) => !!s && /^[\x20-\x7E₹•·–—…]+$/.test(s);

/** Everything the receipt-style summary image shows, already formatted. Null when nothing was recorded in the period. */
export async function summaryCard(db: TenantDb, kind: CardKind, today: DateStr, bizName: string): Promise<CardData | null> {
  const p = resolvePeriod(kind === "DAILY" ? "today" : kind === "WEEKLY" ? "last_7_days" : "last_month", today);
  const rows = await loadRows(db, { from: p.from, to: p.to });
  if (!rows.length) return null;
  const s = summarize(rows);
  const [parties, due] = await Promise.all([loadParties(db), udhaarBook(db, today)]);
  const owed = parties.reduce((x, q) => x + Math.max(0, q.receivableMinor), 0);
  const topay = parties.reduce((x, q) => x + Math.max(0, q.payableMinor), 0);
  const best = kind === "DAILY" ? bestSeller(rows) : null;
  return {
    kind,
    bizName: latin(bizName) ? bizName : "",
    title: kind === "DAILY" ? "DAILY SUMMARY" : kind === "WEEKLY" ? "WEEKLY SUMMARY" : "MONTHLY SUMMARY",
    dateLabel: kind === "DAILY" ? `${shortDate(today)} ${today.slice(0, 4)}` : kind === "WEEKLY" ? `${shortDate(p.from)} - ${shortDate(p.to)}` : `${shortDate(p.from).split(" ")[1]} ${p.from.slice(0, 4)}`,
    billNo: `NP-${today.replace(/-/g, "")}-${kind[0]}`,
    sales: formatINR(s.sales),
    spent: formatINR(s.totalSpend),
    net: formatINR(Math.abs(s.net)),
    netNegative: s.net < 0,
    topSpend: spendByCategory(rows).filter((x) => x.amountMinor > 0).map((x) => ({ label: categoryLabel(x.key, x.label, "en"), amount: formatINR(x.amountMinor) })).filter((x) => latin(x.label)).slice(0, 3),
    best: best && latin(best.name) ? { label: best.name, amount: formatINR(best.amountMinor) } : null,
    owed: owed > 0 ? { amount: formatINR(owed), over: due.filter((d) => d.ageDays >= OVERDUE_DAYS).length } : null,
    topay: topay > 0 ? formatINR(topay) : null,
  };
}
