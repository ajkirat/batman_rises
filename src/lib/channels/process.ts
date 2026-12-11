import "server-only";
// Takes one parsed WhatsApp message through the engine and sends the replies. Shared by the webhook route and tests.
import { rateLimit } from "../auth";
import { rawDb } from "../db";
import { handleMessage, type Deps } from "../engine/conversation";
import { t } from "../lang/messages";
import { downloadMedia, markReadTyping, sendMessages, type Parsed } from "./whatsapp";
import { sttEnabled, transcribe } from "../voice/stt";
import type { OutMsg } from "../engine/respond";

type Send = (to: string, msgs: OutMsg[], phoneNumberId?: string | null) => Promise<void>;

/** Claim the message id once. false = already seen (Meta retries and sometimes double-delivers). Failed ones may be retried a few times. */
export async function claimWebhook(id: string): Promise<boolean> {
  try {
    await rawDb.webhookEvent.create({ data: { waMessageId: id, status: "PROCESSING" } });
    return true;
  } catch {
    const r = await rawDb.webhookEvent.updateMany({ where: { waMessageId: id, status: "FAILED", attempts: { lt: 3 } }, data: { status: "PROCESSING", attempts: { increment: 1 } } });
    return r.count === 1;
  }
}

export async function processParsed(p: Parsed, deps: Deps = {}, send: Send = sendMessages): Promise<void> {
  if (!(await claimWebhook(p.waMessageId))) return;
  // A runaway client or a spammer cannot burn model and messaging budget: 40 messages a minute per sender.
  if (!(await rateLimit(`wa:${p.input.from}`, 40, 60))) { await rawDb.webhookEvent.update({ where: { waMessageId: p.waMessageId }, data: { status: "DONE" } }); return; }
  try {
    void markReadTyping(p.waMessageId, p.phoneNumberId);
    const input = { ...p.input };
    if (input.method === "VOICE") {
      const media = p.media && (await downloadMedia(p.media.id));
      const heard = media && sttEnabled() ? await transcribe(media.bytes, media.mime) : null;
      if (!heard) {
        await send(input.from, [{ text: t("en", sttEnabled() ? "voice.failed" : "voice.off") }], p.phoneNumberId);
        await rawDb.webhookEvent.update({ where: { waMessageId: p.waMessageId }, data: { status: "DONE" } });
        return;
      }
      input.text = heard.text;
    }
    if ((input.method === "IMAGE" || input.method === "DOCUMENT") && p.media) input.media = await downloadMedia(p.media.id);
    const replies = await handleMessage(input, deps);
    if (replies.length) await send(input.from, replies, p.phoneNumberId);
    await rawDb.webhookEvent.update({ where: { waMessageId: p.waMessageId }, data: { status: "DONE" } });
  } catch (e) {
    console.error("processParsed failed:", e);
    await rawDb.webhookEvent.update({ where: { waMessageId: p.waMessageId }, data: { status: "FAILED" } }).catch(() => undefined);
  }
}
