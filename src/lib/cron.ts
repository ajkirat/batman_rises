import "server-only";
import { timingSafeEqual } from "node:crypto";
import { Prisma } from "@/generated/prisma/client";
import { addDays, todayIn, startOfWeek } from "./dates";
import { decrypt, phoneHash, waNumber } from "./crypto";
import { audit } from "./engine/ledger";
import { sendTemplate, udhaarTemplate } from "./channels/whatsapp";
import { rawDb } from "./db";
import { buildSummary } from "./engine/respond";
import { summaryCard } from "./engine/summary-card";
import { isDue, OVERDUE_DAYS, udhaarBook } from "./engine/udhaar";
import { formatINR } from "./money";
import { t } from "./lang/messages";
import { loadRows } from "./engine/ledger";
import { forBusiness } from "./tenant-db";
import type { Lang } from "./domain";
import type { OutMsg } from "./engine/respond";

export function cronAuthorized(req: Request, secret = process.env.CRON_SECRET): boolean {
  const h = req.headers.get("authorization") ?? "";
  if (!secret || !h.startsWith("Bearer ")) return false;
  const a = Buffer.from(h.slice(7)), b = Buffer.from(secret);
  return a.length === b.length && timingSafeEqual(a, b);
}

type Kind = "DAILY" | "WEEKLY" | "MONTHLY" | "UDHAAR";
const isoWeek = (d: string) => { const t = new Date(`${startOfWeek(d)}T00:00:00Z`); t.setUTCDate(t.getUTCDate() + 3); const y = t.getUTCFullYear(); const j = new Date(Date.UTC(y, 0, 4)); return `${y}-W${String(1 + Math.round((t.getTime() - j.getTime()) / 604_800_000 + ((j.getUTCDay() + 6) % 7 - 3) / 7)).padStart(2, "0")}`; };
export const periodKey = (kind: Kind, today: string) => (kind === "DAILY" ? today : kind === "WEEKLY" || kind === "UDHAAR" ? isoWeek(today) : addDays(`${today.slice(0, 7)}-01`, -1).slice(0, 7));

/** The summary as text, with the receipt-style picture in front when it can be drawn. A failed picture never stops the text. */
async function summaryMessage(db: ReturnType<typeof forBusiness>, kind: "DAILY" | "WEEKLY" | "MONTHLY", today: string, lang: Lang, bizName: string): Promise<OutMsg[]> {
  const text = await buildSummary(db, kind, today, lang);
  try {
    const card = await summaryCard(db, kind, today, bizName);
    if (!card) return [{ text }];
    const { renderSummaryJpeg } = await import("./summary-image");
    // the picture carries the head line only; the full text follows as its own message so nothing is cut at 1,024 characters
    return [{ text: text.split("\n")[0], image: { bytes: await renderSummaryJpeg(card), mime: "image/jpeg" } }, { text }];
  } catch (e) {
    console.error("summary image failed:", (e as Error).message);
    return [{ text }];
  }
}

/** Send each business's summary to its owner(s), at most once per period no matter how often the job fires or retries. */
export async function sendSummaries(kind: Kind, send: (to: string, msgs: OutMsg[]) => Promise<void>, now = new Date()): Promise<{ sent: number; skipped: number }> {
  let sent = 0, skipped = 0;
  const businesses = await rawDb.business.findMany({ select: { id: true, name: true, timezone: true, preferredLanguage: true, settings: true, members: { where: { role: "OWNER", active: true }, select: { phoneEnc: true, lastLanguage: true } } } });
  for (const b of businesses) {
    const today = todayIn(b.timezone, now);
    const key = periodKey(kind, today);
    const db = forBusiness(b.id);
    // The udhaar nudge goes out only in a week when somebody is actually overdue and not recently reminded
    const due = kind === "UDHAAR" ? (await udhaarBook(db, today)).filter(isDue) : [];
    if (kind === "UDHAAR" && !due.length) { skipped++; continue; }
    try {
      await rawDb.scheduledSend.create({ data: { businessId: b.id, kind, periodKey: key } });
    } catch (e) {
      if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") { skipped++; continue; }
      throw e;
    }
    // Quiet businesses are not nagged: a daily message only when something was recorded today
    if (kind === "DAILY" && !(await loadRows(db, { from: today, to: today })).length) { skipped++; continue; }
    for (const o of b.members) {
      const phone = decrypt(o.phoneEnc);
      if (!phone) continue;
      const lang = ((b.preferredLanguage ?? o.lastLanguage) as Lang | null) ?? "en";
      const msgs: OutMsg[] = kind === "UDHAAR"
        ? [{ text: t(lang, "ud.nudge", { n: due.length, days: OVERDUE_DAYS, names: due.slice(0, 5).map((d) => `${d.name} ${formatINR(d.balanceMinor)}`).join(", ") }), buttons: [{ id: "a:remindall", title: t(lang, "btn.remind_all") }, ...(udhaarTemplate() && !(b.settings as { autoRemind?: boolean } | null)?.autoRemind ? [{ id: "a:autoremind:on", title: t(lang, "btn.ar_on") }] : [])] }]
        : await summaryMessage(db, kind, today, lang, b.name);
      try { await send(phone, msgs); sent++; }
      catch (e) { console.error("summary send failed:", (e as Error).message); await rawDb.scheduledSend.deleteMany({ where: { businessId: b.id, kind, periodKey: key } }); }
    }
  }
  return { sent, skipped };
}

export type TemplateSender = (to: string, tpl: { name: string; lang: string; params: string[] }) => Promise<void>;
export const AUTO_REMIND_MAX_PER_30_DAYS = 3;
const AUTO_REMIND_MAX_PER_DAY = 20;

/**
 * Automatic payment reminders. Only for businesses whose owner switched them on, only to customers who owe, are overdue, have a number and have not
 * said STOP, at most once a week each and three times in 30 days. The reminder is an approved template (WhatsApp requires one to start a chat);
 * the owner gets one line saying who was reminded. Safe to run twice a day: nothing goes out twice.
 */
export async function autoRemind(tpl: { name: string; langs: string[] } | null, sendTpl: TemplateSender, send: (to: string, msgs: OutMsg[]) => Promise<void>, now = new Date()): Promise<{ reminded: number }> {
  if (!tpl) return { reminded: 0 };
  let reminded = 0;
  const businesses = await rawDb.business.findMany({ select: { id: true, name: true, timezone: true, preferredLanguage: true, settings: true, members: { where: { role: "OWNER", active: true }, select: { phoneEnc: true, lastLanguage: true } } } });
  for (const b of businesses) {
    if (!(b.settings as { autoRemind?: boolean } | null)?.autoRemind) continue;
    const today = todayIn(b.timezone, now);
    const db = forBusiness(b.id);
    try { await rawDb.scheduledSend.create({ data: { businessId: b.id, kind: "UDHAAR_AUTO", periodKey: today } }); }
    catch (e) { if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === "P2002") continue; throw e; }
    const [book, optouts, recent] = await Promise.all([
      udhaarBook(db, today),
      db.party.findMany({ where: { remindOptOut: true }, select: { id: true } }),
      db.auditLog.findMany({ where: { action: "udhaar.reminded", entityType: "Party", at: { gte: new Date(now.getTime() - 30 * 86_400_000) } }, select: { entityId: true, after: true } }),
    ]);
    const stopped = new Set(optouts.map((p) => p.id));
    const autoCount = new Map<string, number>();
    for (const r of recent) if (r.entityId && (r.after as { via?: string } | null)?.via === "auto") autoCount.set(r.entityId, (autoCount.get(r.entityId) ?? 0) + 1);
    const lang = (b.preferredLanguage as Lang | null) ?? "en";
    const tplLang = tpl.langs.includes(lang) ? lang : tpl.langs[0] ?? "en";
    const done: string[] = [];
    for (const d of book.filter(isDue)) {
      if (done.length >= AUTO_REMIND_MAX_PER_DAY) break;
      if (!d.phone || stopped.has(d.id) || (autoCount.get(d.id) ?? 0) >= AUTO_REMIND_MAX_PER_30_DAYS) continue;
      try {
        await sendTpl(waNumber(d.phone), { name: tpl.name, lang: tplLang, params: [d.name, b.name, formatINR(d.balanceMinor)] });
      } catch (e) { console.error("auto reminder failed:", (e as Error).message); continue; }
      await db.party.update({ where: { id: d.id }, data: { phoneHash: phoneHash(d.phone) } }); // so a reply (STOP) can be matched to this customer
      await audit(db, { id: null, name: "auto reminder", channel: "system" }, "udhaar.reminded", "Party", d.id, null, { via: "auto" });
      done.push(`${d.name} ${formatINR(d.balanceMinor)}`);
      reminded++;
    }
    if (done.length) {
      for (const o of b.members) {
        const phone = decrypt(o.phoneEnc);
        if (!phone) continue;
        const ol = ((b.preferredLanguage ?? o.lastLanguage) as Lang | null) ?? "en";
        await send(phone, [{ text: t(ol, "ar.done", { list: done.join(", ") }) }]).catch((e) => console.error("auto reminder note failed:", (e as Error).message));
      }
    }
  }
  return { reminded };
}

/** Which summaries are due on this (Indian) calendar day: daily always, weekly on Sunday, the udhaar nudge on Saturday, the monthly one on the 1st. */
export function kindsFor(today: string): Kind[] {
  const dow = new Date(`${today}T00:00:00Z`).getUTCDay();
  return ["DAILY", ...(dow === 0 ? ["WEEKLY" as const] : []), ...(dow === 6 ? ["UDHAAR" as const] : []), ...(today.endsWith("-01") ? ["MONTHLY" as const] : [])];
}

/** The one job the scheduler calls each evening: whatever summaries are due today, plus housekeeping. Safe to run twice; nothing is sent twice. */
export async function runDaily(send: (to: string, msgs: OutMsg[]) => Promise<void>, now = new Date()) {
  const today = todayIn("Asia/Kolkata", now);
  const results: Record<string, unknown> = {};
  for (const k of kindsFor(today)) results[k] = await sendSummaries(k, send, now).catch((e) => ({ error: (e as Error).message }));
  results.autoRemind = await autoRemind(udhaarTemplate(), (to, tp) => sendTemplate(to, tp), send, now).catch((e) => ({ error: (e as Error).message }));
  results.maintenance = await maintenance(now).catch((e) => ({ error: (e as Error).message }));
  return { today, ...results };
}

/** Housekeeping: message text is kept 90 days, and expired codes, counters and webhook records are dropped. */
export async function maintenance(now = new Date()) {
  const days = (n: number) => new Date(now.getTime() - n * 86_400_000);
  const [messages, codes, buckets, hooks, pending] = await Promise.all([
    rawDb.message.deleteMany({ where: { createdAt: { lt: days(90) } } }),
    rawDb.loginCode.deleteMany({ where: { expiresAt: { lt: days(1) } } }),
    rawDb.rateBucket.deleteMany({ where: { resetAt: { lt: now } } }),
    rawDb.webhookEvent.deleteMany({ where: { receivedAt: { lt: days(30) } } }),
    rawDb.pendingAction.deleteMany({ where: { createdAt: { lt: days(7) } } }),
  ]);
  await rawDb.onboardingSession.deleteMany({ where: { expiresAt: { lt: now } } });
  return { messages: messages.count, codes: codes.count, buckets: buckets.count, webhooks: hooks.count, pending: pending.count };
}
