"use server";
import { randomUUID } from "node:crypto";
import { rawDb } from "@/lib/db";
import { decrypt } from "@/lib/crypto";
import { rateLimit } from "@/lib/auth";
import { requireSession } from "@/lib/session";
import { handleMessage } from "@/lib/engine/conversation";
import type { OutMsg } from "@/lib/engine/respond";

/**
 * The dashboard speaks to the same engine as WhatsApp: whatever a person can type or tap there, they can do here.
 * Permissions, PINs, validation and the audit trail are all the engine's, so the web can never do more than WhatsApp can.
 */
export async function runEngine(p: { text?: string | null; buttonId?: string | null }): Promise<OutMsg[]> {
  const s = await requireSession();
  if (!(await rateLimit(`web:${s.memberId}`, 90, 60))) return [{ text: "That was a lot of messages at once. Please wait a minute and try again." }];
  const buttonId = p.buttonId && /^[a-z]:[\w:,.\-]{0,300}$/i.test(p.buttonId) ? p.buttonId : null;
  const text = buttonId ? null : String(p.text ?? "").trim().slice(0, 1000) || null;
  if (!buttonId && !text) return [];
  const m = await rawDb.member.findUnique({ where: { id: s.memberId }, select: { phoneEnc: true } });
  const from = decrypt(m?.phoneEnc);
  if (!from) return [{ text: "Something went wrong. Please sign in again." }];
  // pictures are for WhatsApp; the web shows the same numbers as text (and a Buffer would not cross to the browser)
  return (await handleMessage({ from, messageId: `web-${randomUUID()}`, method: "TEXT", text, buttonId })).filter((m) => !m.image);
}
