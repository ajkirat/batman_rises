import "server-only";
import { addDays, previousPeriod, resolvePeriod, todayIn, type Period, type PeriodName, PERIOD_NAMES } from "./dates";
import { loadRows } from "./engine/ledger";
import type { Session } from "./session";
import { rawDb } from "./db";

export type View = { period: Period; prev: Period; today: string; tz: string };

/** ?p=this_month or ?from=2026-12-01&to=2026-12-31. Anything else falls back to this month. */
export async function viewFor(s: Session, sp: { p?: string; from?: string; to?: string }): Promise<View> {
  const biz = await rawDb.business.findUnique({ where: { id: s.businessId }, select: { timezone: true } });
  const tz = biz?.timezone ?? "Asia/Kolkata";
  const today = todayIn(tz);
  const ok = (d?: string) => !!d && /^\d{4}-\d{2}-\d{2}$/.test(d);
  let period: Period;
  if (ok(sp.from) && ok(sp.to) && sp.from! <= sp.to! && sp.to! <= addDays(today, 0) && sp.from! >= addDays(today, -800)) period = { from: sp.from!, to: sp.to!, label: "custom", key: "custom" };
  else period = resolvePeriod((PERIOD_NAMES as readonly string[]).includes(sp.p ?? "") ? (sp.p as PeriodName) : "this_month", today);
  return { period, prev: previousPeriod(period, today), today, tz };
}

export const rowsFor = (s: Session, p: Period) => loadRows(s.db, { from: p.from, to: p.to });
