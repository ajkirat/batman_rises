import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { endOfMonth, startOfMonth, type DateStr } from "../dates";
import type { TenantDb } from "../tenant-db";
import { spendByCategory } from "./analytics";
import { loadRows } from "./ledger";

export type BudgetStatus = { id: string; slug: string | null; limitMinor: number; usedMinor: number; pct: number };
export type BudgetAlert = { kind: "warn" | "over"; slug: string | null; usedMinor: number; limitMinor: number; pct: number };

const WARN_AT = 80; // percent

/** This month's spending, in total and per category, from the ledger (the same numbers the reports use). */
async function monthSpend(db: TenantDb, today: DateStr) {
  const slices = spendByCategory(await loadRows(db, { from: startOfMonth(today), to: endOfMonth(today) }));
  const by = new Map(slices.map((s) => [s.key, s.amountMinor]));
  return { total: slices.reduce((s, x) => s + x.amountMinor, 0), by };
}

export async function budgetStatuses(db: TenantDb, today: DateStr): Promise<BudgetStatus[]> {
  const [budgets, spend] = await Promise.all([db.budget.findMany({ orderBy: { createdAt: "asc" } }), monthSpend(db, today)]);
  return budgets.map((b) => {
    const used = b.categorySlug === null ? spend.total : spend.by.get(b.categorySlug) ?? 0;
    return { id: b.id, slug: b.categorySlug, limitMinor: b.limitMinor, usedMinor: used, pct: Math.floor((used * 100) / b.limitMinor) };
  });
}

/**
 * After something was recorded: which budgets just crossed 80% or 100% this month? Each level is reported once per budget per month
 * (a BudgetAlert row is the memory), so recording ten more entries does not repeat the warning.
 */
export async function newBudgetAlerts(db: TenantDb, today: DateStr, touchedSlugs: (string | null)[]): Promise<BudgetAlert[]> {
  const month = today.slice(0, 7);
  const out: BudgetAlert[] = [];
  for (const b of await budgetStatuses(db, today)) {
    if (b.slug !== null && !touchedSlugs.includes(b.slug)) continue;
    const level = b.usedMinor >= b.limitMinor ? 100 : b.pct >= WARN_AT ? WARN_AT : 0;
    if (!level) continue;
    if (!(await markAlerted(db, b.id, month, level))) continue;
    if (level === 100) await markAlerted(db, b.id, month, WARN_AT); // no "80%" warning after "over" in the same month
    out.push({ kind: level === 100 ? "over" : "warn", slug: b.slug, usedMinor: b.usedMinor, limitMinor: b.limitMinor, pct: b.pct });
  }
  return out;
}

async function markAlerted(db: TenantDb, budgetId: string, periodKey: string, level: number): Promise<boolean> {
  try {
    await db.budgetAlert.create({ data: { businessId: "", budgetId, periodKey, level } });
    return true;
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") return false;
    throw e;
  }
}
