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
import type { TenantDb } from "../tenant-db";
import type { BizContext } from "./context";
import type { Actor } from "./ledger";
import type { Lang } from "../domain";
import type { Prisma } from "@/generated/prisma/client";

type Ctx = { db: TenantDb; ctx: BizContext; lang: Lang; today: string; actor: Actor; createPending: (payload: unknown) => Promise<string> };

/** Same bill photographed twice, or forwarded again: compare the file hash, then merchant + date + total. */
export const fingerprint = (r: Pick<Receipt, "merchant" | "date" | "total">): string | null =>
  r.total && r.date && r.merchant ? `${normalize(r.merchant).replace(/\s+/g, "")}|${r.date}|${Math.round(r.total * 100)}` : null;

export type DocPending = { documentId: string; txn: Resolved; lang: Lang };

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
  // This app tracks expenses for now: every bill photo is an expense, whatever the reader thinks it is. Stock-type items are purchases, the rest running costs.
  const type = normalizeType(guess?.kind === "OPERATING" ? "EXPENSE" : "PURCHASE", guess?.kind ?? null);
  const date = r.date && r.date <= c.today ? r.date : c.today;
  const txn: Resolved = {
    type, amountMinor: rupeesToMinor(r.total), categorySlug: guess?.slug ?? (type === "PURCHASE" ? "goods" : "other_expense"), description: r.merchant,
    date, time: null, paymentMode: "CASH", partyId: null, partyName: null, partyKind: null, meta: {}, confidence: 0.9, notes: null,
  };
  const doc = await c.db.document.create({
    data: { businessId: "", sha256: hash, mime: norm.mime, sizeBytes: norm.bytes.length, data: new Uint8Array(norm.bytes), fingerprint: fp, extracted: r as unknown as Prisma.InputJsonValue, status: "EXTRACTED" },
    select: { id: true },
  });
  await audit(c.db, c.actor, "document.received", "Document", doc.id, null, { sha256: hash, total: r.total });
  const id = await c.createPending({ documentId: doc.id, txn, lang } satisfies DocPending);
  const lines = r.items.filter((i) => i.amount !== null).slice(0, 8).map((i) => `• ${i.name}: ${formatINR(rupeesToMinor(i.amount!))}`).join("\n");
  const catName = c.ctx.cats.find((x) => x.slug === txn.categorySlug)?.name ?? "";
  return [{
    text: t(lang, "doc.found", { merchant: r.merchant ?? "?", date: shortDate(date), lines: lines ? lines + "\n" : "", amt: formatINR(txn.amountMinor), tax: r.tax ? t(lang, "doc.tax", { tax: formatINR(rupeesToMinor(r.tax)) }) : "", cat: catName }),
    buttons: yesNoButtons(id, lang),
  }];
}
