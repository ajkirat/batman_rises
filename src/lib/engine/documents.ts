import "server-only";
import { rupeesToMinor, formatINR } from "../money";
import { shortDate } from "../dates";
import { normalize } from "../text";
import { t } from "../lang/messages";
import { extractReceipt, receiptEnabled, type Receipt } from "../vision/receipt";
import { normalizeBill } from "../vision/normalize";
import { audit } from "./ledger";
import type { OutMsg } from "./respond";
import { yesNoButtons } from "./respond";
import type { Resolved } from "./validate";
import { findCategory, normalizeType } from "./validate";
import { groupOfWords } from "../catalog";
import { itemKey } from "../nlu/memory";
import { incomeFor, productOf } from "../nlu/products";
import { hasCue } from "../nlu/teach";
import type { TenantDb } from "../tenant-db";
import type { BizContext } from "./context";
import type { Actor } from "./ledger";
import type { Lang } from "../domain";
import type { Prisma } from "@/generated/prisma/client";

type Ctx = { bizName?: string; db: TenantDb; ctx: BizContext; lang: Lang; today: string; actor: Actor; createPending: (payload: unknown) => Promise<string> };

/** Same bill photographed twice, or forwarded again: compare the file hash, then merchant + date + total. */
export const fingerprint = (r: Pick<Receipt, "merchant" | "date" | "total">): string | null =>
  r.total && r.date && r.merchant ? `${normalize(r.merchant).replace(/\s+/g, "")}|${r.date}|${Math.round(r.total * 100)}` : null;

export type DocPending = { documentId: string; txn: Resolved; lang: Lang; alt?: Resolved };

const words = (s: string) => normalize(s).split(" ").filter((w) => w.length >= 3);

/**
 * Did the shop buy this, or sell it? A photographed bill is usually something the shop paid, but a bill the shop wrote out for a customer is a sale.
 * Evidence is added up; the answer is always shown with a button to switch, never silently final.
 */
export function billDirection(r: Pick<Receipt, "merchant" | "items" | "kind">, o: { bizName?: string | null; caption: string | null; memory?: Record<string, { kind: "sale" | "expense" }>; supplierNames?: string[] }): { side: "sale" | "expense"; score: number } {
  let score = 0;
  if (r.kind === "sale") score += 2;
  if (r.kind === "expense") score -= 1;
  const mw = r.merchant ? words(r.merchant) : [];
  if (o.bizName && mw.length && words(o.bizName).some((w) => mw.includes(w))) score += 3;
  if (r.merchant && o.supplierNames?.some((n) => { const nw = words(n); return nw.length && nw.every((w) => mw.includes(w)); })) score -= 3;
  for (const i of r.items) {
    const m = o.memory?.[itemKey(i.name) ?? ""];
    if (m) score += m.kind === "sale" ? 1 : -1;
    else if (productOf(i.name)) score += 1;
  }
  if (o.caption) { const c = hasCue(o.caption); if (c.sell && !c.buy) score += 2; else if (c.buy && !c.sell) score -= 2; }
  return { side: score >= 2 ? "sale" : "expense", score };
}

export async function receiveDocument(c: Ctx, media: { bytes: Buffer; mime: string }, caption: string | null): Promise<OutMsg[]> {
  const { lang } = c;
  if (!receiptEnabled()) return [{ text: t(lang, "doc.off") }];
  const norm = await normalizeBill(media.bytes, media.mime);
  const hash = norm.sha256;
  const same = await c.db.document.findFirst({ where: { sha256: hash }, select: { id: true, status: true, extracted: true } });
  // a bill that was shown but never confirmed (or was discarded) may be sent again
  if (same && same.status !== "CONFIRMED") await c.db.document.delete({ where: { id: same.id } });
  else if (same) {
    const e = (same.extracted ?? {}) as Partial<Receipt>;
    return [{ text: t(lang, "doc.dup", { date: e.date ? shortDate(e.date) : "-", amt: e.total ? formatINR(rupeesToMinor(e.total)) : "-" }) }];
  }
  const r = await extractReceipt(norm.bytes, norm.mime);
  if (!r || !r.readable || !r.total) return [{ text: t(lang, "doc.unreadable") }];
  const fp = fingerprint(r);
  if (fp) {
    const dup = await c.db.document.findFirst({ where: { fingerprint: fp, status: "CONFIRMED" }, select: { id: true } });
    if (dup) return [{ text: t(lang, "doc.dup", { date: r.date ? shortDate(r.date) : "-", amt: formatINR(rupeesToMinor(r.total)) }) }];
  }

  // Each line item is an item word; its category is the group it belongs to. The bill goes under the group most of its lines belong to.
  const votes = new Map<string, number>();
  for (const w of [caption, ...r.items.map((i) => i.name)].filter(Boolean) as string[]) {
    const g = groupOfWords(w)?.group;
    if (g) votes.set(g, (votes.get(g) ?? 0) + 1);
  }
  const top = [...votes.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
  const guess = (top ? findCategory(top, c.ctx.cats) : null) ?? findCategory([caption, ...r.items.map((i) => i.name)].filter(Boolean).join(" "), c.ctx.cats);
  // Stock-type items are purchases, the rest running costs; a bill the shop wrote out for a customer is a sale. Either way the person can switch it.
  const type = normalizeType(guess?.kind === "OPERATING" ? "EXPENSE" : "PURCHASE", guess?.kind ?? null);
  const date = r.date && r.date <= c.today ? r.date : c.today;
  const expense: Resolved = {
    type, amountMinor: rupeesToMinor(r.total), categorySlug: guess?.slug ?? (type === "PURCHASE" ? "goods" : "other_expense"), description: r.merchant,
    date, time: null, paymentMode: "CASH", partyId: null, partyName: null, partyKind: null, meta: {}, confidence: 0.9, notes: null,
  };
  const have = new Set(c.ctx.cats.map((x) => x.slug));
  const prod = r.items.map((i) => productOf(i.name)).find((p) => p) ?? null;
  const named = r.items.filter((i) => i.name).map((i) => i.name);
  const sale: Resolved = { ...expense, type: "INCOME", categorySlug: prod ? incomeFor(prod, have) : "sales", description: named.length === 1 ? named[0] : r.merchant ?? "Bill sale" };
  const dir = billDirection(r, { bizName: c.bizName, caption, memory: c.ctx.nlu.memory as Record<string, { kind: "sale" | "expense" }>, supplierNames: c.ctx.parties.filter((p) => p.kind === "SUPPLIER").map((p) => p.name) });
  const txn = dir.side === "sale" ? sale : expense;
  const alt = dir.side === "sale" ? expense : sale;
  const doc = await c.db.document.create({
    data: { businessId: "", sha256: hash, mime: norm.mime, sizeBytes: norm.bytes.length, data: new Uint8Array(norm.bytes), fingerprint: fp, extracted: r as unknown as Prisma.InputJsonValue, status: "EXTRACTED" },
    select: { id: true },
  });
  await audit(c.db, c.actor, "document.received", "Document", doc.id, null, { sha256: hash, total: r.total });
  const id = await c.createPending({ documentId: doc.id, txn, lang, alt } satisfies DocPending);
  const lines = r.items.filter((i) => i.amount !== null).slice(0, 8).map((i) => `• ${i.name}: ${formatINR(rupeesToMinor(i.amount!))}`).join("\n");
  const catName = c.ctx.cats.find((x) => x.slug === txn.categorySlug)?.name ?? "";
  const isSale = txn.type === "INCOME";
  const buttons = [
    { id: `y:${id}`, title: t(lang, "btn.yes") },
    { id: `q:${id}:0`, title: t(lang, isSale ? "doc.switch_exp" : "doc.switch_sale") },
    { id: `n:${id}`, title: t(lang, "btn.no") },
  ];
  return [{
    text: t(lang, isSale ? "doc.found_sale" : "doc.found", { merchant: r.merchant ?? "?", date: shortDate(date), lines: lines ? lines + "\n" : "", amt: formatINR(txn.amountMinor), tax: r.tax ? t(lang, "doc.tax", { tax: formatINR(rupeesToMinor(r.tax)) }) : "", cat: catName }),
    buttons,
  }];
}
