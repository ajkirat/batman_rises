import "server-only";
import { Prisma } from "@/generated/prisma/client";
import { rawDb } from "../db";
import { forBusiness, type TenantDb } from "../tenant-db";
import { CATEGORY_BY_SLUG, ITEM_BY_SLUG, aliasesOf, seedCategories, slugify } from "../catalog";
import { encrypt, phoneHash } from "../crypto";
import { normalize } from "../text";
import type { Account, CategoryKind, InputMethod, PartyKind, PaymentMode, Role, TxnMeta, TxnType } from "../domain";
import type { DateStr } from "../dates";
import { buildPostings, reversePostings, type PostingLine } from "../postings";
import { learnHabits, learnItems, type Habit, type ItemKnowledge } from "../nlu/memory";
import type { PartyInfo, Resolved } from "./validate";
import type { TxnRow } from "./analytics";
import type { Target } from "../nlu/schema";

export type Actor = { id: string | null; name: string | null; channel: "whatsapp" | "dashboard" | "system" };
export type Provenance = {
  language: string | null;
  method: InputMethod;
  confirmation: "AUTO" | "USER_CONFIRMED" | "DASHBOARD";
  sourceMessageId?: string | null;
  sourceIndex?: number;
  documentId?: string | null;
};

type Tx = Prisma.TransactionClient | TenantDb;
type AnyDb = TenantDb;

const asDate = (d: DateStr) => new Date(`${d}T00:00:00.000Z`);
export const dateStr = (d: Date): DateStr => d.toISOString().slice(0, 10);
export const nameKey = (s: string): string => normalize(s).replace(/\s+/g, "");

// ---------------------------------------------------------------------------------------------------------------------------------
// Business and member creation (not tenant-scoped: the business does not exist yet)

export async function createBusiness(o: { name: string; type: string; language: string | null; ownerName: string; ownerPhone: string; city?: string | null }) {
  const cats = seedCategories(o.type);
  const hash = phoneHash(o.ownerPhone);
  return rawDb.$transaction(async (tx) => {
    const taken = await tx.member.findUnique({ where: { phoneHash: hash } });
    if (taken) throw new Error("This phone number already belongs to a business");
    const business = await tx.business.create({
      data: {
        name: o.name, type: o.type, city: o.city ?? null, preferredLanguage: o.language,
        categories: { create: cats.map((c) => ({ slug: c.slug, name: c.name, kind: c.kind, aliases: c.aliases })) },
      },
    });
    const owner = await tx.member.create({ data: { businessId: business.id, role: "OWNER", name: o.ownerName, phoneHash: hash, phoneEnc: encrypt(o.ownerPhone), lastLanguage: o.language } });
    await tx.auditLog.create({ data: { businessId: business.id, actorId: owner.id, actorName: owner.name, channel: "system", action: "business.created", entityType: "Business", entityId: business.id, after: { type: o.type } } });
    return { business, owner };
  });
}

export async function addMember(db: AnyDb, o: { name: string; phone: string; role: Role }, actor: Actor) {
  const hash = phoneHash(o.phone);
  const taken = await rawDb.member.findUnique({ where: { phoneHash: hash }, select: { id: true, active: true, role: true, name: true } });
  if (taken) {
    // someone removed from this same shop can be added back; a number in use anywhere else is refused
    const mine = !taken.active ? await db.member.findFirst({ where: { id: taken.id } }) : null;
    if (!mine) throw new Error("This phone number already belongs to a business");
    const back = await db.member.update({ where: { id: taken.id }, data: { active: true, role: o.role, name: o.name } });
    await audit(db, actor, "member.added", "Member", back.id, null, { role: o.role, name: o.name, returning: true });
    return back;
  }
  const m = await db.member.create({ data: { businessId: "", name: o.name, role: o.role, phoneHash: hash, phoneEnc: encrypt(o.phone) } });
  await audit(db, actor, "member.added", "Member", m.id, null, { role: o.role, name: o.name });
  return m;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Audit

export async function audit(db: Tx, actor: Actor, action: string, entityType: string, entityId: string | null, before: unknown, after: unknown) {
  await (db as AnyDb).auditLog.create({
    data: { businessId: "", actorId: actor.id, actorName: actor.name, channel: actor.channel, action, entityType, entityId, before: (before ?? undefined) as Prisma.InputJsonValue | undefined, after: (after ?? undefined) as Prisma.InputJsonValue | undefined },
  });
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Categories and parties

export async function ensureCategory(db: Tx, slug: string): Promise<{ id: string; slug: string; name: string; kind: CategoryKind }> {
  const d = db as AnyDb;
  const found = await d.category.findFirst({ where: { slug } });
  if (found) return found;
  // An item slug (milk) belongs to its broad category (groceries): never create a category per item.
  const itemGroup = ITEM_BY_SLUG.get(slug)?.group;
  if (itemGroup && itemGroup !== slug) return ensureCategory(db, itemGroup);
  const item = CATEGORY_BY_SLUG.get(slug);
  if (!item) throw new Error(`Unknown category ${slug}`);
  return d.category.create({ data: { businessId: "", slug: item.slug, name: item.names.en, kind: item.kind, aliases: aliasesOf(item) } });
}

export async function addCustomCategory(db: AnyDb, o: { name: string; kind: CategoryKind; parentName?: string | null }, actor: Actor): Promise<{ created: boolean; name: string }> {
  const slug = slugify(o.name);
  const existing = await db.category.findFirst({ where: { slug } });
  if (existing) return { created: false, name: existing.name };
  let parentId: string | null = null;
  if (o.parentName) {
    const pk = slugify(o.parentName);
    const parent = (await db.category.findFirst({ where: { slug: pk } })) ?? (await db.category.findFirst({ where: { name: { contains: o.parentName, mode: "insensitive" } } }));
    parentId = parent?.id ?? null;
  }
  const c = await db.category.create({ data: { businessId: "", slug, name: o.name, kind: o.kind, parentId, isCustom: true, aliases: [normalize(o.name)] } });
  await audit(db, actor, "category.created", "Category", c.id, null, { name: o.name, kind: o.kind });
  return { created: true, name: c.name };
}

export async function ensureParty(db: Tx, name: string, kind: PartyKind): Promise<{ id: string; name: string; kind: PartyKind }> {
  const d = db as AnyDb;
  const key = nameKey(name);
  const found = await d.party.findFirst({ where: { nameKey: key, kind } });
  if (found) return found;
  return d.party.create({ data: { businessId: "", kind, name: name.trim().slice(0, 80), nameKey: key } });
}

export async function addAlias(db: AnyDb, partyId: string, alias: string, actor: Actor) {
  const p = await db.party.findFirst({ where: { id: partyId } });
  if (!p) return;
  const a = normalize(alias);
  if (!a || p.aliases.includes(a) || nameKey(p.name) === nameKey(a)) return;
  await db.party.update({ where: { id: p.id }, data: { aliases: [...p.aliases, a] } });
  await audit(db, actor, "party.alias_added", "Party", p.id, null, { alias: a });
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Recording

export type Saved = { id: string; seq: number; created: boolean };

/** Write one validated transaction with its postings. A repeat of the same WhatsApp message line returns the existing record instead of a second one. */
export async function recordTransaction(db: AnyDb, r: Resolved, actor: Actor, prov: Provenance, extra: { supersedesId?: string | null } = {}): Promise<Saved> {
  try {
    return await db.$transaction(async (tx) => saveInTx(tx as unknown as AnyDb, r, actor, prov, extra));
  } catch (e) {
    if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002" && prov.sourceMessageId) {
      const ex = await db.transaction.findFirst({ where: { sourceMessageId: prov.sourceMessageId, sourceIndex: prov.sourceIndex ?? 0 }, select: { id: true, seq: true } });
      if (ex) return { ...ex, created: false };
    }
    throw e;
  }
}

async function saveInTx(tx: AnyDb, r: Resolved, actor: Actor, prov: Provenance, extra: { supersedesId?: string | null }): Promise<Saved> {
  const biz = await tx.business.update({ where: { id: "" }, data: { txnCounter: { increment: 1 } }, select: { txnCounter: true } });
  const cat = r.categorySlug ? await ensureCategory(tx, r.categorySlug) : null;
  let partyId = r.partyId;
  if (!partyId && r.partyName) {
    const kind = r.partyKind ?? "OTHER";
    partyId = (await ensureParty(tx, r.partyName, kind)).id;
  }
  const lines = buildPostings({ type: r.type, amountMinor: r.amountMinor, paymentMode: r.paymentMode, partyId, meta: r.meta });
  const t = await tx.transaction.create({
    data: {
      businessId: "", seq: biz.txnCounter, type: r.type, status: "CONFIRMED", amountMinor: r.amountMinor, categoryId: cat?.id ?? null,
      description: r.description, txnDate: asDate(r.date), txnTime: r.time, paymentMode: r.paymentMode, partyId, counterpartyName: r.partyName,
      notes: r.notes, inputLanguage: prov.language, inputMethod: prov.method, confidence: r.confidence, confirmation: prov.confirmation,
      meta: r.meta as Prisma.InputJsonValue, sourceMessageId: prov.sourceMessageId ?? null, sourceIndex: prov.sourceIndex ?? 0, documentId: prov.documentId ?? null,
      supersedesId: extra.supersedesId ?? null, createdById: actor.id,
      postings: { create: lines.map((l) => postingRow(tx.$businessId, l, r.date)) },
    },
    select: { id: true, seq: true },
  });
  await audit(tx, actor, "transaction.created", "Transaction", t.id, null, { seq: t.seq, type: r.type, amountMinor: r.amountMinor, category: r.categorySlug, date: r.date, partyId, method: prov.method });
  return { ...t, created: true };
}

const postingRow = (bid: string, l: PostingLine, date: DateStr) => ({ businessId: bid, account: l.account as Account, debitMinor: l.debitMinor, creditMinor: l.creditMinor, partyId: l.partyId ?? null, txnDate: asDate(date) });

// ---------------------------------------------------------------------------------------------------------------------------------
// Reversal and replacement. Nothing is deleted: the original stays, marked REVERSED, and a mirror-image entry cancels it in the ledger.

export class LedgerError extends Error {}

async function reverseInTx(tx: AnyDb, id: string, actor: Actor, reason: string | null) {
  const orig = await tx.transaction.findFirst({ where: { id, status: "CONFIRMED", reversesId: null }, include: { postings: true } });
  if (!orig) throw new LedgerError("not_reversible");
  const flipped = await tx.transaction.updateMany({ where: { id, status: "CONFIRMED" }, data: { status: "REVERSED", reversedAt: new Date() } });
  if (flipped.count !== 1) throw new LedgerError("not_reversible");
  const biz = await tx.business.update({ where: { id: "" }, data: { txnCounter: { increment: 1 } }, select: { txnCounter: true } });
  const lines = reversePostings(orig.postings.map((p) => ({ account: p.account as Account, debitMinor: p.debitMinor, creditMinor: p.creditMinor, partyId: p.partyId })));
  const rev = await tx.transaction.create({
    data: {
      businessId: "", seq: biz.txnCounter, type: orig.type, status: "CONFIRMED", amountMinor: orig.amountMinor, categoryId: orig.categoryId,
      description: `Reversal of #${orig.seq}${reason ? `: ${reason}` : ""}`, txnDate: orig.txnDate, paymentMode: orig.paymentMode, partyId: orig.partyId,
      inputMethod: "TEXT", confirmation: "USER_CONFIRMED", meta: orig.meta as Prisma.InputJsonValue, reversesId: orig.id, createdById: actor.id,
      postings: { create: lines.map((l) => postingRow(tx.$businessId, l, dateStr(orig.txnDate))) },
    },
    select: { id: true, seq: true },
  });
  await audit(tx, actor, "transaction.reversed", "Transaction", orig.id, { status: "CONFIRMED", seq: orig.seq, amountMinor: orig.amountMinor }, { status: "REVERSED", reversalId: rev.id, reason });
  return orig;
}

export async function reverseTransaction(db: AnyDb, id: string, actor: Actor, reason: string | null = null) {
  return db.$transaction(async (tx) => reverseInTx(tx as unknown as AnyDb, id, actor, reason));
}

/** Change an entry: reverse it and record the corrected one, linked, in a single database transaction. Both stay visible in the history. */
export async function replaceTransaction(db: AnyDb, id: string, next: Resolved, actor: Actor, prov: Provenance): Promise<Saved> {
  return db.$transaction(async (tx) => {
    const t = tx as unknown as AnyDb;
    const orig = await reverseInTx(t, id, actor, "corrected");
    const saved = await saveInTx(t, next, actor, { ...prov, sourceMessageId: null }, { supersedesId: orig.id });
    await audit(t, actor, "transaction.corrected", "Transaction", orig.id, { amountMinor: orig.amountMinor, seq: orig.seq }, { replacedBy: saved.id, amountMinor: next.amountMinor });
    return saved;
  });
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Reading

export type Filters = { from?: DateStr; to?: DateStr; types?: TxnType[]; categorySlug?: string | null; item?: string | null; partyId?: string | null; minMinor?: number | null; maxMinor?: number | null };

/** Live entries only: reversed originals and their cancelling mirror entries are both left out, so they can never be counted. */
export async function loadRows(db: AnyDb, f: Filters = {}): Promise<TxnRow[]> {
  const rows = await db.transaction.findMany({
    where: {
      status: "CONFIRMED", reversesId: null,
      ...(f.from || f.to ? { txnDate: { ...(f.from ? { gte: asDate(f.from) } : {}), ...(f.to ? { lte: asDate(f.to) } : {}) } } : {}),
      ...(f.types ? { type: { in: f.types } } : {}),
      ...(f.categorySlug ? { category: { slug: f.categorySlug } } : {}),
      ...(f.item ? { description: { equals: f.item, mode: "insensitive" as const } } : {}),
      ...(f.partyId ? { partyId: f.partyId } : {}),
      ...(f.minMinor != null || f.maxMinor != null ? { amountMinor: { ...(f.minMinor != null ? { gte: f.minMinor } : {}), ...(f.maxMinor != null ? { lte: f.maxMinor } : {}) } } : {}),
    },
    include: { category: { select: { slug: true, name: true } }, party: { select: { id: true, name: true } } },
    orderBy: [{ txnDate: "asc" }, { seq: "asc" }],
  });
  return rows.map((r) => ({
    id: r.id, seq: r.seq, type: r.type as TxnType, amountMinor: r.amountMinor, date: dateStr(r.txnDate), paymentMode: r.paymentMode as PaymentMode,
    categorySlug: r.category?.slug ?? null, categoryName: r.category?.name ?? null, partyId: r.party?.id ?? null, partyName: r.party?.name ?? r.counterpartyName ?? null,
    description: r.description, meta: (r.meta ?? {}) as TxnMeta, createdAt: r.createdAt,
  }));
}

export type Balances = { cashMinor: number; bankMinor: number; receivableMinor: number; payableMinor: number; employeeAdvanceMinor: number; loanMinor: number };

export async function balances(db: AnyDb, asOf?: DateStr): Promise<Balances> {
  const biz = await db.business.findFirst({ select: { openingCashMinor: true, openingBankMinor: true } });
  const g = await db.posting.groupBy({ by: ["account"], where: asOf ? { txnDate: { lte: asDate(asOf) } } : {}, _sum: { debitMinor: true, creditMinor: true } });
  const net = (a: Account) => {
    const x = g.find((r) => r.account === a);
    return (x?._sum.debitMinor ?? 0) - (x?._sum.creditMinor ?? 0);
  };
  return {
    cashMinor: (biz?.openingCashMinor ?? 0) + net("CASH"),
    bankMinor: (biz?.openingBankMinor ?? 0) + net("BANK"),
    receivableMinor: net("RECEIVABLE"),
    payableMinor: 0 - net("PAYABLE"),
    employeeAdvanceMinor: net("EMPLOYEE_ADVANCE"),
    loanMinor: 0 - net("LOAN"),
  };
}

/** Every person with what they owe us and what we owe them, from the ledger. */
export async function loadParties(db: AnyDb): Promise<PartyInfo[]> {
  const [parties, g] = await Promise.all([
    db.party.findMany({ orderBy: { createdAt: "asc" } }),
    db.posting.groupBy({ by: ["partyId", "account"], where: { partyId: { not: null }, account: { in: ["RECEIVABLE", "PAYABLE"] } }, _sum: { debitMinor: true, creditMinor: true } }),
  ]);
  return parties.map((p) => {
    const net = (a: Account) => {
      const x = g.find((r) => r.partyId === p.id && r.account === a);
      return (x?._sum.debitMinor ?? 0) - (x?._sum.creditMinor ?? 0);
    };
    return { id: p.id, name: p.name, kind: p.kind as PartyKind, aliases: p.aliases, receivableMinor: net("RECEIVABLE"), payableMinor: 0 - net("PAYABLE") };
  });
}

export async function categoryStats(db: AnyDb, today: DateStr): Promise<Record<string, { avgMinor: number; n: number }>> {
  const since = new Date(asDate(today).getTime() - 90 * 86_400_000);
  const rows = await db.transaction.findMany({
    where: { status: "CONFIRMED", reversesId: null, type: { in: ["PURCHASE", "EXPENSE"] }, txnDate: { gte: since }, categoryId: { not: null } },
    select: { amountMinor: true, category: { select: { slug: true } } },
  });
  const m: Record<string, { sum: number; n: number }> = {};
  for (const r of rows) {
    const k = r.category!.slug;
    m[k] = { sum: (m[k]?.sum ?? 0) + r.amountMinor, n: (m[k]?.n ?? 0) + 1 };
  }
  return Object.fromEntries(Object.entries(m).map(([k, v]) => [k, { avgMinor: Math.round(v.sum / v.n), n: v.n }]));
}

/** What this shop's own entries say about its items: how it decided sale vs expense and category, and what each usually costs. */
export async function itemKnowledge(db: AnyDb, today: DateStr): Promise<ItemKnowledge> {
  const since = new Date(asDate(today).getTime() - 180 * 86_400_000);
  const rows = await db.transaction.findMany({
    where: { status: "CONFIRMED", reversesId: null, reversedAt: null, type: { in: ["INCOME", "EXPENSE", "PURCHASE"] }, partyId: null, description: { not: null }, txnDate: { gte: since } },
    select: { description: true, type: true, amountMinor: true, supersedesId: true, confirmation: true, createdAt: true, category: { select: { slug: true } } },
    orderBy: { createdAt: "desc" }, take: 2000,
  });
  return learnItems(rows.map((r) => ({ description: r.description, type: r.type, amountMinor: r.amountMinor, slug: r.category?.slug ?? null, corrected: !!r.supersedesId || r.confirmation === "USER_CONFIRMED", at: r.createdAt.getTime() })));
}

/** The usual supplier and way of paying for each item, from the last 90 days. */
export async function itemHabits(db: AnyDb, today: DateStr): Promise<Record<string, Habit>> {
  const since = new Date(asDate(today).getTime() - 90 * 86_400_000);
  const rows = await db.transaction.findMany({
    where: { status: "CONFIRMED", reversesId: null, reversedAt: null, type: { in: ["EXPENSE", "PURCHASE"] }, description: { not: null }, txnDate: { gte: since } },
    select: { description: true, paymentMode: true, partyId: true }, orderBy: { createdAt: "desc" }, take: 1500,
  });
  return learnHabits(rows);
}

/** Was the same thing recorded in the last few minutes, by a different message? */
export async function recentDuplicate(db: AnyDb, r: Resolved, sourceMessageId: string | null, minutes = 10): Promise<{ seq: number } | null> {
  const since = new Date(Date.now() - minutes * 60_000);
  const hit = await db.transaction.findFirst({
    where: {
      status: "CONFIRMED", reversesId: null, type: r.type, amountMinor: r.amountMinor, txnDate: asDate(r.date), createdAt: { gte: since },
      ...(r.categorySlug ? { category: { slug: r.categorySlug } } : {}), ...(r.partyId ? { partyId: r.partyId } : {}),
      ...(sourceMessageId ? { OR: [{ sourceMessageId: null }, { sourceMessageId: { not: sourceMessageId } }] } : {}),
    },
    select: { seq: true },
  });
  return hit;
}

export type FoundTxn = TxnRow & { createdById: string | null };

/** Point at an existing record the way a person would: "the last one", "yesterday's milk", "the 500 one". */
export async function findTargets(db: AnyDb, t: Target, parties: PartyInfo[], limit = 5): Promise<FoundTxn[]> {
  const base = { status: "CONFIRMED" as const, reversesId: null };
  const where: Prisma.TransactionWhereInput = { ...base };
  if (t.date) where.txnDate = asDate(t.date);
  if (t.category) where.category = { slug: t.category };
  if (t.item) where.description = { equals: t.item, mode: "insensitive" };
  if (t.type) where.type = t.type;
  if (t.amount) where.amountMinor = Math.round(t.amount * 100);
  if (t.party) {
    const p = parties.find((x) => nameKey(x.name) === nameKey(t.party!) || x.aliases.includes(normalize(t.party!)));
    if (p) where.partyId = p.id;
  }
  const select = { category: { select: { slug: true, name: true } }, party: { select: { id: true, name: true } } };
  let rows = await db.transaction.findMany({ where, include: select, orderBy: [{ createdAt: "desc" }, { seq: "desc" }], take: t.which === "last" ? 1 : limit });
  if (!rows.length && t.which === "last") rows = await db.transaction.findMany({ where: base, include: select, orderBy: [{ createdAt: "desc" }, { seq: "desc" }], take: 1 });
  return rows.map(toFound);
}

const toFound = (r: any): FoundTxn => ({
  id: r.id, seq: r.seq, type: r.type as TxnType, amountMinor: r.amountMinor, date: dateStr(r.txnDate), paymentMode: r.paymentMode as PaymentMode,
  categorySlug: r.category?.slug ?? null, categoryName: r.category?.name ?? null, partyId: r.party?.id ?? null, partyName: r.party?.name ?? r.counterpartyName ?? null,
  description: r.description, meta: (r.meta ?? {}) as TxnMeta, createdAt: r.createdAt, createdById: r.createdById,
});

/** One live (not reversed, not a reversal) entry by id, or null. */
export async function getLiveTxn(db: AnyDb, id: string): Promise<FoundTxn | null> {
  const r = await db.transaction.findFirst({ where: { id, status: "CONFIRMED", reversesId: null }, include: { category: { select: { slug: true, name: true } }, party: { select: { id: true, name: true } } } });
  return r ? toFound(r) : null;
}

export { forBusiness };
