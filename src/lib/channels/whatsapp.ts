// Everything specific to the WhatsApp Cloud API lives here. The engine (engine/conversation.ts) knows nothing about it.
import { createHmac, timingSafeEqual } from "node:crypto";
import type { Inbound } from "../engine/conversation";
import type { OutMsg } from "../engine/respond";

const GRAPH = () => `https://graph.facebook.com/${process.env.WHATSAPP_API_VERSION ?? "v20.0"}`;

/** Meta signs the raw body with the app secret: x-hub-signature-256 = "sha256=" + HMAC. Compared in constant time. */
export function verifySignature(rawBody: string, header: string | null, secret = process.env.WHATSAPP_APP_SECRET): boolean {
  if (!secret || !header?.startsWith("sha256=")) return false;
  const want = createHmac("sha256", secret).update(rawBody).digest();
  let got: Buffer;
  try { got = Buffer.from(header.slice(7), "hex"); } catch { return false; }
  return got.length === want.length && timingSafeEqual(got, want);
}

/** GET handshake when the webhook is first set up in the Meta dashboard */
export function verifyHandshake(q: URLSearchParams, token = process.env.WHATSAPP_VERIFY_TOKEN): string | null {
  if (!token || q.get("hub.mode") !== "subscribe" || q.get("hub.verify_token") !== token) return null;
  return q.get("hub.challenge");
}

export type Media = { id: string; mime: string | null };
export type Parsed = { waMessageId: string; input: Inbound; media: Media | null; phoneNumberId: string | null };

type WaMessage = {
  id: string; from: string; type: string;
  text?: { body: string };
  interactive?: { type: string; button_reply?: { id: string; title: string }; list_reply?: { id: string; title: string } };
  button?: { text: string; payload: string };
  audio?: { id: string; mime_type?: string };
  image?: { id: string; mime_type?: string; caption?: string };
  document?: { id: string; mime_type?: string; caption?: string };
  contacts?: { name?: { formatted_name?: string }; phones?: { phone?: string; wa_id?: string }[] }[];
};
type Payload = { entry?: { changes?: { value?: { metadata?: { phone_number_id?: string }; contacts?: { wa_id: string; profile?: { name?: string } }[]; messages?: WaMessage[] } }[] }[] };

/** Flatten Meta's nested payload into plain messages. Status callbacks (delivered/read) have no `messages` and are skipped. */
export function parsePayload(body: unknown): Parsed[] {
  const out: Parsed[] = [];
  for (const e of (body as Payload)?.entry ?? []) {
    for (const c of e.changes ?? []) {
      const v = c.value;
      for (const m of v?.messages ?? []) {
        const name = v?.contacts?.find((x) => x.wa_id === m.from)?.profile?.name ?? null;
        const base = { from: m.from, messageId: m.id, name };
        const phoneNumberId = v?.metadata?.phone_number_id ?? null;
        switch (m.type) {
          case "text": out.push({ waMessageId: m.id, phoneNumberId, media: null, input: { ...base, method: "TEXT", text: m.text?.body ?? null } }); break;
          case "interactive": {
            const r = m.interactive?.button_reply ?? m.interactive?.list_reply;
            if (r) out.push({ waMessageId: m.id, phoneNumberId, media: null, input: { ...base, method: "TEXT", text: r.title, buttonId: r.id } });
            break;
          }
          case "button": out.push({ waMessageId: m.id, phoneNumberId, media: null, input: { ...base, method: "TEXT", text: m.button?.text ?? null, buttonId: m.button?.payload ?? null } }); break;
          case "audio": out.push({ waMessageId: m.id, phoneNumberId, media: { id: m.audio!.id, mime: m.audio?.mime_type ?? null }, input: { ...base, method: "VOICE", text: null } }); break;
          case "image": out.push({ waMessageId: m.id, phoneNumberId, media: { id: m.image!.id, mime: m.image?.mime_type ?? null }, input: { ...base, method: "IMAGE", text: m.image?.caption ?? null } }); break;
          case "document": out.push({ waMessageId: m.id, phoneNumberId, media: { id: m.document!.id, mime: m.document?.mime_type ?? null }, input: { ...base, method: "DOCUMENT", text: m.document?.caption ?? null } }); break;
          case "contacts": {
            // a shared contact card stands in for typing "name number": the engine reads it exactly as it would the typed words
            const card = m.contacts?.[0];
            const num = card?.phones?.[0]?.wa_id ?? card?.phones?.[0]?.phone ?? "";
            const name = (card?.name?.formatted_name ?? "").replace(/\d/g, "").trim();
            out.push({ waMessageId: m.id, phoneNumberId, media: null, input: { ...base, method: "TEXT", text: num ? `${name} ${num}`.trim() : null } });
            break;
          }
          default: out.push({ waMessageId: m.id, phoneNumberId, media: null, input: { ...base, method: "TEXT", text: null } }); // stickers, location etc.: the engine answers politely
        }
      }
    }
  }
  return out;
}

/** Engine replies to the Cloud API's message shapes. Buttons: max 3, title <= 20. Lists: max 10 rows, title <= 24, button label <= 20. */
export function toApiMessages(to: string, msgs: OutMsg[]): object[] {
  return msgs.map((m) => {
    const base = { messaging_product: "whatsapp", recipient_type: "individual", to };
    if (m.buttons?.length) {
      return { ...base, type: "interactive", interactive: { type: "button", body: { text: m.text.slice(0, 1024) }, action: { buttons: m.buttons.slice(0, 3).map((b) => ({ type: "reply", reply: { id: b.id, title: Array.from(b.title).slice(0, 20).join("") } })) } } };
    }
    if (m.list?.rows.length) {
      return { ...base, type: "interactive", interactive: { type: "list", body: { text: m.text.slice(0, 1024) }, action: { button: Array.from(m.list.button).slice(0, 20).join(""), sections: [{ title: "·", rows: m.list.rows.slice(0, 10).map((r) => ({ id: r.id, title: Array.from(r.title).slice(0, 24).join(""), ...(r.description ? { description: Array.from(r.description).slice(0, 72).join("") } : {}) })) }] } } };
    }
    return { ...base, type: "text", text: { body: m.text.slice(0, 4096), preview_url: false } };
  });
}

const token = () => process.env.WHATSAPP_ACCESS_TOKEN;
const phoneId = (override?: string | null) => override ?? process.env.WHATSAPP_PHONE_NUMBER_ID;
export const whatsappConfigured = () => !!token() && !!process.env.WHATSAPP_PHONE_NUMBER_ID;

async function post(path: string, body: object, signal = AbortSignal.timeout(15_000)) {
  const res = await fetch(`${GRAPH()}/${path}`, { method: "POST", headers: { authorization: `Bearer ${token()}`, "content-type": "application/json" }, body: JSON.stringify(body), signal });
  if (!res.ok) throw new Error(`WhatsApp API ${res.status}: ${(await res.text()).slice(0, 300)}`);
}

export async function sendMessages(to: string, msgs: OutMsg[], phoneNumberId?: string | null): Promise<void> {
  if (!whatsappConfigured()) { console.warn("WhatsApp not configured; reply not sent"); return; }
  for (const m of msgs) {
    if (m.image) {
      // a picture goes up first, then is sent by id with the text as its caption; if the upload fails the text still goes out
      const id = await uploadImage(m.image.bytes, m.image.mime, phoneNumberId).catch((e) => { console.error("image upload failed:", (e as Error).message); return null; });
      if (id) { await post(`${phoneId(phoneNumberId)}/messages`, { messaging_product: "whatsapp", recipient_type: "individual", to, type: "image", image: { id, caption: m.text.slice(0, 1024) } }); continue; }
    }
    for (const x of toApiMessages(to, [m])) await post(`${phoneId(phoneNumberId)}/messages`, x); // in order: a question must arrive after the summary above it
  }
}

async function uploadImage(bytes: Buffer, mime: string, phoneNumberId?: string | null): Promise<string> {
  const form = new FormData();
  form.append("messaging_product", "whatsapp");
  form.append("type", mime);
  form.append("file", new Blob([new Uint8Array(bytes)], { type: mime }), mime === "image/jpeg" ? "summary.jpg" : "image");
  const res = await fetch(`${GRAPH()}/${phoneId(phoneNumberId)}/media`, { method: "POST", headers: { authorization: `Bearer ${token()}` }, body: form, signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error(`WhatsApp media upload ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const { id } = (await res.json()) as { id?: string };
  if (!id) throw new Error("WhatsApp media upload returned no id");
  return id;
}

/** The approved message template for automatic payment reminders (set in Meta Business Manager). Null = automatic reminders are not available yet. */
export const udhaarTemplate = (): { name: string; langs: string[] } | null => {
  const name = process.env.WHATSAPP_UDHAAR_TEMPLATE?.trim();
  return name ? { name, langs: (process.env.WHATSAPP_UDHAAR_TEMPLATE_LANGS ?? "en").split(",").map((x) => x.trim()).filter(Boolean) } : null;
};

/** Send an approved template (the only kind of message WhatsApp lets a business start). Body variables are plain text. */
export async function sendTemplate(to: string, tpl: { name: string; lang: string; params: string[] }, phoneNumberId?: string | null): Promise<void> {
  if (!whatsappConfigured()) throw new Error("WhatsApp not configured");
  const clean = (s: string) => s.replace(/[\n\t]+/g, " ").replace(/ {2,}/g, " ").trim().slice(0, 200) || "-";
  await post(`${phoneId(phoneNumberId)}/messages`, {
    messaging_product: "whatsapp", recipient_type: "individual", to, type: "template",
    template: { name: tpl.name, language: { code: tpl.lang }, components: [{ type: "body", parameters: tpl.params.map((p) => ({ type: "text", text: clean(p) })) }] },
  });
}

/** Blue ticks, plus the typing indicator so the shopkeeper knows we are working on it. Failure is harmless. */
export async function markReadTyping(waMessageId: string, phoneNumberId?: string | null): Promise<void> {
  if (!whatsappConfigured()) return;
  try { await post(`${phoneId(phoneNumberId)}/messages`, { messaging_product: "whatsapp", status: "read", message_id: waMessageId, typing_indicator: { type: "text" } }, AbortSignal.timeout(5_000)); } catch { /* cosmetic */ }
}

export const MAX_MEDIA_BYTES = 10 * 1024 * 1024;

export async function downloadMedia(mediaId: string): Promise<{ bytes: Buffer; mime: string } | null> {
  if (!token()) return null;
  try {
    const meta = await fetch(`${GRAPH()}/${mediaId}`, { headers: { authorization: `Bearer ${token()}` }, signal: AbortSignal.timeout(10_000) });
    if (!meta.ok) { console.error(`downloadMedia: media lookup ${meta.status} ${(await meta.text()).slice(0, 200)}`); return null; }
    const { url, mime_type, file_size } = (await meta.json()) as { url: string; mime_type?: string; file_size?: number };
    if (!url || (file_size ?? 0) > MAX_MEDIA_BYTES) return null;
    const res = await fetch(url, { headers: { authorization: `Bearer ${token()}` }, signal: AbortSignal.timeout(20_000) });
    if (!res.ok) { console.error(`downloadMedia: file download ${res.status}`); return null; }
    const bytes = Buffer.from(await res.arrayBuffer());
    return bytes.length > MAX_MEDIA_BYTES ? null : { bytes, mime: mime_type ?? res.headers.get("content-type") ?? "application/octet-stream" };
  } catch (e) {
    console.error("downloadMedia failed:", (e as Error).message);
    return null;
  }
}
