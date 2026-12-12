import "server-only";
// The channel-agnostic heart of the product. A message arrives (text, a voice transcript or a button tap) and replies leave.
// WhatsApp, a future SMS/Telegram adapter or the tests all talk to this one function; nothing here knows about Meta.
import { Prisma } from "@/generated/prisma/client";
import { BUSINESS_TYPE_BY_KEY, categoryLabel, itemLabel, groupOfWords, inferBusinessType, itemMatchLen } from "../catalog";
import { decrypt, encrypt, hashPin, normalizePhone, phoneHash, verifyPin, waNumber } from "../crypto";
import { rawDb } from "../db";
import { endOfMonth, startOfMonth, todayIn, type DateStr } from "../dates";
import { LANGS, LANG_NAMES, PAYMENT_MODES, type Lang, type PaymentMode, type TxnType } from "../domain";
import { isDue, OVERDUE_DAYS, udhaarBook } from "./udhaar";
import { contribution, spendByCategory } from "./analytics";
import { budgetStatuses, newBudgetAlerts } from "./budgets";
import { clarifyTip, coachOf, featureTip, learn, markUsed, undoStruggle, type Coach, type Feature, type Signals } from "./coach";
import { forBusiness, type TenantDb } from "../tenant-db";
import { yesNo } from "../lang/cues";
import { addressTerm, detectLanguage } from "../lang/detect";
import { t, type MsgKey } from "../lang/messages";
import { findAmounts, formatINR, rupeesToMinor } from "../money";
import { interpret } from "../nlu/interpret";
import { interpretFragment } from "../nlu/fragments";
import { readFollowUp } from "../nlu/followup";
import { cashForecast, readBulkFix, readCorrection, readQuantityOnly, readQueryFollowUp, readRepeat, stripSameWay, type BulkFix } from "../nlu/dialogue";
import { interpretByRules } from "../nlu/rules";
import { incomeFor, inferFromSales, productOf } from "../nlu/products";
import { applyMemory, itemKey, priceKey } from "../nlu/memory";
import { hasCue, looksLikeNarration, readNarration } from "../nlu/teach";
import { blankDraft, type Draft, type Interpretation, type QuerySpec, type Target } from "../nlu/schema";
import { addDays, PERIOD_NAMES, resolvePeriod, shortDate, type Period } from "../dates";
import { cardForPeriod } from "./summary-card";
import { normalize } from "../text";
import {
  addCustomCategory, addMember, ensureCategory, balances, getLiveTxn, loadParties, createBusiness, findTargets, loadRows, LedgerError, recordTransaction, replaceTransaction, reverseTransaction, audit,
  type Actor, type FoundTxn,
} from "./ledger";
import { udhaarTemplate } from "../channels/whatsapp";
import { receiveDocument, type DocPending } from "./documents";
import { invalidateLearning, loadContext, recentTxns, validationCtx, vocabMemory, type BizContext } from "./context";
import { can, needsStepUp, QUERY_NEEDS_FULL } from "./permissions";
import { MODE_LABEL, TYPE_LABEL } from "../lang/messages";
import { labelFor, optTitle, renderQuestion, renderRecorded, runQuery, shortLine, yesNoButtons, type OutMsg, type SavedItem } from "./respond";
import { findCategory, findParty, normalizeType, validateDraft, type Question, type Resolved } from "./validate";

export type Inbound = {
  /** Sender's phone number, any format */
  from: string;
  /** Channel message id, used for idempotency */
  messageId: string | null;
  method: "TEXT" | "VOICE" | "IMAGE" | "DOCUMENT";
  /** Typed text, or the transcript of a voice note */
  text: string | null;
  /** Id of the button or list row tapped, when the message is a tap */
  buttonId?: string | null;
  /** Profile name from the channel, used only to name a new owner */
  name?: string | null;
  /** Downloaded bytes of a photo / PDF (never stored on the message log) */
  media?: { bytes: Buffer; mime: string } | null;
};

export type Deps = {
  /** Returns a one-time dashboard sign-in URL for this member, or null when the dashboard is not configured */
  dashboardUrl?: (m: { id: string; businessId: string }) => Promise<string | null>;
  now?: Date;
  /** Work that does not have to finish before the reply is sent (logging). The caller awaits these after sending. Without it they are awaited before returning. */
  after?: (p: Promise<unknown>) => void;
  /** Filled with milliseconds spent in each stage, for timing logs */
  timings?: Record<string, number>;
};

type Member = NonNullable<Awaited<ReturnType<typeof findMember>>>;
const findMember = (phone: string) => rawDb.member.findUnique({ where: { phoneHash: phoneHash(phone) }, include: { business: true } });

const PENDING_MINUTES = 30;
const PIN_TRIES = 5;
const PIN_LOCK_MINUTES = 15;
const OWNER_ONLY_TYPES = new Set<TxnType>(["OWNER_WITHDRAWAL", "OWNER_INVESTMENT", "LOAN_RECEIVED", "LOAN_REPAYMENT"]);

// ---------------------------------------------------------------------------------------------------------------------------------
// Pending-action payloads (stored as JSON; a person's answer may come minutes later, or from a different webhook worker)

type Item = { draft: Draft; idx: number; skip: string[]; asked?: boolean };
type Batch = { msgId: string | null; method: Inbound["method"]; lang: Lang; queue: Item[]; asked?: string[]; /** what they typed, kept while one entry waits for an answer so the next message can be joined to it */ srcText?: string };
type ClarifyP = Batch & { current: { item: Item; question: Question } };
type ConfirmP = Batch & { current: { item: Item; txn: Resolved; reason: string; alt?: Resolved } };
type Change = NonNullable<Interpretation["edit"]>["change"];
type EditP = { mode: "edit" | "undo"; candidates: string[]; change: Change | null; lang: Lang };
type PhoneP = { phoneFor: string };
type TeamP = { teamRole: "MANAGER" | "ACCOUNTANT" | "STAFF" };
const TEAM_ROLES = ["STAFF", "ACCOUNTANT", "MANAGER"] as const;
type TypedAmountP = { editAmount?: string; budgetFor?: string; recNew?: string; recOnce?: string; cashCount?: boolean };
type ReverseP = { txnId: string; lang: Lang };
type EditConfirmP = { txnId: string; next: Resolved; lang: Lang };
type Learn = { slug: string; alias: string };
type StepUpP = { action: "set_pin" } | { action: "edit"; txnId: string; next: Resolved; learn?: Learn | null } | { action: "undo"; txnId: string; more?: string[] };

type Env = {
  db: TenantDb;
  biz: Member["business"];
  member: Member;
  actor: Actor;
  lang: Lang;
  today: DateStr;
  now: Date;
  ctx: BizContext;
  hints: boolean;
  text: string | null;
  deps: Deps;
};

const json = (v: unknown) => v as unknown as Prisma.InputJsonValue;
const capitalize = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// ---------------------------------------------------------------------------------------------------------------------------------

export async function handleMessage(inb: Inbound, deps: Deps = {}): Promise<OutMsg[]> {
  const now = deps.now ?? new Date();
  let lang: Lang = "en";
  const t0 = Date.now();
  const tm = (k: string, since: number) => { if (deps.timings) deps.timings[k] = Date.now() - since; };
  const later: Promise<unknown>[] = [];
  const defer = (p: Promise<unknown>) => { p.catch((e) => console.error("deferred write failed:", e)); later.push(p); };
  try {
    const member = await findMember(inb.from);
    tm("member", t0);
    if (!member) return (await customerReply(inb)) ?? (await onboard(inb, now));
    if (!member.active) return [{ text: t("en", "unregistered") }];
    const biz = member.business;
    const db = forBusiness(biz.id);
    const today = todayIn(biz.timezone, now);
    const text = inb.text?.trim() || null;

    const det = text ? detectLanguage(text) : null;
    lang = ((biz.preferredLanguage as Lang | null) ?? det?.lang ?? (member.lastLanguage as Lang | null) ?? "en") as Lang;
    const addr = text ? addressTerm(text) : null;
    if ((det?.lang && det.lang !== member.lastLanguage) || (addr && addr !== member.address)) {
      defer(db.member.update({ where: { id: member.id }, data: { ...(det?.lang ? { lastLanguage: det.lang } : {}), ...(addr ? { address: addr } : {}) } }));
      if (addr) member.address = addr;
    }

    const t1 = Date.now();
    const pending = await openPending(db, member.id, now);
    const sensitive = pending?.kind === "STEP_UP";
    defer(db.message.create({ data: { businessId: "", memberId: member.id, direction: "IN", waMessageId: inb.messageId, kind: inb.buttonId ? "button" : inb.method.toLowerCase(), language: det?.lang ?? null, textEnc: !sensitive && text ? encrypt(text) : null } }));

    const [ctx, outCount] = await Promise.all([loadContext(db, { today, businessType: biz.type, vocab: (biz.settings as { vocab?: unknown } | null)?.vocab, key: biz.id }), db.message.count({ where: { direction: "OUT" }, take: 8 })]);
    const hints = outCount < 8;
    tm("context", t1);
    const t2 = Date.now();
    const env: Env = { db, biz, member, actor: { id: member.id, name: member.name, channel: "whatsapp" }, lang, today, now, ctx, hints, text, deps };

    // features they have found on their own (so we never tip about those)
    const used: Feature | null = inb.method === "IMAGE" || inb.method === "DOCUMENT" ? "photo" : inb.method === "VOICE" ? "voice" : inb.buttonId === "a:udhaar" ? "udhaar" : inb.buttonId === "a:plan" ? "plan" : null;
    if (used) await useFeature(env, used);

    let out: OutMsg[] | null = null;
    if (inb.buttonId && /^[am]:/.test(inb.buttonId)) out = await handleAction(env, inb.buttonId);
    else if (pending) out = await answerPending(env, pending, inb);
    else if (inb.buttonId) out = [{ text: t(lang, "stale") }];
    if (out === null && pending?.kind === "CLARIFY" && text) {
      // not an answer to the question above, but maybe the next piece of the same entry ("250", then "tea powder")
      const joined = await joinWithQuestion(env, pending, text);
      if (joined) { env.text = joined; out = await handleNew(env, { ...inb, text: joined }); }
    }
    if (out === null) out = await handleNew(env, inb);

    if (!(inb.buttonId && /^a:rec/.test(inb.buttonId))) out.push(...(await dueRecurringPrompts(env)));
    if (inb.method === "VOICE" && text) out.unshift({ text: t(env.lang, "voice.heard", { text }) });
    tm("engine", t2);
    defer(logOut(db, member.id, out, env.lang));
    if (!deps.after) await Promise.all(later);
    else for (const p of later) deps.after(p);
    tm("total", t0);
    return out;
  } catch (e) {
    console.error("handleMessage failed:", e);
    return [{ text: t(lang, "error") }];
  }
}

async function logOut(db: TenantDb, memberId: string, out: OutMsg[], lang: Lang) {
  if (!out.length) return;
  await db.message.createMany({ data: out.map((o) => ({ businessId: "", memberId, direction: "OUT", kind: "text", language: lang, textEnc: encrypt(o.text) })) });
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Onboarding: a number we do not know gets a business straight away, with no questions. The kind of business is learned from what they record.

const STOP_WORDS = /^\s*(stop|unsubscribe|cancel|no more|band|ruko|रुको|बंद|ನಿಲ್ಲಿಸಿ|ఆపండి|നിർത്തൂ)\W*$/i;

/**
 * A customer who got an automatic reminder may reply. STOP ends their reminders; anything else gets a short, polite explanation. They are never
 * signed up as a new shop by accident (only "START" does that).
 */
async function customerReply(inb: Inbound): Promise<OutMsg[] | null> {
  const text = inb.text?.trim() ?? "";
  if (!inb.from || /^\s*start\W*$/i.test(text)) return null;
  const hash = phoneHash(inb.from);
  const parties = await rawDb.party.findMany({ where: { phoneHash: hash }, select: { id: true, businessId: true, business: { select: { preferredLanguage: true } } } });
  if (!parties.length) return null;
  const lang = ((parties[0].business.preferredLanguage as Lang | null) ?? detectLanguage(text).lang ?? "en") as Lang;
  if (STOP_WORDS.test(text)) {
    await rawDb.party.updateMany({ where: { phoneHash: hash }, data: { remindOptOut: true } });
    for (const p of parties) await rawDb.auditLog.create({ data: { businessId: p.businessId, actorId: null, actorName: "customer", channel: "whatsapp", action: "udhaar.optout", entityType: "Party", entityId: p.id } });
    return [{ text: t(lang, "cust.stop_ok") }];
  }
  return [{ text: t(lang, "cust.info") }];
}

async function onboard(inb: Inbound, _now: Date): Promise<OutMsg[]> {
  const text = inb.text?.trim() ?? "";
  const det = text ? detectLanguage(text) : null;
  const lang = (det?.lang ?? "en") as Lang;
  if (process.env.ALLOW_SIGNUP === "0") return [{ text: t(lang, "unregistered") }];
  const { owner } = await createBusiness({ name: "My business", type: "other", language: null, ownerName: inb.name?.trim() || "Owner", ownerPhone: inb.from });
  await rawDb.member.update({ where: { id: owner.id }, data: { lastLanguage: lang } });
  return [
    { text: t(lang, "onb.done") },
    { text: t(lang, "tour.intro"), buttons: [{ id: "a:tour:1", title: t(lang, "btn.tour_start") }, { id: "a:menu", title: t(lang, "btn.skip") }] },
  ];
}

/** Quietly learn what kind of business this is from what it buys, so its sales lines and hints fit. Never asks, never announces. */
async function learnBusinessType(env: Env) {
  if (env.biz.type !== "other") return;
  const rows = await env.db.transaction.findMany({ where: { status: "CONFIRMED", reversesId: null, description: { not: null } }, select: { description: true }, take: 60, orderBy: { createdAt: "desc" } });
  if (rows.length < 2) return;
  const seen = rows.map((r) => groupOfWords(r.description!)?.item.slug).filter((x): x is string => !!x);
  const type = inferBusinessType(seen) ?? inferFromSales(rows.map((r) => r.description!));
  if (!type) return;
  await rawDb.business.update({ where: { id: env.biz.id }, data: { type } });
  env.biz.type = type;
  const bt = BUSINESS_TYPE_BY_KEY.get(type)!;
  for (const slug of bt.income) await ensureCategory(env.db, slug).catch(() => undefined);
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Pending actions

async function openPending(db: TenantDb, memberId: string, now: Date) {
  const p = await db.pendingAction.findFirst({ where: { memberId, status: "OPEN" }, orderBy: { createdAt: "desc" } });
  if (!p) return null;
  if (p.expiresAt < now) {
    await db.pendingAction.updateMany({ where: { memberId, status: "OPEN" }, data: { status: "EXPIRED" } });
    return null;
  }
  return p;
}

async function createPending(env: Env, kind: "CONFIRM_DOCUMENT" | "CONFIRM_TXNS" | "CLARIFY" | "CONFIRM_EDIT" | "CONFIRM_REVERSAL" | "STEP_UP", payload: unknown): Promise<string> {
  await env.db.pendingAction.updateMany({ where: { memberId: env.member.id, status: "OPEN" }, data: { status: "CANCELLED" } });
  const p = await env.db.pendingAction.create({ data: { businessId: "", memberId: env.member.id, kind, payload: json(payload), expiresAt: new Date(env.now.getTime() + PENDING_MINUTES * 60_000) } });
  return p.id;
}

/** Take the pending action exactly once, even if the same answer arrives twice. */
async function claim(env: Env, id: string): Promise<boolean> {
  const r = await env.db.pendingAction.updateMany({ where: { id, status: "OPEN" }, data: { status: "DONE" } });
  return r.count === 1;
}

type Answer = { kind: "yes" } | { kind: "no" } | { kind: "option"; i: number } | { kind: "text"; text: string };

function parseAnswer(inb: Inbound, pendingId: string): Answer | "stale" {
  if (inb.buttonId) {
    const [k, pid, i] = inb.buttonId.split(":");
    if (pid !== pendingId) return "stale";
    if (k === "y") return { kind: "yes" };
    if (k === "n") return { kind: "no" };
    if (k === "q" || k === "e") return { kind: "option", i: Number(i) };
    return "stale";
  }
  const text = inb.text?.trim() ?? "";
  const yn = yesNo(text);
  if (yn) return { kind: yn };
  if (/^\d$/.test(text) && Number(text) >= 1) return { kind: "option", i: Number(text) - 1 };
  return { kind: "text", text };
}

/** Returns replies, or null when the message is not an answer and should be treated as something new. */
async function answerPending(env: Env, p: { id: string; kind: string; payload: Prisma.JsonValue }, inb: Inbound): Promise<OutMsg[] | null> {
  const a = parseAnswer(inb, p.id);
  if (a === "stale") return [{ text: t(env.lang, "stale") }];
  const payload = p.payload as never;
  switch (p.kind) {
    case "CLARIFY":
      if ((payload as TeamP).teamRole) return answerTeam(env, p.id, payload as TeamP, inb);
      if ((payload as { phoneFor?: string }).phoneFor) return answerPhone(env, p.id, payload as PhoneP, inb);
      if ((payload as TypedAmountP).budgetFor || (payload as TypedAmountP).editAmount || (payload as TypedAmountP).cashCount || (payload as TypedAmountP).recNew || (payload as TypedAmountP).recOnce) return answerTypedAmount(env, p.id, payload as TypedAmountP, inb);
      return answerClarify(env, p.id, payload as ClarifyP, a, inb);
    case "CONFIRM_TXNS": return answerConfirm(env, p.id, payload as ConfirmP, a);
    case "CONFIRM_EDIT": return answerEditPick(env, p.id, payload as EditP, a);
    case "CONFIRM_REVERSAL": return a.kind === "yes" || a.kind === "no" ? answerReversal(env, p.id, payload as ReverseP, a.kind) : null;
    case "CONFIRM_DOCUMENT": return answerDocument(env, p.id, payload as DocPending, a);
    case "STEP_UP": return answerStepUp(env, p.id, payload as StepUpP, a, inb);
    default: return null;
  }
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Recording

type Ready = { txn: Resolved; idx: number; asked: boolean };

async function runBatch(env: Env, batch: Batch, ready: Ready[] = []): Promise<OutMsg[]> {
  const out: OutMsg[] = [];
  const vctx = validationCtx(env.ctx, { today: env.today, stepUpThresholdMinor: env.biz.stepUpThresholdMinor, text: batch.queue.length ? env.text : null, recent: await recentTxns(env.db), sourceMessageId: batch.msgId });
  // answers to questions come from buttons or one-word replies: the amount check applies only to what was typed in the original message
  if (batch.queue.some((i) => i.asked)) vctx.grounded = null;
  const deny = () => out.push({ text: t(env.lang, "perm.denied") });
  // Everything that is clear is saved now; items that need an answer wait, and are asked one at a time, in the order they were said.
  const blocked: { item: Item; o: Exclude<ReturnType<typeof validateDraft>, { status: "ready" }> }[] = [];
  while (batch.queue.length) {
    const item = batch.queue.shift()!;
    const o = validateDraft(item.draft, vctx, item.skip);
    if (o.status !== "ask" && OWNER_ONLY_TYPES.has(o.txn.type) && !can(env.member.role, "owner_money")) { deny(); continue; }
    if (o.status === "ready") ready.push({ txn: o.txn, idx: item.idx, asked: !!item.asked });
    else blocked.push({ item, o });
  }
  out.push(...(await flush(env, batch, ready)));
  if (!blocked.length) return out;
  const { item, o } = blocked[0];
  batch.queue = blocked.slice(1).map((b) => b.item);
  if (o.status === "ask") {
    batch.asked = [...(batch.asked ?? []), o.question.kind]; // remembered so a gentle tip can follow once it is recorded
    const id = await createPending(env, "CLARIFY", { ...batch, current: { item: { ...item, draft: o.draft }, question: o.question } } satisfies ClarifyP);
    out.push(renderQuestion(o.question, id, env.lang));
  } else {
    const id = await createPending(env, "CONFIRM_TXNS", { ...batch, current: { item, txn: o.txn, reason: o.reason, ...(o.alt ? { alt: o.alt } : {}) } } satisfies ConfirmP);
    const params: Record<string, string | number> = { ...o.params, line: shortLine({ ...o.txn, categoryName: env.ctx.cats.find((c) => c.slug === o.txn.categorySlug)?.name ?? null }, env.lang, env.today) };
    if (typeof params.date === "string") params.date = shortDate(params.date);
    if (o.reason === "unusual") params.cat = categoryLabel(String(o.params.cat), env.ctx.cats.find((c) => c.slug === o.params.cat)?.name ?? "", env.lang);
    out.push({ text: t(env.lang, `confirm.${o.reason === "ungrounded" ? "checkamt" : o.reason}` as MsgKey, params), buttons: yesNoButtons(id, env.lang) });
  }
  return out;
}

/** A plain item with an amount can be a sale or an expense, so one tap flips a wrong guess. Entries with a person or special type do not get it. */
const flippable = (x: { type: string; description: string | null; partyId: string | null; partyName: string | null }) =>
  !!x.description && (itemMatchLen(x.description) === 0 || !!productOf(x.description)) && !x.partyId && !x.partyName && ["INCOME", "EXPENSE", "PURCHASE"].includes(x.type);

async function flush(env: Env, batch: Batch, ready: Ready[]): Promise<OutMsg[]> {
  if (!ready.length) return [];
  const saved: SavedItem[] = [];
  const ids: string[] = [];
  for (const r of ready) {
    const s = await recordTransaction(env.db, r.txn, env.actor, {
      language: batch.lang, method: batch.method, confirmation: r.asked ? "USER_CONFIRMED" : "AUTO", sourceMessageId: batch.msgId, sourceIndex: r.idx,
    });
    saved.push({ ...r.txn, seq: s.seq, categoryName: env.ctx.cats.find((c) => c.slug === r.txn.categorySlug)?.name ?? null });
    ids.push(s.id);
  }
  const dates = saved.map((s) => s.date).sort();
  const dayRows = await loadRows(env.db, { from: dates[0], to: dates[dates.length - 1] });
  const text = renderRecorded(saved, dayRows, { lang: env.lang, addr: env.member.address, today: env.today, showHints: env.hints });
  const list = ids.slice(-6).join(",");
  // Everything after the first message is a tap: undo, fix, or open the menu.
  const first = ready[0].txn;
  const settlement = ids.length === 1 && (first.type === "CUSTOMER_PAYMENT" || first.type === "SUPPLIER_PAYMENT") && first.paymentMode === "CASH";
  const buttons = ids.length === 1 && !first.categorySlug
    ? [{ id: `a:undo:${list}`, title: t(env.lang, "btn.undo") }, ...(settlement ? [{ id: `a:mode:${ids[0]}:UPI`, title: t(env.lang, "btn.by_upi") }] : []), { id: "a:menu", title: t(env.lang, "btn.menu") }]
    : ids.length === 1
    ? [{ id: `a:undo:${list}`, title: t(env.lang, "btn.undo") }, { id: `a:chg:${ids[0]}`, title: t(env.lang, "btn.change") }, flippable(first) ? { id: `a:flip:${ids[0]}`, title: t(env.lang, first.type === "INCOME" ? "btn.flip_to_exp" : "btn.flip_to_sale") } : { id: "a:menu", title: t(env.lang, "btn.menu") }]
    : [{ id: `a:undo:${list}`, title: t(env.lang, "btn.undo_all") }, { id: `a:fix:${list}`, title: t(env.lang, "btn.fix_one") }, { id: "a:menu", title: t(env.lang, "btn.menu") }];
  const out: OutMsg[] = [{ text, buttons }];
  // Budget warnings go to whoever may see the numbers, and only for entries dated this month
  if (can(env.member.role, "query.full")) {
    const month = env.today.slice(0, 7);
    const touched = saved.filter((x) => x.date.startsWith(month)).map((x) => x.categorySlug);
    if (touched.length) {
      for (const a of await newBudgetAlerts(env.db, env.today, touched)) {
        out.push({ text: t(env.lang, a.kind === "over" ? "bud.over" : "bud.warn", { name: budgetName(env, a.slug), used: formatINR(a.usedMinor), limit: formatINR(a.limitMinor), pct: a.pct }) });
      }
    }
  }
  await learnBusinessType(env);
  out.push(...(await tipAfterRecording(env, batch, saved)));
  return out;
}

async function answerClarify(env: Env, id: string, p: ClarifyP, a: Answer, inb: Inbound): Promise<OutMsg[] | null> {
  invalidateLearning(env.biz.id); // an answer teaches the shop: the next message should already know it
  const { item, question } = p.current;
  const lang = p.lang;
  let patch: Partial<Draft> | null = null;
  let skip: string[] = [];
  if (a.kind === "no") {
    if (!(await claim(env, id))) return [{ text: t(lang, "stale") }];
    return [{ text: t(lang, "cancelled") }, ...(await runBatch(env, p))];
  }
  if (question.options.length && !(a.kind === "text" && question.kind === "amount")) {
    let o = a.kind === "option" ? question.options[a.i] : undefined;
    if (o?.id === "cancel") {
      if (!(await claim(env, id))) return [{ text: t(lang, "stale") }];
      return [{ text: t(lang, "cancelled") }, ...(await runBatch(env, p))];
    }
    if (o?.id === "other") return [{ text: t(lang, "ask.type_name") }]; // keeps the question open; the next typed name answers it
    if (!o && a.kind === "text" && question.kind === "party") {
      const name = a.text.replace(/\s+/g, " ").trim();
      if (name && name.length <= 40 && !/\d/.test(name) && name.split(" ").length <= 4) { patch = { party: name }; skip = []; }
    }
    if (!o && !patch && a.kind === "text") { const w = normalize(a.text); o = question.options.find((x) => normalize(optTitle(x, lang)) === w); }
    if (a.kind === "yes") return [{ text: t(lang, "still_waiting") }];
    if (!o && patch) { /* a typed name answered a party question */ }
    else if (!o) return a.kind === "option" ? [{ text: t(lang, "still_waiting") }] : null;
    if (o) { patch = o.patch; skip = o.skip ?? []; }
  } else if (a.kind === "text") {
    if (question.kind === "amount") {
      const amt = findAmounts(a.text)[0];
      if (!amt) return null;
      // "2 kg" says how much was bought, not what it cost: keep it and ask the price again
      const qty = a.text.match(/^\s*(\d+(?:\.\d+)?)\s*(kg|kgs|kilo|kilos|g|gm|gms|gram|grams|l|ltr|litre|litres|liter|liters|ml|dozen|pcs|pc|piece|pieces|packet|packets|bag|bags|box|boxes)\s*$/i);
      if (qty) patch = { quantity: Number(qty[1]), unit: qty[2].toLowerCase() };
      // a whole new entry ("milk 40") while this one waits for its price is a new entry, not the price
      else if (/\p{L}/u.test(a.text.replace(amt.text, "")) && isCompleteEntry(env, a.text)) return null;
      else patch = { amount: amt.rupees };
    } else if (question.kind === "party") {
      const name = a.text.replace(/\s+/g, " ").trim();
      if (!name || name.length > 40 || /\d/.test(name) || name.split(" ").length > 4) return null;
      patch = { party: name };
    } else return null;
  } else return [{ text: t(lang, "still_waiting") }];
  if (!(await claim(env, id))) return [{ text: t(lang, "stale") }];
  const merged = { ...item.draft, ...patch };
  // the person has just answered a question about this item, so the reading is no longer a guess
  const next: Item = { ...item, draft: { ...merged, confidence: Math.max(merged.confidence, 0.9) }, skip: [...item.skip, ...skip], asked: true };
  env.text = inb.text ?? null;
  return runBatch(env, { ...p, queue: [next, ...p.queue] });
}

async function answerConfirm(env: Env, id: string, p: ConfirmP, a: Answer): Promise<OutMsg[] | null> {
  if (a.kind === "text" || a.kind === "option") return a.kind === "option" ? [{ text: t(p.lang, "still_waiting") }] : null;
  if (!(await claim(env, id))) return [{ text: t(p.lang, "stale") }];
  const { item, txn, alt } = p.current;
  // "Same as usual?" - no means the plain version, not cancelled
  if (a.kind === "no" && alt) return runBatch(env, p, [{ txn: alt, idx: item.idx, asked: true }]);
  // "No" to a doubtful reading: ask what to change instead of throwing the entry away
  if (a.kind === "no" && ["low", "price", "unusual", "ungrounded"].includes(p.current.reason)) {
    const m = txn.meta as { quantity?: number; unit?: string };
    const draft: Draft = { ...item.draft, type: txn.type, amount: txn.amountMinor / 100, category: txn.categorySlug, description: txn.description, date: txn.date, paymentMode: txn.paymentMode, party: txn.partyName, partyKind: txn.partyKind, quantity: m.quantity ?? null, unit: m.unit ?? null, confidence: 0.9 };
    const question: Question = {
      kind: "fix",
      options: [
        { id: "amt", label: "opt.fix_amount", patch: { amount: null }, skip: [p.current.reason] },
        { id: "what", label: "opt.fix_what", patch: { type: null, category: null, ambiguity: null }, skip: [p.current.reason] },
        { id: "cancel", label: "opt.fix_cancel", patch: {} },
      ],
      params: { line: toLine(env, { ...txn, categoryName: env.ctx.cats.find((c) => c.slug === txn.categorySlug)?.name ?? null }) },
    };
    const nid = await createPending(env, "CLARIFY", { ...p, current: { item: { ...item, draft }, question } } satisfies ClarifyP);
    return [renderQuestion(question, nid, p.lang)];
  }
  if (a.kind === "no") return [{ text: t(p.lang, "cancelled") }, ...(await runBatch(env, p))];
  return runBatch(env, p, [{ txn, idx: item.idx, asked: true }]);
}

// ---------------------------------------------------------------------------------------------------------------------------------
async function answerDocument(env: Env, id: string, p: DocPending, a: Answer): Promise<OutMsg[] | null> {
  if (a.kind !== "yes" && a.kind !== "no" && !(a.kind === "option" && a.i === 0 && p.alt)) return a.kind === "option" ? [{ text: t(p.lang, "still_waiting") }] : null;
  if (!(await claim(env, id))) return [{ text: t(p.lang, "stale") }];
  if (a.kind === "no") {
    await env.db.document.update({ where: { id: p.documentId }, data: { status: "DISCARDED" } });
    return [{ text: t(p.lang, "cancelled") }];
  }
  const chosen = a.kind === "option" && p.alt ? p.alt : p.txn; // the other button: the bill was the other way round
  const s = await recordTransaction(env.db, chosen, env.actor, { language: p.lang, method: "IMAGE", confirmation: "USER_CONFIRMED", documentId: p.documentId, sourceMessageId: `doc:${p.documentId}`, sourceIndex: 0 });
  await env.db.document.update({ where: { id: p.documentId }, data: { status: "CONFIRMED" } });
  void s;
  return [{ text: t(p.lang, "doc.saved", { amt: formatINR(p.txn.amountMinor) }) }];
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Editing and undoing: reverse + replace, never overwrite. Large or old changes also need the PIN.

async function askStepUp(env: Env, action: StepUpP): Promise<OutMsg[]> {
  const m = env.member;
  if (!m.pinHash) return [{ text: t(env.lang, "pin.need") }];
  if (m.pinLockedUntil && m.pinLockedUntil > env.now) return [{ text: t(env.lang, "pin.locked") }];
  await createPending(env, "STEP_UP", action);
  return [{ text: t(env.lang, "pin.ask") }];
}

const gateFor = (env: Env, f: { amountMinor: number; createdAt: Date }, extraMinor = 0) =>
  needsStepUp({ amountMinor: Math.max(f.amountMinor, extraMinor), ageHours: (env.now.getTime() - f.createdAt.getTime()) / 3_600_000, thresholdMinor: env.biz.stepUpThresholdMinor });

const toLine = (env: Env, x: { type: TxnType; categorySlug: string | null; categoryName: string | null; partyName: string | null; description: string | null; amountMinor: number; date: string; meta?: { refundFrom?: string } }) => shortLine(x, env.lang, env.today);

async function startEdit(env: Env, target: Target, change: Change): Promise<OutMsg[]> {
  if (!can(env.member.role, "edit")) return [{ text: t(env.lang, "perm.denied") }];
  const found = await findTargets(env.db, target, env.ctx.parties);
  if (!found.length) return [{ text: t(env.lang, "edit.notfound") }];
  if (found.length > 1) return pickFrom(env, found, "edit", change);
  return confirmEdit(env, found[0], change);
}

async function pickFrom(env: Env, found: FoundTxn[], mode: "edit" | "undo", change: Change | null): Promise<OutMsg[]> {
  const id = await createPending(env, "CONFIRM_EDIT", { mode, candidates: found.map((f) => f.id), change, lang: env.lang } satisfies EditP);
  return [{
    text: t(env.lang, "edit.which", { n: found.length }),
    list: { button: t(env.lang, "btn.choose"), rows: found.slice(0, 10).map((f, i) => ({ id: `e:${id}:${i}`, title: Array.from(toLine(env, f)).slice(0, 24).join(""), description: `#${f.seq} · ${shortDate(f.date)}` })) },
  }];
}

function applyChange(env: Env, f: FoundTxn, c: Change): { next: Resolved; old: string; new: string } | "same" | null {
  const next: Resolved = {
    type: f.type, amountMinor: f.amountMinor, categorySlug: f.categorySlug, description: f.description, date: f.date, time: null, paymentMode: f.paymentMode,
    partyId: f.partyId, partyName: f.partyName, partyKind: null, meta: f.meta, confidence: 1, notes: null,
  };
  let old = "", nw = "", changed = false;
  if (c.amount) {
    const m = rupeesToMinor(c.amount);
    if (m !== f.amountMinor) { next.amountMinor = m; old = formatINR(f.amountMinor); nw = formatINR(m); changed = true; }
  }
  if (c.category) {
    const cat = findCategory(c.category, env.ctx.cats);
    if (!cat) return null;
    if (cat.slug !== f.categorySlug) {
      next.categorySlug = cat.slug; next.type = normalizeType(f.type, cat.kind);
      // moving a plain entry between a sales line and an expense category turns it into the other kind
      if (cat.kind === "INCOME" && (f.type === "EXPENSE" || f.type === "PURCHASE")) next.type = "INCOME";
      else if (cat.kind !== "INCOME" && f.type === "INCOME") next.type = cat.kind === "STOCK" ? "PURCHASE" : "EXPENSE";
      old = old || categoryLabel(f.categorySlug ?? "", f.categoryName ?? "", env.lang); nw = nw || categoryLabel(cat.slug, cat.name, env.lang); changed = true;
    }
  }
  if (c.party) {
    const fp = findParty(c.party, env.ctx.parties);
    if (!fp.party) return null;
    if (fp.party.id !== f.partyId) { next.partyId = fp.party.id; next.partyName = fp.party.name; old = old || (f.partyName ?? "-"); nw = nw || fp.party.name; changed = true; }
  }
  if (c.date) {
    if (c.date > env.today) return null;
    if (c.date !== f.date) { next.date = c.date; old = old || shortDate(f.date); nw = nw || shortDate(c.date); changed = true; }
  }
  if (c.description && c.description !== f.description) { next.description = c.description; old = old || (f.description ?? "-"); nw = nw || c.description; changed = true; }
  return changed ? { next, old, new: nw } : "same";
}

async function confirmEdit(env: Env, f: FoundTxn, change: Change): Promise<OutMsg[]> {
  const r = applyChange(env, f, change);
  if (r === null) return [{ text: t(env.lang, "edit.notfound") }];
  if (r === "same") return [{ text: t(env.lang, "edit.same", { amt: formatINR(f.amountMinor) }) }];
  const id = await createPending(env, "CONFIRM_EDIT", { mode: "edit", candidates: [f.id], change, lang: env.lang, txnId: f.id, next: r.next, confirm: true, learn: r.next.categorySlug && r.next.categorySlug !== f.categorySlug && f.description ? { slug: r.next.categorySlug, alias: f.description } : null });
  return [{ text: t(env.lang, "edit.confirm", { what: labelFor(f, env.lang), old: r.old, new: r.new }), buttons: yesNoButtons(id, env.lang) }];
}

async function answerEditPick(env: Env, id: string, p: EditP & { bulk?: { ids: string[]; category: string | null; mode: string | null; item: string }; confirm?: boolean; txnId?: string; next?: Resolved; learn?: Learn | null; altNext?: Resolved }, a: Answer): Promise<OutMsg[] | null> {
  if (p.bulk) {
    if (a.kind !== "yes" && a.kind !== "no") return a.kind === "option" ? [{ text: t(p.lang, "still_waiting") }] : null;
    if (!(await claim(env, id))) return [{ text: t(p.lang, "stale") }];
    return a.kind === "no" ? [{ text: t(p.lang, "cancelled") }] : runBulk(env, p.bulk);
  }
  // Step 2: the person has seen "Change milk: ₹500 → ₹450?" and says yes or no
  if (p.confirm && p.txnId && p.next) {
    if (a.kind !== "yes" && a.kind !== "no") return a.kind === "option" ? [{ text: t(p.lang, "still_waiting") }] : null;
    if (!(await claim(env, id))) return [{ text: t(p.lang, "stale") }];
    if (a.kind === "no" && !p.altNext) return [{ text: t(p.lang, "cancelled") }];
    const f = await getLiveTxn(env.db, p.txnId);
    if (!f) return [{ text: t(p.lang, "stale") }];
    const chosen = a.kind === "no" && p.altNext ? p.altNext : p.next;
    return gateFor(env, f, chosen.amountMinor) ? askStepUp(env, { action: "edit", txnId: f.id, next: chosen, learn: p.learn }) : execEdit(env, f.id, chosen, p.learn ?? null);
  }
  // Step 1: picking one of several matches
  if (a.kind !== "option") return a.kind === "text" ? null : [{ text: t(p.lang, "still_waiting") }];
  const txnId = p.candidates[a.i];
  if (!txnId) return [{ text: t(p.lang, "still_waiting") }];
  if (!(await claim(env, id))) return [{ text: t(p.lang, "stale") }];
  const found = await getLiveTxn(env.db, txnId);
  if (!found) return [{ text: t(p.lang, "stale") }];
  return p.mode === "undo" ? confirmUndo(env, found) : confirmEdit(env, found, p.change!);
}

async function execEdit(env: Env, txnId: string, next: Resolved, learn: { slug: string; alias: string } | null = null): Promise<OutMsg[]> {
  invalidateLearning(env.biz.id);
  try {
    await replaceTransaction(env.db, txnId, next, env.actor, { language: env.lang, method: "TEXT", confirmation: "USER_CONFIRMED" });
  } catch (e) {
    if (e instanceof LedgerError) return [{ text: t(env.lang, "stale") }];
    throw e;
  }
  if (learn) await rememberAlias(env, learn.slug, learn.alias);
  return [{ text: t(env.lang, "edit.done", { line: toLine(env, { ...next, categoryName: env.ctx.cats.find((c) => c.slug === next.categorySlug)?.name ?? null }) }) }];
}

/** The person told us where "ginger" belongs, so next time it goes there without asking. */
async function rememberAlias(env: Env, slug: string, alias: string) {
  const word = normalize(alias).replace(/\s+/g, "-");
  if (!word || word.length < 3 || word.length > 40) return;
  const cat = await env.db.category.findFirst({ where: { slug } });
  if (!cat || cat.aliases.includes(word)) return;
  await env.db.category.update({ where: { id: cat.id }, data: { aliases: { push: word } } });
}

async function startUndo(env: Env, target: Target | null): Promise<OutMsg[]> {
  const found = await findTargets(env.db, target ?? { which: "last", category: null, item: null, party: null, date: null, amount: null, type: null }, env.ctx.parties);
  if (!found.length) return [{ text: t(env.lang, "undo.none") }];
  if (found.length > 1) return pickFrom(env, found, "undo", null);
  return confirmUndo(env, found[0]);
}

async function confirmUndo(env: Env, f: FoundTxn): Promise<OutMsg[]> {
  const mine = f.createdById === env.member.id;
  if (!can(env.member.role, mine ? "reverse.own" : "reverse.any")) return [{ text: t(env.lang, "perm.denied") }];
  const id = await createPending(env, "CONFIRM_REVERSAL", { txnId: f.id, lang: env.lang } satisfies ReverseP);
  return [{ text: t(env.lang, "undo.confirm", { line: toLine(env, f) }), buttons: yesNoButtons(id, env.lang) }];
}

async function answerReversal(env: Env, id: string, p: ReverseP, a: "yes" | "no"): Promise<OutMsg[]> {
  if (!(await claim(env, id))) return [{ text: t(p.lang, "stale") }];
  if (a === "no") return [{ text: t(p.lang, "cancelled") }];
  const f = await getLiveTxn(env.db, p.txnId);
  if (!f) return [{ text: t(p.lang, "stale") }];
  return gateFor(env, f) ? askStepUp(env, { action: "undo", txnId: f.id }) : execUndo(env, f.id);
}

async function execUndo(env: Env, txnId: string, more: string[] = []): Promise<OutMsg[]> {
  const lines: string[] = [];
  for (const id of [txnId, ...more]) {
    const f = await getLiveTxn(env.db, id);
    if (!f) continue;
    try {
      invalidateLearning(env.biz.id);
      await reverseTransaction(env.db, id, env.actor);
      lines.push(toLine(env, f));
    } catch (e) {
      if (!(e instanceof LedgerError)) throw e;
    }
  }
  if (!lines.length) return [{ text: t(env.lang, "stale") }];
  const out: OutMsg[] = [{ text: t(env.lang, "undo.done", { line: lines.join("; ") }), buttons: [{ id: "a:menu", title: t(env.lang, "btn.menu") }] }];
  const c = getCoach(env);
  if (c.tour === "undo") {
    await setCoach(env, { ...c, tour: "done" });
    out.push({ text: t(env.lang, "tour.s3"), buttons: [{ id: "a:menu", title: t(env.lang, "btn.menu") }] });
  } else {
    const u = undoStruggle(c, env.now.getTime(), env.today);
    await setCoach(env, u.next);
    if (u.offer) out.push({ text: t(env.lang, "undo.offer"), buttons: [{ id: "a:howto", title: t(env.lang, "btn.howto_yes") }, { id: "a:menu", title: t(env.lang, "btn.no_thanks") }] });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------------------------
// PIN: attempts are counted per member and locked out, so a stolen phone cannot guess its way into old records.

async function answerStepUp(env: Env, id: string, p: StepUpP, a: Answer, inb: Inbound): Promise<OutMsg[] | null> {
  const text = (inb.text ?? "").trim();
  if (a.kind === "no") { await claim(env, id); return [{ text: t(env.lang, "cancelled") }]; }
  if (p.action === "set_pin") {
    if (!(await claim(env, id))) return [{ text: t(env.lang, "stale") }];
    if (!/^\d{4}$/.test(text)) return [{ text: t(env.lang, "pin.bad_format") }];
    await env.db.member.update({ where: { id: env.member.id }, data: { pinHash: hashPin(text), pinFailures: 0, pinLockedUntil: null } });
    await audit(env.db, env.actor, "member.pin_set", "Member", env.member.id, null, null);
    return [{ text: t(env.lang, "pin.set_done") }];
  }
  if (!/^\d{4}$/.test(text)) return null;
  const m = env.member;
  if (m.pinLockedUntil && m.pinLockedUntil > env.now) return [{ text: t(env.lang, "pin.locked") }];
  if (!verifyPin(text, m.pinHash)) {
    const failures = m.pinFailures + 1;
    const lock = failures >= PIN_TRIES;
    await env.db.member.update({ where: { id: m.id }, data: { pinFailures: lock ? 0 : failures, pinLockedUntil: lock ? new Date(env.now.getTime() + PIN_LOCK_MINUTES * 60_000) : null } });
    await audit(env.db, env.actor, lock ? "member.pin_locked" : "member.pin_failed", "Member", m.id, null, null);
    if (lock) { await claim(env, id); return [{ text: t(env.lang, "pin.locked") }]; }
    return [{ text: t(env.lang, "pin.wrong", { n: PIN_TRIES - failures }) }];
  }
  if (!(await claim(env, id))) return [{ text: t(env.lang, "stale") }];
  await env.db.member.update({ where: { id: m.id }, data: { pinFailures: 0, pinLockedUntil: null } });
  await audit(env.db, env.actor, "member.pin_ok", "Member", m.id, null, { action: p.action });
  return p.action === "edit" ? execEdit(env, p.txnId, p.next, p.learn ?? null) : execUndo(env, p.txnId, p.more);
}

// ---------------------------------------------------------------------------------------------------------------------------------
// Tap actions: buttons and list rows that carry their own meaning (not tied to an open question).

const MENU_QUERIES: Record<string, { metric: "spend" | "top_expenses" | "payables" | "cash_balance"; period: "today" | "this_week" | "this_month" | null }> = {
  today: { metric: "spend", period: "today" }, week: { metric: "spend", period: "this_week" }, month: { metric: "spend", period: "this_month" },
  top: { metric: "top_expenses", period: "this_month" }, owe: { metric: "payables", period: null }, cash: { metric: "cash_balance", period: null },
};

const menuList = (env: Env, head: string): OutMsg => ({
  text: head,
  list: {
    button: t(env.lang, "btn.menu"),
    rows: [
      ...(["today", "week", "month", "top", "cash"] as const).map((k) => ({ id: `m:${k}`, title: t(env.lang, `menu.${k}` as MsgKey) })),
      { id: "a:plan", title: t(env.lang, "menu.plan") }, { id: "a:udhaar", title: t(env.lang, "menu.udhaar") }, { id: "a:undolast", title: t(env.lang, "menu.undo") }, { id: "a:dash", title: t(env.lang, "menu.dash") }, { id: "a:lang", title: t(env.lang, "menu.lang") },
    ],
  },
});
const withMenu = (m: OutMsg, env: Env): OutMsg => (m.buttons || m.list ? m : { ...m, buttons: [{ id: "a:menu", title: t(env.lang, "btn.menu") }] });

const toResolved = (f: FoundTxn): Resolved => ({
  type: f.type, amountMinor: f.amountMinor, categorySlug: f.categorySlug, description: f.description, date: f.date, time: null, paymentMode: f.paymentMode,
  partyId: f.partyId, partyName: f.partyName, partyKind: null, meta: f.meta, confidence: 1, notes: null,
});

/** Ask for an amount by typing, then record through the normal validator (so every safety check still applies). */
async function askAmountFor(env: Env, draft: Draft, who: string, chips: { label: string; amount: number }[] = []): Promise<OutMsg[]> {
  const options: Question["options"] = chips.map((c) => ({ ...({ id: `amt${c.amount}`, label: "opt.keep" as MsgKey, patch: { amount: c.amount } } as const), rawLabel: c.label }));
  const question: Question = { kind: "amount", options, params: { what: who } };
  const id = await createPending(env, "CLARIFY", { msgId: null, method: "TEXT", lang: env.lang, queue: [], current: { item: { draft, idx: 0, skip: [], asked: true }, question } } satisfies ClarifyP);
  return [{ text: t(env.lang, "ud.how_much", { name: who }), ...(options.length ? { buttons: options.map((o, i) => ({ id: `q:${id}:${i}`, title: o.rawLabel! })) } : {}) }];
}

// Gentle guidance (engine/coach.ts): it learns from what happens after a tip, and is saved on the member
const getCoach = (env: Env): Coach => coachOf((env.member as { coach?: unknown }).coach);
async function setCoach(env: Env, c: Coach) {
  (env.member as { coach?: unknown }).coach = c;
  await env.db.member.update({ where: { id: env.member.id }, data: { coach: c as unknown as Prisma.InputJsonValue } });
}
const signupDays = (env: Env) => Math.max(0, Math.floor((env.now.getTime() - (env.member as { createdAt: Date }).createdAt.getTime()) / 86_400_000));
async function useFeature(env: Env, f: Feature) {
  const next = markUsed(getCoach(env), f, signupDays(env));
  if (next) await setCoach(env, next);
}

/** What this person actually does, so the feature tip fits them: do they give credit, and do they keep buying the same things? */
async function coachSignals(env: Env): Promise<Signals> {
  const credit = (await env.db.transaction.count({ where: { type: { in: ["CREDIT_GIVEN", "CREDIT_RECEIVED", "CUSTOMER_PAYMENT", "SUPPLIER_PAYMENT"] } } })) > 0;
  const month = await loadRows(env.db, { from: startOfMonth(env.today), to: endOfMonth(env.today) });
  return { credit, repeatedCategory: spendByCategory(month).some((x) => x.count >= 4) };
}

/** "I sell tea, veg puff. I buy milk, sugar." in one note: remember each item as a sale or an expense for this shop, once and for all. */
async function learnFromNarration(env: Env, text: string): Promise<OutMsg[]> {
  const n = await readNarration(text);
  const keyed = (list: string[]) => list.map((x) => ({ x, key: itemKey(x) })).filter((e): e is { x: string; key: string } => !!e.key);
  const sells = n ? keyed(n.sells) : [];
  const buys = n ? keyed(n.buys) : [];
  if (!sells.length && !buys.length) return [{ text: t(env.lang, "teach.none") }];
  const settings = (env.biz.settings as Record<string, unknown> | null) ?? {};
  const vocab: Record<string, string> = { ...((settings.vocab as Record<string, string> | undefined) ?? {}) };
  for (const e of sells) vocab[e.key] = "sale";
  for (const e of buys) vocab[e.key] = "expense"; // said on both sides: what they buy wins, since selling something bought-in is rarer than the reverse
  const keep = Object.fromEntries(Object.entries(vocab).slice(-400));
  const next = { ...settings, vocab: keep };
  await rawDb.business.update({ where: { id: env.biz.id }, data: { settings: next as Prisma.InputJsonValue } });
  env.biz.settings = next as typeof env.biz.settings;
  env.ctx.nlu.memory = { ...vocabMemory(keep), ...env.ctx.nlu.memory };
  await setCoach(env, { ...getCoach(env), teach: "done" });
  const show = (l: { x: string }[]) => (l.length ? l.slice(0, 15).map((e) => capitalize(e.x)).join(", ") : "-");
  return [withMenu({ text: t(env.lang, "teach.done", { n: new Set([...sells, ...buys].map((e) => e.key)).size, sells: show(sells), buys: show(buys) }) }, env)];
}

/** After something was recorded: learn from it, and at most one soft tip, only when it is likely to help this person. */
async function tipAfterRecording(env: Env, batch: Batch, saved: SavedItem[]): Promise<OutMsg[]> {
  const before = getCoach(env);
  if (before.tour === "undo") return []; // the walk-through is running
  const sd = signupDays(env);
  // the first time a word was unknown: one friendly, one-time way to teach the app everything at once
  if (batch.asked?.includes("item") && !before.teach) {
    await setCoach(env, { ...before, teach: "offered", lastTipOn: env.today });
    return [{ text: t(env.lang, "tip.teach") }];
  }
  const c = learn(before, batch.asked ?? [], sd);
  const first = saved[0];
  const example: Record<string, string | number> = {
    amt: first ? Math.round(first.amountMinor / 100) : 500,
    item: first?.description ? itemLabel(first.description, env.lang).toLowerCase() : first?.categorySlug && first.categoryName ? categoryLabel(first.categorySlug, first.categoryName, env.lang) : "milk",
    name: first?.partyName ?? "Ramesh",
  };
  const ct = batch.asked?.length ? clarifyTip(c, batch.asked, env.today, sd) : null;
  if (ct) {
    await setCoach(env, ct.next);
    return [{ text: t(env.lang, `tip.${ct.key}` as MsgKey, example) }];
  }
  let ft: ReturnType<typeof featureTip> = null;
  if (c.lastTipOn !== env.today) {
    const entries = await env.db.transaction.count();
    if (entries >= 3) ft = featureTip(c, { today: env.today, signupDays: sd, entries, signals: await coachSignals(env) });
  }
  if (!ft) {
    if (JSON.stringify(c) !== JSON.stringify(before)) await setCoach(env, c);
    return [];
  }
  await setCoach(env, ft.next);
  const tryBtn = ft.feature === "udhaar" ? [{ id: "a:udhaar", title: t(env.lang, "menu.udhaar") }] : ft.feature === "plan" ? [{ id: "a:plan", title: t(env.lang, "menu.plan") }] : [];
  return [{ text: t(env.lang, `tipf.${ft.feature}` as MsgKey), ...(tryBtn.length ? { buttons: tryBtn } : {}) }];
}

const budgetName = (env: Env, slug: string | null) => (slug === null ? t(env.lang, "bud.total") : categoryLabel(slug, env.ctx.cats.find((c) => c.slug === slug)?.name ?? slug, env.lang));

/** The 30-second walk-through, offered once after signup: record a sample, see Undo, done. */
async function handleTour(env: Env, step: string | undefined): Promise<OutMsg[]> {
  const lang = env.lang;
  const menuBtn = { id: "a:menu", title: t(lang, "btn.menu") };
  if (!can(env.member.role, "record")) return [{ text: t(lang, "perm.denied") }];
  if (step === "1") {
    await setCoach(env, { ...getCoach(env), lastTipOn: env.today }); // no other tip on the day of the tour
    return [{ text: t(lang, "tour.s1"), buttons: [{ id: "a:tour:2", title: t(lang, "btn.tour_rec") }, { id: "a:tour:skip", title: t(lang, "btn.skip") }] }];
  }
  if (step === "2") {
    const c = getCoach(env);
    if (c.tour === "undo" || c.tour === "done") return [{ text: t(lang, "stale"), buttons: [menuBtn] }];
    await setCoach(env, { ...c, tour: "undo" });
    const draft: Draft = { ...blankDraft(), type: "EXPENSE", amount: 10, description: t(lang, "tour.sample"), confidence: 0.95 };
    const rec = await runBatch(env, { msgId: null, method: "TEXT", lang, queue: [{ draft, idx: 0, skip: [], asked: true }] });
    return [...rec, { text: t(lang, "tour.s2") }];
  }
  await setCoach(env, { ...getCoach(env), tour: "done" });
  return [{ text: t(lang, "menu.head"), buttons: [menuBtn] }];
}

/** A typed amount that is the WHOLE message ("5000", "₹5,000", "5k"). Anything with other words is a new message instead. */
function onlyAmount(text: string): number | null {
  const found = findAmounts(text);
  if (found.length !== 1) return null;
  const rest = text.replace(found[0].text, "").replace(/rs\.?|inr|rupees?|रुपये|रु\.?|ರೂ\.?|రూ\.?|രൂ\.?|₹|\/-/gi, "");
  return /\p{L}/u.test(rest) || found[0].rupees <= 0 ? null : rupeesToMinor(found[0].rupees);
}

/** The owner typed an amount for a budget, a new monthly repeat, or this month's different amount. */
async function answerTypedAmount(env: Env, pendingId: string, p: TypedAmountP, inb: Inbound): Promise<OutMsg[] | null> {
  const minor = onlyAmount(inb.text?.trim() ?? "");
  if (minor === null) return null;
  if (!(await claim(env, pendingId))) return [{ text: t(env.lang, "stale") }];
  const lang = env.lang;
  const menuBtn = { id: "a:menu", title: t(lang, "btn.menu") };
  if (p.cashCount) return recordCashCount(env, minor);
  if (p.editAmount) {
    const f = await getLiveTxn(env.db, p.editAmount);
    if (!f) return [{ text: t(lang, "stale") }];
    const r = applyChange(env, f, { amount: minor / 100, category: null, party: null, date: null, description: null });
    if (r === null) return [{ text: t(lang, "edit.notfound") }];
    if (r === "same") return [withMenu({ text: t(lang, "edit.same", { amt: formatINR(f.amountMinor) }) }, env)];
    return gateFor(env, f, minor) ? askStepUp(env, { action: "edit", txnId: f.id, next: r.next }) : execEdit(env, f.id, r.next);
  }
  if (p.budgetFor) return saveBudget(env, p.budgetFor, minor);
  if (p.recNew) return dayList(env, p.recNew, minor);
  const rec = await env.db.recurring.findFirst({ where: { id: p.recOnce } });
  if (!rec) return [{ text: t(lang, "stale") }];
  return recordRecurring(env, rec, minor);
}

function dayList(env: Env, slug: string, minor: number): OutMsg[] {
  const days = [1, 5, 10, 15, 20, 25, 28];
  return [{ text: t(env.lang, "rec.ask_day"), list: { button: t(env.lang, "btn.choose"), rows: days.map((d) => ({ id: `a:rday:${slug}:${minor}:${d}`, title: t(env.lang, "rec.day", { n: d }) })) } }];
}

async function saveBudget(env: Env, budgetFor: string, minor: number): Promise<OutMsg[]> {
  const lang = env.lang;
  const slug = budgetFor === "total" ? null : budgetFor;
  const existing = await env.db.budget.findFirst({ where: { categorySlug: slug } });
  const b = existing ? await env.db.budget.update({ where: { id: existing.id }, data: { limitMinor: minor } }) : await env.db.budget.create({ data: { businessId: "", categorySlug: slug, limitMinor: minor } });
  await audit(env.db, env.actor, existing ? "budget.changed" : "budget.created", "Budget", b.id, existing ? { limitMinor: existing.limitMinor } : null, { categorySlug: slug, limitMinor: minor });
  const st = (await budgetStatuses(env.db, env.today)).find((x) => x.id === b.id)!;
  return [{ text: t(lang, "bud.saved", { name: budgetName(env, slug), limit: formatINR(minor), used: formatINR(st.usedMinor), pct: st.pct }), buttons: [{ id: "a:menu", title: t(lang, "btn.menu") }] }];
}

/** What this shop usually spends on something per month (last 3 full months), as three round amounts: a little less, about usual, a little more. Empty without history. */
async function budgetSuggestions(env: Env, slug: string | null): Promise<number[]> {
  const first = addDays(`${env.today.slice(0, 7)}-01`, -92).slice(0, 7) + "-01";
  const rows = await loadRows(env.db, { from: first, to: addDays(`${env.today.slice(0, 7)}-01`, -1) });
  const byMonth = new Map<string, number>();
  for (const r of rows) {
    const c = contribution(r);
    const spend = slug === null || r.categorySlug === slug ? c.purchases + c.opex + c.salary : 0;
    if (spend > 0) byMonth.set(r.date.slice(0, 7), (byMonth.get(r.date.slice(0, 7)) ?? 0) + spend);
  }
  if (!byMonth.size) return [];
  const avg = [...byMonth.values()].reduce((s, x) => s + x, 0) / byMonth.size;
  const step = avg < 200_000 ? 10_000 : 50_000; // nearest ₹100 below ₹2,000, else nearest ₹500
  const round = (x: number) => Math.max(step, Math.round(x / step) * step);
  return [...new Set([round(avg * 0.9), round(avg), round(avg * 1.1)])].sort((x, y) => x - y);
}

type RecRow = { id: string; categorySlug: string; type: string; amountMinor: number; dayOfMonth: number; partyName: string | null; paymentMode: string | null; lastPeriod: string | null };

/** Records one month of a repeat through the normal validator, and marks the month as handled first so a double tap cannot record it twice. */
async function recordRecurring(env: Env, rec: RecRow, amountMinor: number): Promise<OutMsg[]> {
  const month = env.today.slice(0, 7);
  const claimed = await env.db.recurring.updateMany({ where: { id: rec.id, OR: [{ lastPeriod: null }, { lastPeriod: { not: month } }] }, data: { lastPeriod: month } });
  if (claimed.count === 0) return [{ text: t(env.lang, "rec.done_already", { name: budgetName(env, rec.categorySlug) }), buttons: [{ id: "a:menu", title: t(env.lang, "btn.menu") }] }];
  const date = `${month}-${String(Math.min(rec.dayOfMonth, Number(env.today.slice(8)))).padStart(2, "0")}`;
  const draft: Draft = { ...blankDraft(), type: rec.type as TxnType, amount: amountMinor / 100, category: rec.categorySlug, party: rec.partyName, date, paymentMode: (rec.paymentMode as PaymentMode | null) ?? null, confidence: 0.95 };
  return runBatch(env, { msgId: null, method: "TEXT", lang: env.lang, queue: [{ draft, idx: 0, skip: [], asked: true }] });
}

/** Monthly repeats that are due: asked at most once a day, never recorded without a tap. */
async function dueRecurringPrompts(env: Env): Promise<OutMsg[]> {
  if (!can(env.member.role, "query.full")) return [];
  const month = env.today.slice(0, 7);
  const dayNow = Number(env.today.slice(8));
  const recs = (await env.db.recurring.findMany({ where: { dayOfMonth: { lte: dayNow }, AND: [{ OR: [{ lastPeriod: null }, { lastPeriod: { not: month } }] }, { OR: [{ promptedOn: null }, { promptedOn: { not: env.today } }] }] }, orderBy: { dayOfMonth: "asc" }, take: 2 }));
  const out: OutMsg[] = [];
  for (const r of recs) {
    await env.db.recurring.update({ where: { id: r.id }, data: { promptedOn: env.today } });
    out.push({
      text: t(env.lang, "rec.due", { name: budgetName(env, r.categorySlug), amt: formatINR(r.amountMinor), day: r.dayOfMonth }),
      buttons: [{ id: `a:recgo:${r.id}`, title: t(env.lang, "btn.rec_go") }, { id: `a:recamt:${r.id}`, title: t(env.lang, "btn.rec_other") }, { id: `a:recskip:${r.id}`, title: t(env.lang, "btn.rec_skip") }],
    });
  }
  return out;
}

/** Budgets and monthly repeats, all by tapping; only an amount is ever typed. */
async function handlePlan(env: Env, verb: string, arg: string | undefined, arg2: string | undefined, arg3: string | undefined): Promise<OutMsg[]> {
  const lang = env.lang;
  if (!can(env.member.role, "query.full")) return [{ text: t(lang, "perm.denied") }];
  const menuBtn = { id: "a:menu", title: t(lang, "btn.menu") };
  const trunc = (x: string, n = 24) => Array.from(x).slice(0, n).join("");
  const slugOk = (slug: string | undefined) => !!slug && env.ctx.cats.some((c) => c.slug === slug && c.kind !== "INCOME");

  const catList = async (page: number, text: string, pick: (slug: string) => string, more: (p: number) => string, first?: { id: string; title: string }): Promise<OutMsg[]> => {
    const cats = await env.db.category.findMany({ where: { archived: false, kind: { in: ["STOCK", "OPERATING"] } }, include: { _count: { select: { txns: true } } } });
    cats.sort((x, y) => y._count.txns - x._count.txns || x.name.localeCompare(y.name));
    const all = [...(first ? [first] : []), ...cats.map((c) => ({ id: pick(c.slug), title: trunc(categoryLabel(c.slug, c.name, lang)) }))];
    const rows = all.slice(page * 9, page * 9 + 9);
    if (all.length > (page + 1) * 9) rows.push({ id: more(page + 1), title: t(lang, "btn.more") });
    return [{ text, list: { button: t(lang, "btn.choose"), rows } }];
  };

  switch (verb) {
    case "plan":
      return [{ text: t(lang, "plan.head"), list: { button: t(lang, "btn.choose"), rows: [{ id: "a:budgets", title: t(lang, "plan.budgets") }, { id: "a:recs", title: t(lang, "plan.recurring") }, ...(can(env.member.role, "members") ? [{ id: "a:team", title: t(lang, "menu.team") }] : [])] } }];

    case "budgets": {
      const sts = await budgetStatuses(env.db, env.today);
      if (!sts.length) return [{ text: t(lang, "bud.none"), buttons: [{ id: "a:bnew:0", title: t(lang, "btn.new_budget") }, menuBtn] }];
      const rows = sts.slice(0, 9).map((b) => ({ id: `a:bshow:${b.id}`, title: trunc(budgetName(env, b.slug)), description: t(lang, "bud.row", { used: formatINR(b.usedMinor), limit: formatINR(b.limitMinor), pct: b.pct }) }));
      rows.push({ id: "a:bnew:0", title: t(lang, "btn.new_budget"), description: "" });
      return [{ text: t(lang, "bud.head"), list: { button: t(lang, "btn.choose"), rows: rows.map((r) => (r.description ? r : { id: r.id, title: r.title })) } }];
    }
    case "bnew": {
      const page = Math.max(0, Number(arg) || 0);
      return catList(page, t(lang, "bud.pick"), (slug) => `a:bset:${slug}`, (p) => `a:bnew:${p}`, page === 0 ? { id: "a:bset:total", title: t(lang, "bud.total") } : undefined);
    }
    case "bset": {
      if (arg !== "total" && !slugOk(arg)) return [{ text: t(lang, "stale") }];
      await createPending(env, "CLARIFY", { budgetFor: arg } satisfies TypedAmountP);
      const sug = await budgetSuggestions(env, arg === "total" ? null : arg!);
      if (!sug.length) return [{ text: t(lang, "bud.ask", { name: budgetName(env, arg === "total" ? null : arg!) }) }];
      // the typed amount still works; these are the shop's own usual figures one tap away
      return [{ text: t(lang, "bud.ask_chips", { name: budgetName(env, arg === "total" ? null : arg!) }), buttons: sug.map((m) => ({ id: `a:bamt:${arg}:${m}`, title: formatINR(m) })) }];
    }
    case "bamt": {
      const minor = Number(arg2);
      if ((arg !== "total" && !slugOk(arg)) || !Number.isInteger(minor) || minor <= 0) return [{ text: t(lang, "stale") }];
      return saveBudget(env, arg!, minor);
    }
    case "bshow": {
      const b = (await budgetStatuses(env.db, env.today)).find((x) => x.id === arg);
      if (!b) return [{ text: t(lang, "stale") }];
      return [{ text: t(lang, "bud.detail", { name: budgetName(env, b.slug), used: formatINR(b.usedMinor), limit: formatINR(b.limitMinor), pct: b.pct }), buttons: [{ id: `a:bset:${b.slug ?? "total"}`, title: t(lang, "btn.change_amt") }, { id: `a:bdel:${b.id}`, title: t(lang, "btn.remove") }, menuBtn] }];
    }
    case "bdel": {
      const b = await env.db.budget.findFirst({ where: { id: arg } });
      if (!b) return [{ text: t(lang, "stale") }];
      await env.db.budget.delete({ where: { id: b.id } });
      await audit(env.db, env.actor, "budget.removed", "Budget", b.id, { categorySlug: b.categorySlug, limitMinor: b.limitMinor }, null);
      return [{ text: t(lang, "bud.removed", { name: budgetName(env, b.categorySlug) }), buttons: [{ id: "a:budgets", title: t(lang, "plan.budgets") }, menuBtn] }];
    }

    case "recs": {
      const recs = await env.db.recurring.findMany({ orderBy: { dayOfMonth: "asc" } });
      if (!recs.length) return [{ text: t(lang, "rec.none"), buttons: [{ id: "a:rnew:0", title: t(lang, "btn.new_rec") }, menuBtn] }];
      const rows: { id: string; title: string; description?: string }[] = recs.slice(0, 9).map((r) => ({ id: `a:rshow:${r.id}`, title: trunc(budgetName(env, r.categorySlug)), description: t(lang, "rec.row", { amt: formatINR(r.amountMinor), day: r.dayOfMonth }) }));
      rows.push({ id: "a:rnew:0", title: t(lang, "btn.new_rec") });
      return [{ text: t(lang, "rec.head"), list: { button: t(lang, "btn.choose"), rows } }];
    }
    case "rnew":
      return catList(Math.max(0, Number(arg) || 0), t(lang, "rec.pick"), (slug) => `a:rset:${slug}`, (p) => `a:rnew:${p}`);
    case "rset": {
      if (!slugOk(arg)) return [{ text: t(lang, "stale") }];
      await createPending(env, "CLARIFY", { recNew: arg } satisfies TypedAmountP);
      const last = await env.db.transaction.findFirst({ where: { status: "CONFIRMED", reversesId: null, reversedAt: null, type: { in: ["EXPENSE", "PURCHASE"] }, category: { slug: arg } }, orderBy: { txnDate: "desc" }, select: { amountMinor: true } });
      if (!last) return [{ text: t(lang, "rec.ask", { name: budgetName(env, arg!) }) }];
      return [{ text: t(lang, "rec.ask_chips", { name: budgetName(env, arg!), last: formatINR(last.amountMinor) }), buttons: [{ id: `a:ramt:${arg}:${last.amountMinor}`, title: formatINR(last.amountMinor) }] }];
    }
    case "ramt": {
      const minor = Number(arg2);
      if (!slugOk(arg) || !Number.isInteger(minor) || minor <= 0) return [{ text: t(lang, "stale") }];
      return dayList(env, arg!, minor);
    }
    case "rday": {
      const minor = Number(arg2), day = Number(arg3);
      if (!slugOk(arg) || !Number.isInteger(minor) || minor <= 0 || !Number.isInteger(day) || day < 1 || day > 28) return [{ text: t(lang, "stale") }];
      const cat = env.ctx.cats.find((c) => c.slug === arg)!;
      const r = await env.db.recurring.create({ data: { businessId: "", categorySlug: arg!, type: cat.kind === "STOCK" ? "PURCHASE" : "EXPENSE", amountMinor: minor, dayOfMonth: day } });
      await audit(env.db, env.actor, "recurring.created", "Recurring", r.id, null, { categorySlug: arg, amountMinor: minor, dayOfMonth: day });
      return [{ text: t(lang, "rec.saved", { name: budgetName(env, arg!), amt: formatINR(minor), day }), buttons: [{ id: "a:recs", title: t(lang, "plan.recurring") }, menuBtn] }];
    }
    case "rshow": {
      const r = await env.db.recurring.findFirst({ where: { id: arg } });
      if (!r) return [{ text: t(lang, "stale") }];
      return [{ text: t(lang, "rec.detail", { name: budgetName(env, r.categorySlug), amt: formatINR(r.amountMinor), day: r.dayOfMonth }), buttons: [{ id: `a:rdel:${r.id}`, title: t(lang, "btn.remove") }, menuBtn] }];
    }
    case "rdel": {
      const r = await env.db.recurring.findFirst({ where: { id: arg } });
      if (!r) return [{ text: t(lang, "stale") }];
      await env.db.recurring.delete({ where: { id: r.id } });
      await audit(env.db, env.actor, "recurring.removed", "Recurring", r.id, { categorySlug: r.categorySlug, amountMinor: r.amountMinor }, null);
      return [{ text: t(lang, "rec.removed", { name: budgetName(env, r.categorySlug) }), buttons: [{ id: "a:recs", title: t(lang, "plan.recurring") }, menuBtn] }];
    }

    case "recgo": case "recskip": case "recamt": {
      const r = await env.db.recurring.findFirst({ where: { id: arg } });
      if (!r) return [{ text: t(lang, "stale") }];
      const name = budgetName(env, r.categorySlug);
      if (r.lastPeriod === env.today.slice(0, 7)) return [{ text: t(lang, "rec.done_already", { name }), buttons: [menuBtn] }];
      if (verb === "recgo") return recordRecurring(env, r, r.amountMinor);
      if (verb === "recskip") {
        await env.db.recurring.update({ where: { id: r.id }, data: { lastPeriod: env.today.slice(0, 7) } });
        return [{ text: t(lang, "rec.skipped", { name }), buttons: [menuBtn] }];
      }
      await createPending(env, "CLARIFY", { recOnce: r.id } satisfies TypedAmountP);
      return [{ text: t(lang, "rec.ask_other", { name }) }];
    }
    default: return [{ text: t(lang, "stale") }];
  }
}

/** A tap-to-send link: opens the customer's chat on the owner's own WhatsApp with the reminder typed in. The owner presses Send, so no Meta template is needed. */
async function reminderLink(env: Env, partyId: string, name: string, balMinor: number, number: string): Promise<OutMsg> {
  const msg = t(env.lang, "ud.reminder", { name, amt: formatINR(balMinor), shop: env.biz.name });
  const url = `https://wa.me/${waNumber(number)}?text=${encodeURIComponent(msg)}`;
  await audit(env.db, env.actor, "udhaar.reminded", "Party", partyId, null, { via: "link" });
  return { text: t(env.lang, "ud.remind_link", { name, url }) };
}

const roleName = (env: Env, r: string) => t(env.lang, `role.${r}` as MsgKey);

/** The owner types "Ravi 9876543210"; the person is added with the chosen role and the owner gets a tap-to-send invite link. */
async function answerTeam(env: Env, pendingId: string, p: TeamP, inb: Inbound): Promise<OutMsg[] | null> {
  const text = inb.text?.trim() ?? "";
  if (!text || inb.buttonId) return null;
  if (!can(env.member.role, "members")) return [{ text: t(env.lang, "perm.denied") }];
  const digitsAll = text.replace(/[^\d+]/g, "");
  if (digitsAll.length < 5 && !/\p{L}/u.test(text)) return null;
  const phone = normalizePhone(text.replace(/[\p{L}\p{M}]+/gu, " "));
  const name = text.replace(/[\d+()\-\s]+/g, " ").replace(/[^\p{L}\p{M} .']/gu, "").trim().slice(0, 40);
  if (!/^[6-9]\d{9}$/.test(phone) || !name) return [{ text: t(env.lang, "team.bad"), buttons: [{ id: "a:menu", title: t(env.lang, "btn.menu") }] }];
  if (!(await claim(env, pendingId))) return [{ text: t(env.lang, "stale") }];
  try {
    await addMember(env.db, { name, phone, role: p.teamRole }, env.actor);
  } catch {
    return [{ text: t(env.lang, "team.taken"), buttons: [{ id: "a:team", title: t(env.lang, "menu.team") }, { id: "a:menu", title: t(env.lang, "btn.menu") }] }];
  }
  const bot = process.env.WHATSAPP_DISPLAY_NUMBER ? `https://wa.me/${waNumber(process.env.WHATSAPP_DISPLAY_NUMBER)}` : "";
  const msg = t(env.lang, "team.invite", { name, shop: env.biz.name, bot }).trim();
  const url = `https://wa.me/${waNumber(phone)}?text=${encodeURIComponent(msg)}`;
  return [{ text: t(env.lang, "team.added", { name, role: roleName(env, p.teamRole), url }), buttons: [{ id: "a:team", title: t(env.lang, "menu.team") }, { id: "a:menu", title: t(env.lang, "btn.menu") }] }];
}

/** Add, change and remove people. Owner only: the owner is never listed as removable, and nobody can promote themselves. */
async function handleTeam(env: Env, verb: string, id: string | undefined, role: string | undefined): Promise<OutMsg[]> {
  const lang = env.lang;
  if (!can(env.member.role, "members")) return [{ text: t(lang, "perm.denied") }];
  const menuBtn = { id: "a:menu", title: t(lang, "btn.menu") };
  const trunc = (x: string) => Array.from(x).slice(0, 24).join("");
  const roleButtons = (mk: (r: string) => string) => TEAM_ROLES.map((r) => ({ id: mk(r), title: roleName(env, r) }));
  const target = async () => (id ? env.db.member.findFirst({ where: { id, active: true } }) : null);
  switch (verb) {
    case "team": {
      const people = await env.db.member.findMany({ where: { active: true }, orderBy: { createdAt: "asc" } });
      const rows = people.filter((x) => x.id !== env.member.id).slice(0, 8).map((x) => ({ id: `a:tm:${x.id}`, title: trunc(x.name), description: roleName(env, x.role) }));
      rows.push({ id: "a:tadd", title: t(lang, "btn.add_person"), description: "" });
      return [{ text: t(lang, "team.head"), list: { button: t(lang, "btn.choose"), rows: rows.map((r) => (r.description ? r : { id: r.id, title: r.title })) } }];
    }
    case "tadd": return [{ text: t(lang, "team.pick_role"), buttons: roleButtons((r) => `a:tnew:${r}`) }];
    case "tnew": {
      if (!TEAM_ROLES.includes(id as never)) return [{ text: t(lang, "stale") }];
      await createPending(env, "CLARIFY", { teamRole: id as TeamP["teamRole"] } satisfies TeamP);
      return [{ text: t(lang, "team.ask") }];
    }
    case "tm": {
      const m = await target();
      if (!m || m.id === env.member.id || m.role === "OWNER") return [{ text: t(lang, "stale") }];
      return [{ text: `${m.name} · ${roleName(env, m.role)}`, buttons: [{ id: `a:tchg:${m.id}`, title: t(lang, "btn.change_role") }, { id: `a:tdel:${m.id}`, title: t(lang, "btn.remove") }, menuBtn] }];
    }
    case "tchg": {
      const m = await target();
      if (!m || m.id === env.member.id || m.role === "OWNER") return [{ text: t(lang, "stale") }];
      return [{ text: t(lang, "team.pick_role"), buttons: roleButtons((r) => `a:tset:${m.id}:${r}`) }];
    }
    case "tset": {
      const m = await target();
      if (!m || m.id === env.member.id || m.role === "OWNER" || !TEAM_ROLES.includes(role as never)) return [{ text: t(lang, "stale") }];
      await env.db.member.update({ where: { id: m.id }, data: { role: role as "STAFF" } });
      await audit(env.db, env.actor, "member.role_changed", "Member", m.id, { role: m.role }, { role });
      return [{ text: t(lang, "team.role_set", { name: m.name, role: roleName(env, role!) }), buttons: [{ id: "a:team", title: t(lang, "menu.team") }, menuBtn] }];
    }
    case "tdel": {
      const m = await target();
      if (!m || m.id === env.member.id || m.role === "OWNER") return [{ text: t(lang, "stale") }];
      await env.db.member.update({ where: { id: m.id }, data: { active: false } });
      await audit(env.db, env.actor, "member.removed", "Member", m.id, { role: m.role }, null);
      return [{ text: t(lang, "team.removed", { name: m.name }), buttons: [{ id: "a:team", title: t(lang, "menu.team") }, menuBtn] }];
    }
  }
  return [{ text: t(lang, "stale") }];
}

/** The owner types a customer's number once; it is stored encrypted and the reminder goes out straight away. */
async function answerPhone(env: Env, pendingId: string, p: PhoneP, inb: Inbound): Promise<OutMsg[] | null> {
  const text = inb.text?.trim() ?? "";
  if (!/\d{5}/.test(text)) return null; // not a number: treat as a new message
  const digits = normalizePhone(text);
  if (!/^[6-9]\d{9}$/.test(digits)) return [{ text: t(env.lang, "ud.phone_bad") }];
  if (!(await claim(env, pendingId))) return [{ text: t(env.lang, "stale") }];
  const party = (await loadParties(env.db)).find((x) => x.id === p.phoneFor);
  if (!party) return [{ text: t(env.lang, "stale") }];
  await env.db.party.update({ where: { id: party.id }, data: { phoneEnc: encrypt(digits), phoneHash: phoneHash(digits), remindOptOut: false } });
  await audit(env.db, env.actor, "party.phone_set", "Party", party.id, null, null);
  return [{ ...(await reminderLink(env, party.id, party.name, party.receivableMinor, digits)), buttons: [{ id: "a:menu", title: t(env.lang, "btn.menu") }] }];
}

/** Udhaar: who owes you, who you owe, a statement per person, and one-tap settling. Everything is read from the ledger. */
async function handleUdhaar(env: Env, verb: string, id: string | undefined, arg2: string | undefined): Promise<OutMsg[]> {
  const lang = env.lang;
  if (!can(env.member.role, "query.full")) return [{ text: t(lang, "perm.denied") }];
  const menuBtn = { id: "a:menu", title: t(lang, "btn.menu") };
  const parties = (await loadParties(env.db));
  const owing = (p: { receivableMinor: number; payableMinor: number }) => p.receivableMinor - p.payableMinor;

  if (verb === "udhaar") {
    const open = parties.filter((p) => p.receivableMinor > 0 || p.payableMinor > 0).sort((a, b) => Math.abs(owing(b)) - Math.abs(owing(a)));
    const recv = open.reduce((s, p) => s + p.receivableMinor, 0), pay = open.reduce((s, p) => s + p.payableMinor, 0);
    const book = new Map((await udhaarBook(env.db, env.today)).map((r) => [r.id, r]));
    const rows: { id: string; title: string; description?: string }[] = open.slice(0, 8).map((p) => {
      const age = book.get(p.id)?.ageDays;
      const what = t(lang, owing(p) > 0 ? "ud.owes_you" : "ud.you_owe");
      return { id: `a:party:${p.id}`, title: Array.from(`${p.name} · ${formatINR(Math.abs(owing(p)))}`).slice(0, 24).join(""), description: age ? `${what} · ${t(lang, "ud.age", { n: age })}` : what };
    });
    rows.push({ id: "a:newudhaar", title: t(lang, "btn.new_udhaar") });
    if (recv > 0) rows.push({ id: "a:remindall", title: t(lang, "btn.remind_all") });
    return [{ text: open.length ? t(lang, "ud.summary", { recv: formatINR(recv), pay: formatINR(pay) }) : t(lang, "ud.none"), list: { button: t(lang, "btn.choose"), rows } }];
  }

  if (verb === "remindall") {
    const book = await udhaarBook(env.db, env.today);
    const due = book.filter(isDue);
    if (!due.length) return [{ text: t(lang, "ud.remind_none", { n: OVERDUE_DAYS }), buttons: [menuBtn] }];
    const out: OutMsg[] = [];
    const withNumber = due.filter((d) => d.phone);
    for (const d of withNumber.slice(0, 5)) out.push(await reminderLink(env, d.id, d.name, d.balanceMinor, d.phone!));
    const rest = due.filter((d) => !d.phone).map((d) => d.name);
    if (withNumber.length > 5) rest.push(...withNumber.slice(5).map((d) => d.name));
    if (rest.length) out.push({ text: t(lang, "ud.no_number", { names: rest.join(", ") }) });
    out[out.length - 1] = { ...out[out.length - 1], buttons: [menuBtn] };
    return out;
  }

  if (verb === "newudhaar") {
    return askAmountFor(env, { ...blankDraft(), type: "CREDIT_GIVEN", partyKind: "CUSTOMER", paymentMode: "CREDIT", category: "sales", confidence: 0.95 }, t(lang, "menu.udhaar"));
  }

  const p = parties.find((x) => x.id === id);
  if (!p) return [{ text: t(lang, "stale") }];
  const bal = owing(p);

  if (verb === "party") {
    const rows = await loadRows(env.db, { partyId: p.id });
    const lines = rows.slice(-5).reverse().map((r) => `• ${shortDate(r.date)} · ${TYPE_LABEL[r.type][lang]} · ${formatINR(r.amountMinor)}`);
    const head = t(lang, bal > 0 ? "ud.bal_owes" : bal < 0 ? "ud.bal_you_owe" : "ud.bal_zero", { name: p.name, amt: formatINR(Math.abs(bal)) });
    const dueRow = bal > 0 ? (await udhaarBook(env.db, env.today)).find((r) => r.id === p.id) : undefined;
    const extra = dueRow ? [dueRow.ageDays ? t(lang, "ud.age", { n: dueRow.ageDays }) : "", dueRow.lastRemindedDays === null ? "" : dueRow.lastRemindedDays === 0 ? t(lang, "ud.reminded_today") : t(lang, "ud.reminded", { n: dueRow.lastRemindedDays })].filter(Boolean) : [];
    const text = [head, ...extra, ...(lines.length ? ["", t(lang, "ud.recent"), ...lines] : [])].join("\n");
    const buttons = bal > 0
      ? [{ id: `a:gotpay:${p.id}`, title: t(lang, "btn.got_payment") }, { id: `a:gave:${p.id}`, title: t(lang, "btn.give_more") }, { id: `a:remind:${p.id}`, title: t(lang, "btn.remind") }]
      : bal < 0 ? [{ id: `a:ipaid:${p.id}`, title: t(lang, "btn.i_paid") }, menuBtn] : [{ id: `a:gave:${p.id}`, title: t(lang, "btn.give_more") }, menuBtn];
    return [{ text, buttons }];
  }

  if (verb === "gotpay" || verb === "ipaid") {
    if (bal === 0) return [{ text: t(lang, "ud.bal_zero", { name: p.name }), buttons: [menuBtn] }];
    return [{ text: t(lang, "ud.how_much", { name: p.name }), buttons: [{ id: `a:settle:${p.id}:full`, title: t(lang, "btn.full", { amt: formatINR(Math.abs(bal)) }) }, { id: `a:settle:${p.id}:part`, title: t(lang, "btn.part") }, menuBtn] }];
  }

  if (verb === "settle" || verb === "gave") {
    if (!can(env.member.role, "record")) return [{ text: t(lang, "perm.denied") }];
    const draft: Draft = verb === "gave"
      ? { ...blankDraft(), type: "CREDIT_GIVEN", party: p.name, partyKind: p.kind, paymentMode: "CREDIT", category: "sales", confidence: 0.95 }
      : { ...blankDraft(), type: bal > 0 ? "CUSTOMER_PAYMENT" : "SUPPLIER_PAYMENT", party: p.name, partyKind: p.kind, paymentMode: "CASH", confidence: 0.95 };
    if (verb === "settle" && arg2 === "full") return runBatch(env, { msgId: null, method: "TEXT", lang, queue: [{ draft: { ...draft, amount: Math.abs(bal) / 100 }, idx: 0, skip: [], asked: true }] });
    // part payment: a quarter, half or three quarters of what is owed in one tap (whole rupees), or type any amount
    const whole = Math.floor(Math.abs(bal) / 100);
    const chips = verb === "settle" ? ([[1, 4, "¼"], [1, 2, "½"], [3, 4, "¾"]] as const).map(([n, d, sym]) => ({ amount: Math.floor((whole * n) / d), label: `${sym} · ${formatINR(Math.floor((whole * n) / d) * 100)}` })).filter((c) => c.amount >= 1 && c.amount < whole) : [];
    return askAmountFor(env, draft, p.name, chips);
  }

  if (verb === "remind") {
    if (bal <= 0) return [{ text: t(lang, "ud.bal_zero", { name: p.name }), buttons: [menuBtn] }];
    const phone = (await env.db.party.findFirst({ where: { id: p.id }, select: { phoneEnc: true } }))?.phoneEnc;
    const number = phone ? decrypt(phone) : null;
    if (!number) {
      await createPending(env, "CLARIFY", { phoneFor: p.id } satisfies PhoneP);
      return [{ text: t(lang, "ud.ask_phone", { name: p.name }) }];
    }
    return [{ ...(await reminderLink(env, p.id, p.name, bal, number)), buttons: [menuBtn] }];
  }
  return [{ text: t(lang, "stale") }];
}

async function handleAction(env: Env, id: string): Promise<OutMsg[]> {
  const [kind, verb, arg, arg2, arg3] = id.split(":");
  const lang = env.lang;
  const role = env.member.role;
  const mine = async (txnId: string) => {
    const f = await getLiveTxn(env.db, txnId);
    return f && (can(role, f.createdById === env.member.id ? "reverse.own" : "reverse.any") ? f : "denied");
  };
  if (kind === "m") {
    const q = MENU_QUERIES[verb];
    if (!q) return [{ text: t(lang, "stale") }];
    if (!can(role, "query.full") && (q.period !== "today" || q.metric !== "spend")) return [{ text: t(lang, "perm.denied") }];
    const spec = { metric: q.metric, period: q.period, from: null, to: null, category: null, item: null, party: null, minAmount: null, maxAmount: null, breakdown: false, limit: null };
    return answerQuery(env, spec);
  }
  switch (verb) {
    case "qf": {
      const last = getCoach(env).lastQuery?.spec as QuerySpec | undefined;
      const period = (PERIOD_NAMES as readonly string[]).includes(arg) ? (arg as QuerySpec["period"]) : null;
      if (!period || !can(role, "query.full")) return [{ text: t(lang, "stale") }];
      return answerQuery(env, { ...(last ?? { metric: "spend", category: null, item: null, party: null, minAmount: null, maxAmount: null, breakdown: false, limit: null }), period, from: null, to: null } as QuerySpec);
    }
    case "cashok": {
      if (!can(role, "record")) return [{ text: t(lang, "perm.denied") }];
      return recordCashCount(env, (await balances(env.db)).cashMinor);
    }
    case "cashdiff": {
      if (!can(role, "record")) return [{ text: t(lang, "perm.denied") }];
      await createPending(env, "CLARIFY", { cashCount: true } satisfies TypedAmountP);
      return [{ text: t(lang, "cash.ask") }];
    }
    case "menu": return [menuList(env, t(lang, "menu.head"))];
    case "howto": return [{ text: t(lang, "howto.examples"), buttons: [{ id: "a:menu", title: t(lang, "btn.menu") }] }];
    case "tour": return handleTour(env, arg);
    case "plan": case "budgets": case "bnew": case "bset": case "bshow": case "bdel": case "recs": case "rnew": case "rset": case "rday": case "rshow": case "rdel": case "recgo": case "recamt": case "recskip": case "bamt": case "ramt":
      return handlePlan(env, verb, arg, arg2, arg3);
    case "team": case "tm": case "tadd": case "tnew": case "tchg": case "tset": case "tdel": return handleTeam(env, verb, arg, arg2);
    case "autoremind": return handleAutoRemind(env, arg === "on" || arg === "off" ? arg : "show");
    case "udhaar": case "party": case "gotpay": case "ipaid": case "settle": case "gave": case "remind": case "remindall": case "newudhaar": return handleUdhaar(env, verb, arg, arg2);
    case "mode": {
      const f = await mine(arg);
      if (f === "denied") return [{ text: t(lang, "perm.denied") }];
      if (!f || !(PAYMENT_MODES as readonly string[]).includes(arg2)) return [{ text: t(lang, "stale") }];
      const next = { ...toResolved(f), paymentMode: arg2 as PaymentMode };
      return gateFor(env, f) ? askStepUp(env, { action: "edit", txnId: f.id, next }) : execEdit(env, f.id, next);
    }
    case "undolast": return startUndo(env, null);
    case "dash": {
      const url = await env.deps.dashboardUrl?.({ id: env.member.id, businessId: env.biz.id });
      return [{ text: url ? t(lang, "dash.link", { url }) : t(lang, "dash.off") }];
    }
    case "lang": {
      if (!can(role, "settings")) return [{ text: t(lang, "perm.denied") }];
      return [{ text: t(lang, "lang.pick"), list: { button: t(lang, "btn.choose"), rows: [...LANGS.map((l) => ({ id: `a:setlang:${l}`, title: LANG_NAMES[l] })), { id: "a:setlang:auto", title: t(lang, "lang.auto_row") }] } }];
    }
    case "setlang": {
      if (!can(role, "settings")) return [{ text: t(lang, "perm.denied") }];
      const v = arg === "auto" ? null : (LANGS as readonly string[]).includes(arg) ? (arg as Lang) : undefined;
      if (v === undefined) return [{ text: t(lang, "stale") }];
      await env.db.business.update({ where: { id: "" }, data: { preferredLanguage: v } });
      await audit(env.db, env.actor, "business.language", "Business", env.biz.id, { from: env.biz.preferredLanguage }, { to: v });
      return [{ text: v ? t(v, "lang.set", { lang: LANG_NAMES[v] }) : t(lang, "lang.auto"), buttons: [{ id: "a:menu", title: t(v ?? lang, "btn.menu") }] }];
    }
    case "undo": {
      const ids = (arg ?? "").split(",").filter(Boolean);
      const found: FoundTxn[] = [];
      for (const i of ids) { const f = await mine(i); if (f === "denied") return [{ text: t(lang, "perm.denied") }]; if (f) found.push(f); }
      if (!found.length) return [{ text: t(lang, "stale") }];
      if (found.some((f) => gateFor(env, f))) return askStepUp(env, { action: "undo", txnId: found[0].id, more: found.slice(1).map((f) => f.id) });
      return execUndo(env, found[0].id, found.slice(1).map((f) => f.id));
    }
    case "fix": {
      const rows: { id: string; title: string; description?: string }[] = [];
      for (const i of (arg ?? "").split(",").filter(Boolean)) {
        const f = await getLiveTxn(env.db, i);
        if (f) rows.push({ id: `a:cat:${f.id}:0`, title: Array.from(toLine(env, f)).slice(0, 24).join(""), description: `#${f.seq}` });
      }
      return rows.length ? [{ text: t(lang, "pick.entry"), list: { button: t(lang, "btn.choose"), rows } }] : [{ text: t(lang, "stale") }];
    }
    case "cat": {
      const f = await mine(arg);
      if (f === "denied") return [{ text: t(lang, "perm.denied") }];
      if (!f) return [{ text: t(lang, "stale") }];
      const page = Math.max(0, Number(arg2) || 0);
      // the categories this business actually uses come first
      const cats = await env.db.category.findMany({ where: { archived: false, kind: { in: ["STOCK", "OPERATING"] } }, include: { _count: { select: { txns: true } } } });
      cats.sort((x, y) => y._count.txns - x._count.txns || x.name.localeCompare(y.name));
      const slice = cats.slice(page * 9, page * 9 + 9);
      const rows = slice.map((c) => ({ id: `a:setcat:${f.id}:${c.slug}`, title: Array.from(categoryLabel(c.slug, c.name, lang)).slice(0, 24).join("") }));
      if (cats.length > (page + 1) * 9) rows.push({ id: `a:cat:${f.id}:${page + 1}`, title: t(lang, "btn.more") });
      return [{ text: `${t(lang, "pick.category")}\n${toLine(env, f)}`, list: { button: t(lang, "btn.choose"), rows } }];
    }
    case "flip": {
      const f = await mine(arg);
      if (f === "denied") return [{ text: t(lang, "perm.denied") }];
      if (!f || !flippable(f)) return [{ text: t(lang, "stale") }];
      const have = new Set(env.ctx.cats.map((c) => c.slug));
      const toExpense = f.type === "INCOME";
      const target = toExpense
        ? (groupOfWords(f.description ?? "")?.group ?? "other_expense")
        : (() => { const p = productOf(f.description ?? ""); return p ? incomeFor(p, have) : "sales"; })();
      const r = applyChange(env, f, { amount: null, category: have.has(target) ? target : toExpense ? "other_expense" : "sales", party: null, date: null, description: null });
      if (r === null) return [{ text: t(lang, "edit.notfound") }];
      if (r === "same") return [withMenu({ text: t(lang, "edit.same", { amt: formatINR(f.amountMinor) }) }, env)];
      return gateFor(env, f) ? askStepUp(env, { action: "edit", txnId: f.id, next: r.next }) : execEdit(env, f.id, r.next);
    }
    case "chg": {
      const f = await mine(arg);
      if (f === "denied" || !can(role, "edit")) return [{ text: t(lang, "perm.denied") }];
      if (!f) return [{ text: t(lang, "stale") }];
      const rows = [
        { id: `a:cat:${f.id}:0`, title: t(lang, "chg.category") },
        { id: `a:chamt:${f.id}`, title: t(lang, "chg.amount") },
        { id: `a:chmode:${f.id}`, title: t(lang, "chg.mode") },
        { id: `a:chdate:${f.id}`, title: t(lang, "chg.date") },
        { id: `a:chparty:${f.id}`, title: t(lang, "chg.person") },
        ...(flippable(f) ? [{ id: `a:flip:${f.id}`, title: t(lang, f.type === "INCOME" ? "btn.flip_to_exp" : "btn.flip_to_sale") }] : []),
      ];
      return [{ text: t(lang, "chg.what", { line: toLine(env, f) }), list: { button: t(lang, "btn.choose"), rows } }];
    }
    case "chamt": {
      const f = await mine(arg);
      if (f === "denied") return [{ text: t(lang, "perm.denied") }];
      if (!f) return [{ text: t(lang, "stale") }];
      await createPending(env, "CLARIFY", { editAmount: f.id } satisfies TypedAmountP);
      return [{ text: t(lang, "chg.ask_amount", { line: toLine(env, f) }) }];
    }
    case "chmode": {
      const f = await mine(arg);
      if (f === "denied") return [{ text: t(lang, "perm.denied") }];
      if (!f) return [{ text: t(lang, "stale") }];
      return [{ text: t(lang, "chg.pick_mode"), list: { button: t(lang, "btn.choose"), rows: (["CASH", "UPI", "CARD", "BANK"] as const).map((m) => ({ id: `a:mode:${f.id}:${m}`, title: MODE_LABEL[m][lang] })) } }];
    }
    case "chdate": {
      const f = await mine(arg);
      if (f === "denied") return [{ text: t(lang, "perm.denied") }];
      if (!f) return [{ text: t(lang, "stale") }];
      return [{ text: t(lang, "chg.pick_date"), buttons: [
        { id: `a:setdate:${f.id}:${env.today}`, title: t(lang, "qf.today") },
        { id: `a:setdate:${f.id}:${addDays(env.today, -1)}`, title: t(lang, "qf.yesterday") },
        { id: `a:setdate:${f.id}:${addDays(env.today, -2)}`, title: t(lang, "chg.two_days") },
      ] }];
    }
    case "setdate": {
      const f = await mine(arg);
      if (f === "denied") return [{ text: t(lang, "perm.denied") }];
      if (!f || !/^\d{4}-\d{2}-\d{2}$/.test(arg2 ?? "") || arg2 > env.today) return [{ text: t(lang, "stale") }];
      const r = applyChange(env, f, { amount: null, category: null, party: null, date: arg2, description: null });
      if (r === null) return [{ text: t(lang, "edit.notfound") }];
      if (r === "same") return [withMenu({ text: t(lang, "edit.same", { amt: formatINR(f.amountMinor) }) }, env)];
      return gateFor(env, f) ? askStepUp(env, { action: "edit", txnId: f.id, next: r.next }) : execEdit(env, f.id, r.next);
    }
    case "chparty": {
      const f = await mine(arg);
      if (f === "denied") return [{ text: t(lang, "perm.denied") }];
      if (!f) return [{ text: t(lang, "stale") }];
      const people = env.ctx.parties.slice(0, 9);
      if (!people.length) return [withMenu({ text: t(lang, "chg.no_people") }, env)];
      return [{ text: t(lang, "chg.pick_person"), list: { button: t(lang, "btn.choose"), rows: people.map((p) => ({ id: `a:setparty:${f.id}:${p.id}`, title: Array.from(p.name).slice(0, 24).join("") })) } }];
    }
    case "setparty": {
      const f = await mine(arg);
      if (f === "denied") return [{ text: t(lang, "perm.denied") }];
      const p = env.ctx.parties.find((x) => x.id === arg2);
      if (!f || !p) return [{ text: t(lang, "stale") }];
      const r = applyChange(env, f, { amount: null, category: null, party: p.name, date: null, description: null });
      if (r === null) return [{ text: t(lang, "edit.notfound") }];
      if (r === "same") return [withMenu({ text: t(lang, "edit.same", { amt: formatINR(f.amountMinor) }) }, env)];
      return gateFor(env, f) ? askStepUp(env, { action: "edit", txnId: f.id, next: r.next }) : execEdit(env, f.id, r.next);
    }
    case "setcat": {
      const f = await mine(arg);
      if (f === "denied") return [{ text: t(lang, "perm.denied") }];
      if (!f) return [{ text: t(lang, "stale") }];
      const r = applyChange(env, f, { amount: null, category: arg2, party: null, date: null, description: null });
      if (r === null) return [{ text: t(lang, "edit.notfound") }];
      if (r === "same") return [withMenu({ text: t(lang, "edit.same", { amt: formatINR(f.amountMinor) }) }, env)];
      const learn = r.next.categorySlug && f.description ? { slug: r.next.categorySlug, alias: f.description } : null;
      return gateFor(env, f) ? askStepUp(env, { action: "edit", txnId: f.id, next: r.next, learn }) : execEdit(env, f.id, r.next, learn);
    }
    default: return [{ text: t(lang, "stale") }];
  }
}

// A fresh message

/**
 * One entry, sent in pieces. While a question about an entry is open, a short message that is not a complete entry by itself is the next piece
 * of it: "250" then "tea powder", "bought sugar" then "2 kg" then "100". The pieces are read together as one message. A complete entry
 * ("milk 300") is never joined: it is a new thing, whatever was open.
 */
/** Is this message a whole entry by itself (an item or person, a kind of record and an amount), as opposed to one piece of one? */
function isCompleteEntry(env: Env, text: string): boolean {
  const alone = interpretByRules(text, env.ctx.nlu);
  return alone.intent === "record" && alone.drafts.length > 0 && alone.drafts.every((d) => d.amount !== null && d.type !== null && !!(d.description || d.category || d.party));
}

async function joinWithQuestion(env: Env, p: { id: string; payload: unknown; createdAt: Date }, text: string): Promise<string | null> {
  const src = (p.payload as { srcText?: string } | null)?.srcText;
  if (!src || env.now.getTime() - p.createdAt.getTime() > 5 * 60_000 || normalize(text).split(" ").length > 6) return null;
  const alone = interpretByRules(text, env.ctx.nlu);
  const piece = (alone.intent === "record" && alone.drafts.length > 0) || !!interpretFragment(text, env.ctx);
  if (isCompleteEntry(env, text)) { await claim(env, p.id); return null; } // a new entry: the unfinished one is dropped
  if (!piece) return null;
  if (!(await claim(env, p.id))) return null;
  return `${src} ${text}`;
}

/** A short message that only adds a detail ("upi", "from ramesh", "yesterday") belongs to the entry they just made. */
async function followUpLast(env: Env, text: string): Promise<OutMsg[] | null> {
  if (!can(env.member.role, "edit")) return null;
  const fu = readFollowUp(text, env.today);
  if (!fu) return null;
  const [last] = await findTargets(env.db, { which: "last", category: null, item: null, party: null, date: null, amount: null, type: null }, env.ctx.parties, 1);
  if (!last || last.createdById !== env.member.id || env.now.getTime() - last.createdAt.getTime() > 10 * 60_000) return null;
  let party: { id: string; name: string } | null = null;
  if (fu.partyText) {
    const fp = findParty(fu.partyText, env.ctx.parties);
    if (!fp.party) return null; // not someone in the book: not a follow-up, read it as a new message
    party = fp.party;
  }
  const next: Resolved = { ...toResolved(last) };
  if (fu.mode) next.paymentMode = fu.mode;
  if (fu.date && fu.date <= env.today) next.date = fu.date;
  if (party) { next.partyId = party.id; next.partyName = party.name; }
  if (next.paymentMode === last.paymentMode && next.date === last.date && next.partyId === last.partyId) return [{ text: t(env.lang, "edit.same", { amt: formatINR(last.amountMinor) }) }];
  return gateFor(env, last) ? askStepUp(env, { action: "edit", txnId: last.id, next }) : execEdit(env, last.id, next);
}

const RECENT_MS = 10 * 60_000;
const REPEATABLE = new Set<TxnType>(["INCOME", "EXPENSE", "PURCHASE", "CREDIT_GIVEN", "CREDIT_RECEIVED"]);
const lastOwn = async (env: Env): Promise<FoundTxn | null> => {
  const [last] = await findTargets(env.db, { which: "last", category: null, item: null, party: null, date: null, amount: null, type: null }, env.ctx.parties, 1);
  return last && last.createdById === env.member.id && env.now.getTime() - last.createdAt.getTime() <= RECENT_MS ? last : null;
};

/** "no, 350" / "I meant sugar" / "oops": a person fixing what they just said, with no menu and no "edit" word. */
async function correctLast(env: Env, text: string): Promise<OutMsg[] | null> {
  if (!can(env.member.role, "edit")) return null;
  const c = readCorrection(text);
  if (!c) return null;
  const last = await lastOwn(env);
  if (!last) return null;
  if ("undo" in c) return startUndo(env, null);
  const change: Change = { amount: "amount" in c ? c.amount : null, category: null, party: null, date: null, description: "item" in c ? c.item : null };
  if ("item" in c && last.type !== "INCOME") {
    const g = groupOfWords(c.item)?.group;
    if (g && g !== last.categorySlug && env.ctx.cats.some((x) => x.slug === g)) change.category = g;
  }
  const r = applyChange(env, last, change);
  if (r === null) return null;
  if (r === "same") return [{ text: t(env.lang, "edit.same", { amt: formatINR(last.amountMinor) }) }];
  return gateFor(env, last, r.next.amountMinor) ? askStepUp(env, { action: "edit", txnId: last.id, next: r.next }) : execEdit(env, last.id, r.next);
}

/** "90 units" after "veg puff 30": is ₹30 each or the total? Ask once, then keep the quantity either way. */
async function quantityForLast(env: Env, text: string): Promise<OutMsg[] | null> {
  if (!can(env.member.role, "edit")) return null;
  const q = readQuantityOnly(text);
  if (!q) return null;
  const last = await lastOwn(env);
  if (!last || !["INCOME", "EXPENSE", "PURCHASE"].includes(last.type) || last.meta?.quantity) return null;
  const base = toResolved(last);
  const total: Resolved = { ...base, meta: { ...base.meta, quantity: q.quantity, unit: q.unit } };
  const each: Resolved = { ...total, amountMinor: Math.round(last.amountMinor * q.quantity) };
  // When the shop's own history says this item costs about that much each, the meaning is clear: no question
  const key = itemKey(last.description);
  const st = key ? env.ctx.prices[priceKey(last.type, key)] : undefined;
  if (st && st.n >= 3 && last.amountMinor >= st.medianMinor * 0.5 && last.amountMinor <= st.medianMinor * 2 && !gateFor(env, last, each.amountMinor)) return execEdit(env, last.id, each);
  const id = await createPending(env, "CONFIRM_EDIT", { mode: "edit", candidates: [last.id], change: null, lang: env.lang, txnId: last.id, next: each, altNext: total, confirm: true, learn: null });
  const what = `${q.quantity} ${q.unit}`;
  return [{ text: t(env.lang, "qty.each", { what, each: formatINR(last.amountMinor), total: formatINR(each.amountMinor), item: last.description ?? "" }), buttons: yesNoButtons(id, env.lang) }];
}

/** "30 veg puff": a number before a countable product could be pieces or rupees. Unless the shop's usual price says it is the price, ask. */
function markNumber(env: Env, text: string, d: Draft) {
  const m = text.trim().match(/^(\d+(?:\.\d+)?)\s+([^\d]+)$/);
  if (!m || d.amount !== Number(m[1]) || d.quantity || d.party || d.ambiguity || !d.description || !productOf(d.description) || /(?:₹|rs\.?|rupe)/i.test(text)) return;
  const key = itemKey(d.description);
  const st = key ? env.ctx.prices[priceKey(d.type ?? "INCOME", key)] : undefined;
  if (st && st.n >= 3 && d.amount * 100 >= st.medianMinor * 0.5 && d.amount * 100 <= st.medianMinor * 2) return;
  d.ambiguity = "number";
}

const CHIP_METRICS = new Set(["spend", "income", "summary", "net", "top_expenses"]);
const CHIP_PERIODS: Record<string, string[]> = { today: ["yesterday", "this_week"], yesterday: ["today", "this_week"], this_week: ["today", "this_month"], this_month: ["today", "this_week"] };

/** Answer a question: the picture for a summary, the numbers, and one-tap follow-ups ("Yesterday", "This week") so the next question needs no typing. */
async function answerQuery(env: Env, spec: QuerySpec): Promise<OutMsg[]> {
  const { lang } = env;
  await setCoach(env, { ...getCoach(env), lastQuery: { spec, at: env.now.getTime() } });
  let answer = await runQuery(spec, { db: env.db, today: env.today, lang, categories: env.ctx.cats });
  if (!answer.buttons && !answer.list) {
    const mine = [...(CHIP_METRICS.has(spec.metric) && can(env.member.role, "query.full") && !spec.from ? (CHIP_PERIODS[spec.period ?? "today"] ?? ["today", "this_month"]) : [])];
    const chips = mine.map((p) => ({ id: `a:qf:${p}`, title: t(lang, `qf.${p}` as MsgKey) }));
    const cash = spec.metric === "cash_balance" && can(env.member.role, "record") ? [{ id: "a:cashok", title: t(lang, "btn.cash_ok") }, { id: "a:cashdiff", title: t(lang, "btn.cash_diff") }] : [];
    answer = { ...answer, buttons: [...chips, ...cash, { id: "a:menu", title: t(lang, "btn.menu") }].slice(0, 3) };
  }
  const pic = spec.metric === "summary" && !spec.category && !spec.item && !spec.party ? await receiptPicture(env, spec) : null;
  return pic ? [pic, answer] : [answer];
}

/** Records a cash count against what the books say, and says whether it matches. */
async function recordCashCount(env: Env, counted: number): Promise<OutMsg[]> {
  const expected = (await balances(env.db)).cashMinor;
  await env.db.cashCount.create({ data: { businessId: "", memberId: env.member.id, countedMinor: counted, expectedMinor: expected } });
  const diff = counted - expected;
  const key: MsgKey = diff === 0 ? "cash.match" : diff < 0 ? "cash.short" : "cash.over";
  return [{ text: `${t(env.lang, key, { counted: formatINR(counted), expected: formatINR(expected), diff: formatINR(Math.abs(diff)) })}\n${t(env.lang, "cash.saved")}`, buttons: [{ id: "a:menu", title: t(env.lang, "btn.menu") }] }];
}

/** The receipt-style picture for an asked-for summary. Null on any trouble: the text answer always goes out. */
async function receiptPicture(env: Env, q: QuerySpec): Promise<OutMsg | null> {
  try {
    const p: Period = q.from && q.to ? { from: q.from, to: q.to, label: "custom", key: "custom" } as Period : resolvePeriod(q.period ?? "today", env.today);
    const card = await cardForPeriod(env.db, p, env.today, env.biz.name);
    if (!card) return null;
    const { renderSummaryJpeg } = await import("../summary-image");
    return { text: `${card.title} · ${card.dateLabel}`, image: { bytes: await renderSummaryJpeg(card), mime: "image/jpeg" } };
  } catch (e) {
    console.error("receipt picture failed:", (e as Error).message);
    return null;
  }
}

const BULK_MAX = 50;

/** "move all milk to supplies", "mark all milk from yesterday as UPI": finds the entries, says how many, and changes them only after one Yes. */
async function bulkFix(env: Env, text: string): Promise<OutMsg[] | null> {
  const fix = readBulkFix(text);
  if (!fix) return null;
  const { lang } = env;
  if (!can(env.member.role, "edit")) return [{ text: t(lang, "perm.denied") }];
  let target: { category?: string; mode?: PaymentMode; label: string };
  if ("category" in fix.set) {
    const cat = findCategory(fix.set.category, env.ctx.cats);
    if (!cat) return null;
    target = { category: cat.slug, label: categoryLabel(cat.slug, cat.name, lang) };
  } else target = { mode: fix.set.mode, label: MODE_LABEL[fix.set.mode][lang] };
  const found = await findTargets(env.db, { which: null, category: null, item: fix.item, party: null, date: null, amount: null, type: null }, env.ctx.parties, BULK_MAX + 1);
  const range = fix.period ? resolvePeriod(fix.period, env.today) : null;
  const all = found.filter((f) => ["INCOME", "EXPENSE", "PURCHASE"].includes(f.type) && (!range || (f.date >= range.from && f.date <= range.to)));
  const allowed = all.filter((f) => f.createdById === env.member.id || can(env.member.role, "reverse.any"));
  if (!allowed.length) return [{ text: t(lang, "bulk.none", { item: fix.item }) }];
  if (allowed.length > BULK_MAX) return [{ text: t(lang, "bulk.too_many", { n: BULK_MAX }) }];
  if (allowed.some((f) => gateFor(env, f))) return [{ text: t(lang, "bulk.pin") }];
  const id = await createPending(env, "CONFIRM_EDIT", { mode: "edit", candidates: allowed.map((f) => f.id), change: null, lang, bulk: { ids: allowed.map((f) => f.id), category: target.category ?? null, mode: target.mode ?? null, item: fix.item } });
  const total = allowed.reduce((s, f) => s + f.amountMinor, 0);
  return [{ text: t(lang, "bulk.confirm", { n: allowed.length, item: fix.item, total: formatINR(total), to: target.label }), buttons: yesNoButtons(id, lang) }];
}

async function runBulk(env: Env, b: { ids: string[]; category: string | null; mode: string | null; item: string }): Promise<OutMsg[]> {
  let done = 0;
  for (const id of b.ids) {
    const f = await getLiveTxn(env.db, id);
    if (!f) continue;
    let next: Resolved | null = null;
    if (b.category) { const r = applyChange(env, f, { amount: null, category: b.category, party: null, date: null, description: null }); if (r && r !== "same") next = r.next; }
    else if (b.mode && f.paymentMode !== b.mode) next = { ...toResolved(f), paymentMode: b.mode as PaymentMode };
    if (!next || gateFor(env, f)) continue;
    await execEdit(env, f.id, next, b.category && f.description ? { slug: b.category, alias: f.description } : null);
    done++;
  }
  return [withMenu({ text: t(env.lang, "bulk.done", { n: done }) }, env)];
}

/** "will my cash last?", "cash forecast": where the money is likely to be at month end, said as an estimate. */
async function forecastCommand(env: Env, text: string): Promise<OutMsg[] | null> {
  if (!/\b(cash\s*forecast|forecast(?:\s+my)?\s+cash|will\s+(?:my\s+|the\s+)?(?:cash|money)\s+(?:last|be\s+enough)|cash\s+(?:needed|required)\s+(?:this|till|by)\s+month|month\s*end\s+cash)\b/i.test(text)) return null;
  const { lang } = env;
  if (!can(env.member.role, "query.full")) return [{ text: t(lang, "perm.denied") }];
  const month = env.today.slice(0, 7);
  const [b, recs, rows] = await Promise.all([balances(env.db), env.db.recurring.findMany({}), loadRows(env.db, { from: addDays(env.today, -13), to: env.today })]);
  const unpaid = recs.filter((r) => r.lastPeriod !== month);
  const byDay = new Map<string, { date: string; sales: number; spend: number }>();
  for (const r of rows) { const c = contribution(r); const d = byDay.get(r.date) ?? { date: r.date, sales: 0, spend: 0 }; d.sales += c.sales; d.spend += c.purchases + c.opex + c.salary; byDay.set(r.date, d); }
  const left = Number(endOfMonth(env.today).slice(8)) - Number(env.today.slice(8));
  const f = cashForecast({ nowMinor: b.cashMinor + b.bankMinor, dueMinor: unpaid.reduce((s, r) => s + r.amountMinor, 0), rows: [...byDay.values()], today: env.today, daysLeft: left });
  if (!f) return [withMenu({ text: t(lang, "fc.thin") }, env)];
  const lines = [t(lang, "fc.now", { amt: formatINR(f.nowMinor) })];
  if (unpaid.length) lines.push(t(lang, "fc.due", { list: unpaid.map((r) => `${budgetName(env, r.categorySlug)} ${formatINR(r.amountMinor)}`).join(", ") }));
  if (left > 0) lines.push(t(lang, "fc.pace", { days: f.basedOnDays, in: formatINR(f.perDayIn * f.daysLeft), out: formatINR(f.perDayOut * f.daysLeft), left }));
  lines.push(t(lang, "fc.end", { amt: formatINR(Math.abs(f.endMinor)), sign: f.endMinor < 0 ? "-" : "" }));
  if (f.endMinor < 0) lines.push(t(lang, "fc.short", { amt: formatINR(-f.endMinor) }));
  lines.push(t(lang, "q.not_profit"));
  return [withMenu({ text: lines.join("\n") }, env)];
}

const autoRemindOn = (env: Env) => !!(env.biz.settings as { autoRemind?: boolean } | null)?.autoRemind;

/** "auto reminders", "auto reminders on", "turn off auto reminders": show or change the automatic customer reminders. */
function autoRemindCommand(env: Env, text: string): Promise<OutMsg[]> | null {
  const m = text.trim().match(/^(?:turn\s+)?(?:(on|off)\s+)?(?:auto(?:matic)?[\s-]*)remind(?:er)?s?(?:\s+(on|off))?\W*$/i);
  if (!m) return null;
  return handleAutoRemind(env, ((m[1] ?? m[2]) as string | undefined)?.toLowerCase() ?? "show");
}

async function handleAutoRemind(env: Env, arg: string): Promise<OutMsg[]> {
  const { lang } = env;
  if (!can(env.member.role, "settings")) return [{ text: t(lang, "perm.denied") }];
  if (!udhaarTemplate()) return [{ text: t(lang, "ar.unavailable") }];
  const on = autoRemindOn(env);
  if (arg === "show") return [{ text: t(lang, on ? "ar.on" : "ar.off", { days: OVERDUE_DAYS }), buttons: [{ id: `a:autoremind:${on ? "off" : "on"}`, title: t(lang, on ? "btn.ar_off" : "btn.ar_on") }] }];
  const next = arg === "on";
  if (next !== on) {
    const settings = { ...((env.biz.settings as Record<string, unknown> | null) ?? {}), autoRemind: next };
    await rawDb.business.update({ where: { id: env.biz.id }, data: { settings: settings as Prisma.InputJsonValue } });
    env.biz.settings = settings as typeof env.biz.settings;
    await audit(env.db, env.actor, "business.auto_remind", "Business", env.biz.id, { from: on }, { to: next });
  }
  return [{ text: t(lang, next ? "ar.on" : "ar.off", { days: OVERDUE_DAYS }) }];
}

/** "again", "one more", "milk again": do that entry once more, dated today. */
async function repeatLast(env: Env, inb: Inbound, text: string): Promise<OutMsg[] | null> {
  if (!can(env.member.role, "record")) return null;
  const r = readRepeat(text);
  if (!r) return null;
  let src: FoundTxn | null = null;
  if (r.kind === "last") src = await lastOwn(env);
  else {
    const rows = await findTargets(env.db, { which: null, category: null, item: r.item, party: null, date: null, amount: null, type: null }, env.ctx.parties, 5);
    src = rows.find((x) => REPEATABLE.has(x.type)) ?? null;
  }
  if (!src || !REPEATABLE.has(src.type)) return null;
  const draft: Draft = { ...blankDraft(), type: src.type, amount: src.amountMinor / 100, category: src.categorySlug, description: src.description, date: env.today, paymentMode: src.paymentMode, party: src.partyName, confidence: 1 };
  return runBatch(env, { msgId: inb.messageId, method: inb.method, lang: env.lang, queue: [{ draft, idx: 0, skip: ["duplicate"], asked: true }] });
}

/** "sugar 100 same": the same person and way of paying as the entry before it. Returns the interpreted entry, or null. */
async function sameWayEntry(env: Env, inb: Inbound, text: string): Promise<OutMsg[] | null> {
  if (!can(env.member.role, "record")) return null;
  const rest = stripSameWay(text);
  if (!rest) return null;
  const last = await lastOwn(env);
  if (!last) return null;
  const i = await interpret(rest, env.ctx.nlu);
  if (i.intent !== "record" || i.drafts.length !== 1) return null;
  const d = i.drafts[0];
  const draft: Draft = { ...d, party: d.party ?? last.partyName, paymentMode: d.paymentMode ?? (last.paymentMode === "CREDIT" ? null : last.paymentMode) };
  return runBatch(env, { msgId: inb.messageId, method: inb.method, lang: env.lang, queue: [{ draft, idx: 0, skip: [] }], srcText: rest });
}

/** "and yesterday?", "what about milk?": the question just answered, with one thing changed. */
async function followUpQuery(env: Env, text: string): Promise<OutMsg[] | null> {
  const lq = getCoach(env).lastQuery;
  if (!lq || env.now.getTime() - lq.at > RECENT_MS) return null;
  const spec = readQueryFollowUp(text, lq.spec as QuerySpec, (q) => interpretByRules(q, env.ctx.nlu).query);
  if (!spec) return null;
  if (!can(env.member.role, "query.full") && (spec.period !== "today" || QUERY_NEEDS_FULL.has(spec.metric))) return null;
  return answerQuery(env, spec);
}

async function handleNew(env: Env, inb: Inbound): Promise<OutMsg[]> {
  if (inb.method === "IMAGE" || inb.method === "DOCUMENT") {
    if (!can(env.member.role, "record")) return [{ text: t(env.lang, "perm.denied") }];
    if (!inb.media) return [{ text: t(env.lang, "doc.unreadable") }];
    return receiveDocument({ bizName: env.biz.name, db: env.db, ctx: env.ctx, lang: env.lang, today: env.today, actor: env.actor, createPending: (p) => createPending(env, "CONFIRM_DOCUMENT", p) }, inb.media, env.text);
  }
  const text = env.text;
  if (!text) return [{ text: t(env.lang, "unknown") }];
  const ar = autoRemindCommand(env, text);
  if (ar) return ar;
  const fu = await followUpLast(env, text);
  if (fu) return fu;
  const talk = (await bulkFix(env, text)) ?? (await forecastCommand(env, text)) ?? (await quantityForLast(env, text)) ?? (await correctLast(env, text)) ?? (await repeatLast(env, inb, text)) ?? (await sameWayEntry(env, inb, text)) ?? (await followUpQuery(env, text));
  if (talk) return talk;
  if (can(env.member.role, "record") && looksLikeNarration(text) && (getCoach(env).teach === "offered" || (hasCue(text).sell && hasCue(text).buy))) return learnFromNarration(env, text);
  const i = await interpret(text, env.ctx.nlu);
  if (!env.biz.preferredLanguage && i.language && !detectLanguage(text).lang) env.lang = i.language;
  const lang = env.lang;
  const role = env.member.role;

  switch (i.intent) {
    case "greeting": return [menuList(env, t(lang, "greet", { addr: env.member.address ? `, ${capitalize(env.member.address)}` : "" }))];
    case "help": return [menuList(env, t(lang, "help"))];
    case "yes": case "no": return [withMenu({ text: t(lang, "unknown") }, env)];
    case "unknown": {
      // A half-sentence ("paid", "udhaar", "petrol", "ramesh"): work out what is known and ask for the rest, instead of giving up
      const frag = interpretFragment(text, env.ctx);
      if (frag?.kind === "known_party") return handleUdhaar(env, "party", frag.partyId, undefined);
      if (frag && can(role, "record")) {
        const prod = frag.kind === "item_word" ? productOf(frag.word) : null;
        const known = frag.kind === "item_word" && !prod ? applyMemory({ intent: "record", language: null, confidence: 0.8, drafts: [{ ...blankDraft(), description: frag.word, ambiguity: "item" as const, confidence: 0.8 }] } as never, frag.word, env.ctx.cats, env.ctx.nlu.memory).drafts[0] : null;
        const draft = frag.kind === "draft" ? frag.draft
          : known && known.type ? known
          : prod ? { ...blankDraft(), type: "INCOME" as const, category: incomeFor(prod, new Set(env.ctx.cats.map((c) => c.slug))), description: prod.name, confidence: 0.85 }
          : { ...blankDraft(), type: null, ambiguity: "item" as const, description: frag.word, confidence: 0.8 };
        return runBatch(env, { msgId: inb.messageId, method: inb.method, lang, queue: [{ draft, idx: 0, skip: [] }], srcText: text });
      }
      return [withMenu({ text: t(lang, "unknown") }, env)];
    }

    case "record": {
      if (!can(role, "record")) return [{ text: t(lang, "perm.denied") }];
      if (!i.drafts.length) return [{ text: t(lang, "unknown") }];
      if (i.drafts.length === 1) markNumber(env, text, i.drafts[0]);
      const queue: Item[] = i.drafts.map((draft, idx) => ({ draft, idx, skip: [] }));
      return runBatch(env, { msgId: inb.messageId, method: inb.method, lang, queue, ...(queue.length === 1 ? { srcText: text } : {}) });
    }

    case "query": {
      if (!i.query) return [{ text: t(lang, "q.unclear") }];
      if (!can(role, "query.full") && (i.query.period !== "today" || QUERY_NEEDS_FULL.has(i.query.metric))) return [{ text: t(lang, "perm.denied") }];
      return answerQuery(env, i.query);
    }

    case "edit": return i.edit ? startEdit(env, i.edit.target, i.edit.change) : [{ text: t(lang, "edit.notfound") }];
    case "undo": return startUndo(env, i.undo?.target ?? null);

    case "cash_count": {
      if (!can(role, "record") || i.cashCount === null) return [{ text: t(lang, "unknown") }];
      const counted = rupeesToMinor(i.cashCount);
      return recordCashCount(env, counted);
    }

    case "set_language": {
      if (!can(role, "settings") || !i.setLanguage) return [{ text: t(lang, "perm.denied") }];
      const v = i.setLanguage === "auto" ? null : i.setLanguage;
      await env.db.business.update({ where: { id: "" }, data: { preferredLanguage: v } });
      await audit(env.db, env.actor, "business.language", "Business", env.biz.id, { from: env.biz.preferredLanguage }, { to: v });
      const nl: Lang = v ?? lang;
      return [{ text: v ? t(nl, "lang.set", { lang: LANG_NAMES[nl] }) : t(lang, "lang.auto") }];
    }

    case "add_category": {
      if (!can(role, "settings") || !i.addCategory) return [{ text: t(lang, "perm.denied") }];
      const r = await addCustomCategory(env.db, { name: i.addCategory.name, kind: i.addCategory.kind, parentName: i.addCategory.parent }, env.actor);
      return [{ text: t(lang, r.created ? "cat.added" : "cat.exists", { name: r.name }) }];
    }

    case "set_pin": {
      if (!can(role, "settings")) return [{ text: t(lang, "perm.denied") }];
      if (env.member.pinHash) return [{ text: t(lang, "pin.exists") }];
      await createPending(env, "STEP_UP", { action: "set_pin" } satisfies StepUpP);
      return [{ text: t(lang, "pin.set_ask") }];
    }

    case "dashboard": case "export": {
      if (i.intent === "export" && !can(role, "export")) return [{ text: t(lang, "perm.denied") }];
      const url = await env.deps.dashboardUrl?.({ id: env.member.id, businessId: env.biz.id });
      if (!url) return [{ text: t(lang, "dash.off") }];
      return [{ text: t(lang, i.intent === "export" ? "export.link" : "dash.link", { url }) }];
    }
  }
}

