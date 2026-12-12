import "server-only";
import { hashToken, phoneHash, randomDigits, randomToken } from "./crypto";
import { rawDb } from "./db";

// Dashboard sign-in. No passwords to leak: a one-time link or 6-digit code is delivered over WhatsApp to the member's own number,
// and each can be used once, expires quickly, and is rate-limited per number and per address.

export const LINK_MINUTES = 10;
export const OTP_MINUTES = 10;
export const OTP_RESEND_SECONDS = 60;
const OTP_ATTEMPTS = 5;

/** Fixed-window counter in the database, so limits hold across serverless instances. Returns true when the action is allowed. */
export async function rateLimit(key: string, max: number, windowSec: number, now = new Date()): Promise<boolean> {
  const resetAt = new Date(now.getTime() + windowSec * 1000);
  const row = await rawDb.$transaction(async (tx) => {
    const cur = await tx.rateBucket.findUnique({ where: { key } });
    if (!cur || cur.resetAt <= now) return tx.rateBucket.upsert({ where: { key }, create: { key, count: 1, resetAt }, update: { count: 1, resetAt } });
    return tx.rateBucket.update({ where: { key }, data: { count: { increment: 1 } } });
  });
  return row.count <= max;
}

export async function issueLoginLink(memberId: string, baseUrl: string, now = new Date()): Promise<string> {
  const token = randomToken(32);
  await rawDb.loginCode.create({ data: { memberId, kind: "LINK", codeHash: hashToken(token), expiresAt: new Date(now.getTime() + LINK_MINUTES * 60_000) } });
  return `${baseUrl.replace(/\/$/, "")}/login/consume?t=${token}`;
}

/** Spend a link. Exactly one caller can win, so a link scanned by a previewer and then clicked by a person cannot be replayed. */
export async function consumeLoginLink(token: string, now = new Date()) {
  if (!token || token.length > 200) return null;
  const h = hashToken(token);
  const won = await rawDb.loginCode.updateMany({ where: { codeHash: h, kind: "LINK", usedAt: null, expiresAt: { gt: now } }, data: { usedAt: now } });
  if (won.count !== 1) return null;
  const code = await rawDb.loginCode.findUnique({ where: { codeHash: h } });
  return activeMember(code!.memberId);
}

export async function activeMember(id: string) {
  const m = await rawDb.member.findUnique({ where: { id }, include: { business: { select: { id: true, name: true } } } });
  return m && m.active ? m : null;
}

/** Create a 6-digit code for the number, if it belongs to someone. Callers must answer identically either way. */
export async function issueOtp(phone: string, now = new Date()): Promise<{ memberId: string; code: string } | null> {
  const m = await rawDb.member.findUnique({ where: { phoneHash: phoneHash(phone) } });
  if (!m || !m.active) return null;
  // A double tap, a retry or a second tab must not send a second code: the one sent a moment ago is still good.
  const recent = await rawDb.loginCode.findFirst({ where: { memberId: m.id, kind: "OTP", usedAt: null, createdAt: { gt: new Date(now.getTime() - OTP_RESEND_SECONDS * 1000) } } });
  if (recent) return null;
  const code = randomDigits(6);
  await rawDb.loginCode.updateMany({ where: { memberId: m.id, kind: "OTP", usedAt: null }, data: { usedAt: now } });
  await rawDb.loginCode.create({ data: { memberId: m.id, kind: "OTP", codeHash: hashToken(`${m.id}:${code}`), expiresAt: new Date(now.getTime() + OTP_MINUTES * 60_000) } });
  return { memberId: m.id, code };
}

/** A code that could not be delivered must not block the next request: retire it so "send again" works at once. */
export async function discardOtp(memberId: string, now = new Date()) {
  await rawDb.loginCode.updateMany({ where: { memberId, kind: "OTP", usedAt: null }, data: { usedAt: now } });
}

export async function verifyOtp(phone: string, code: string, now = new Date()) {
  if (!/^\d{6}$/.test(code)) return null;
  const m = await rawDb.member.findUnique({ where: { phoneHash: phoneHash(phone) } });
  if (!m || !m.active) return null;
  const cur = await rawDb.loginCode.findFirst({ where: { memberId: m.id, kind: "OTP", usedAt: null, expiresAt: { gt: now } }, orderBy: { createdAt: "desc" } });
  if (!cur || cur.attempts >= OTP_ATTEMPTS) return null;
  if (cur.codeHash !== hashToken(`${m.id}:${code}`)) {
    await rawDb.loginCode.update({ where: { id: cur.id }, data: { attempts: { increment: 1 } } });
    return null;
  }
  const won = await rawDb.loginCode.updateMany({ where: { id: cur.id, usedAt: null }, data: { usedAt: now } });
  return won.count === 1 ? activeMember(m.id) : null;
}
