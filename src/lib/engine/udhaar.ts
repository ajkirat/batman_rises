import "server-only";
import { decrypt } from "../crypto";
import { diffDays, type DateStr } from "../dates";
import type { TenantDb } from "../tenant-db";
import { openCreditDates } from "./analytics";
import { loadParties, loadRows } from "./ledger";

export const OVERDUE_DAYS = 15; // a customer is "overdue" after this many days of open udhaar
export const REMIND_GAP_DAYS = 7; // and is not nagged again for this long after a reminder

export type DueRow = { id: string; name: string; balanceMinor: number; ageDays: number; phone: string | null; lastRemindedDays: number | null };

/** Customers who owe money, oldest first, with how long, whether we hold a number, and when the owner last reminded them. All from the ledger and audit log. */
export async function udhaarBook(db: TenantDb, today: DateStr): Promise<DueRow[]> {
  const [parties, rows, phones, reminders] = await Promise.all([
    loadParties(db),
    loadRows(db, { types: ["CREDIT_GIVEN", "CUSTOMER_PAYMENT"] }),
    db.party.findMany({ select: { id: true, phoneEnc: true } }),
    db.auditLog.findMany({ where: { action: "udhaar.reminded", entityType: "Party" }, orderBy: { at: "desc" }, select: { entityId: true, at: true } }),
  ]);
  const since = openCreditDates(rows);
  const phoneOf = new Map(phones.map((p) => [p.id, decrypt(p.phoneEnc)]));
  const last = new Map<string, Date>();
  for (const r of reminders) if (r.entityId && !last.has(r.entityId)) last.set(r.entityId, r.at);
  return parties
    .filter((p) => p.receivableMinor > 0)
    .map((p) => ({
      id: p.id, name: p.name, balanceMinor: p.receivableMinor,
      ageDays: since.has(p.id) ? Math.max(0, diffDays(since.get(p.id)!, today)) : 0,
      phone: phoneOf.get(p.id) ?? null,
      lastRemindedDays: last.has(p.id) ? Math.floor((Date.now() - last.get(p.id)!.getTime()) / 86_400_000) : null,
    }))
    .sort((a, b) => b.ageDays - a.ageDays || b.balanceMinor - a.balanceMinor);
}

export const isDue = (r: DueRow) => r.ageDays >= OVERDUE_DAYS && (r.lastRemindedDays === null || r.lastRemindedDays >= REMIND_GAP_DAYS);
