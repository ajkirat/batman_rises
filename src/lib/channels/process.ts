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
  const t0 = Date.now();
  const timings: Record<string, number> = {};
  // Claiming the id and the rate limit do not depend on each other
  const [claimed, allowed] = await Promise.all([claimWebhook(p.waMessageId), rateLimit(`wa:${p.input.from}`, 40, 60)]);
  if (!claimed) return;
  timings.claim = Date.now() - t0;
  // A runaway client or a spammer cannot burn model and messaging budget: 40 messages a minute per sender.
  if (!allowed) { await rawDb.webhookEvent.update({ where: { waMessageId: p.waMessageId }, data: { status: "DONE" } }); return; }
  const tail: Promise<unknown>[] = [];
  try {
    void markReadTyping(p.waMessageId, p.phoneNumberId);
    const input = { ...p.input };
    // Slow things (listening, reading a photo) get an instant "on it" so the chat never looks stuck
    if ((input.method === "VOICE" && sttEnabled()) || input.method === "IMAGE" || input.method === "DOCUMENT") {
      void send(input.from, [{ text: t("en", input.method === "VOICE" ? "ack.voice" : "ack.photo") }], p.phoneNumberId).catch(() => undefined);
    }
    if (input.method === "VOICE") {
      const s = Date.now();
      const media = p.media && (await downloadMedia(p.media.id));
      const heard = media && sttEnabled() ? await transcribe(media.bytes, media.mime) : null;
      timings.stt = Date.now() - s;
      if (!heard) {
        await send(input.from, [{ text: t("en", sttEnabled() ? "voice.failed" : "voice.off") }], p.phoneNumberId);
        await rawDb.webhookEvent.update({ where: { waMessageId: p.waMessageId }, data: { status: "DONE" } });
        return;
      }
      input.text = heard.text;
    }
    if ((input.method === "IMAGE" || input.method === "DOCUMENT") && p.media) { const s = Date.now(); input.media = await downloadMedia(p.media.id); timings.download = Date.now() - s; }
    const replies = await handleMessage(input, { ...deps, timings, after: (x) => tail.push(x) });
    const s = Date.now();
    if (replies.length) await send(input.from, replies, p.phoneNumberId);
    timings.send = Date.now() - s;
    // logging and bookkeeping happen after the reply is already on its way
    await Promise.all(tail).catch(() => undefined);
    await rawDb.webhookEvent.update({ where: { waMessageId: p.waMessageId }, data: { status: "DONE" } });
    console.log(JSON.stringify({ evt: "wa_timing", method: input.method, ms_total: Date.now() - t0, ...Object.fromEntries(Object.entries(timings).map(([k, v]) => [`ms_${k}`, v])) }));
  } catch (e) {
    console.error("processParsed failed:", e);
    await rawDb.webhookEvent.update({ where: { waMessageId: p.waMessageId }, data: { status: "FAILED" } }).catch(() => undefined);
  }
}
