import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { dbUp, newBusiness } from "@/test/helpers";
import { parsePayload, toApiMessages, verifyHandshake, verifySignature } from "./whatsapp";
import { claimWebhook, processParsed } from "./process";
import type { OutMsg } from "../engine/respond";

const up = await dbUp();
const sign = (body: string, secret: string) => "sha256=" + createHmac("sha256", secret).update(body).digest("hex");
const payload = (msgs: object[]) => ({ entry: [{ changes: [{ value: { metadata: { phone_number_id: "PN1" }, contacts: [{ wa_id: "919800000001", profile: { name: "Asha" } }], messages: msgs } }] }] });

describe("whatsapp adapter", () => {
  it("accepts only a correct HMAC signature over the exact body", () => {
    const body = JSON.stringify({ a: 1 });
    expect(verifySignature(body, sign(body, "s3cret"), "s3cret")).toBe(true);
    expect(verifySignature(body + " ", sign(body, "s3cret"), "s3cret")).toBe(false);
    expect(verifySignature(body, sign(body, "other"), "s3cret")).toBe(false);
    expect(verifySignature(body, null, "s3cret")).toBe(false);
    expect(verifySignature(body, "sha256=zz", "s3cret")).toBe(false);
    expect(verifySignature(body, sign(body, "s3cret"), "")).toBe(false); // no secret configured: reject everything
  });

  it("answers the setup handshake only with the right token", () => {
    expect(verifyHandshake(new URLSearchParams("hub.mode=subscribe&hub.verify_token=tok&hub.challenge=123"), "tok")).toBe("123");
    expect(verifyHandshake(new URLSearchParams("hub.mode=subscribe&hub.verify_token=bad&hub.challenge=123"), "tok")).toBeNull();
    expect(verifyHandshake(new URLSearchParams("hub.mode=subscribe&hub.verify_token=&hub.challenge=1"), "")).toBeNull();
  });

  it("parses text, taps, voice, images; ignores status callbacks", () => {
    const parsed = parsePayload(payload([
      { id: "w1", from: "919800000001", type: "text", text: { body: "milk 300" } },
      { id: "w2", from: "919800000001", type: "interactive", interactive: { type: "button_reply", button_reply: { id: "y:abc", title: "Yes" } } },
      { id: "w3", from: "919800000001", type: "audio", audio: { id: "media1", mime_type: "audio/ogg; codecs=opus" } },
      { id: "w4", from: "919800000001", type: "image", image: { id: "media2", mime_type: "image/jpeg" } },
    ]));
    expect(parsed.map((p) => p.input.method)).toEqual(["TEXT", "TEXT", "VOICE", "IMAGE"]);
    expect(parsed[1].input.buttonId).toBe("y:abc");
    expect(parsed[0].input.name).toBe("Asha");
    expect(parsed[2].media?.id).toBe("media1");
    expect(parsePayload({ entry: [{ changes: [{ value: { statuses: [{ id: "x", status: "read" }] } }] }] })).toEqual([]);
  });

  it("respects WhatsApp limits: 3 buttons / 20 chars, 10 list rows / 24 chars", () => {
    const m: OutMsg[] = [
      { text: "q", buttons: [1, 2, 3, 4].map((i) => ({ id: `b${i}`, title: "x".repeat(40) })) },
      { text: "q", list: { button: "Choose an option please", rows: Array.from({ length: 14 }, (_, i) => ({ id: `r${i}`, title: "y".repeat(50) })) } },
    ];
    const [b, l] = toApiMessages("91", m) as any[];
    expect(b.interactive.action.buttons).toHaveLength(3);
    expect(b.interactive.action.buttons[0].reply.title.length).toBe(20);
    expect(l.interactive.action.sections[0].rows).toHaveLength(10);
    expect(l.interactive.action.sections[0].rows[0].title.length).toBe(24);
    expect(l.interactive.action.button.length).toBeLessThanOrEqual(20);
  });
});

describe.skipIf(!up)("webhook processing (real Postgres)", () => {
  it("claims a message id once; duplicates and retries are ignored", async () => {
    const id = `wamid.${Date.now()}`;
    expect(await claimWebhook(id)).toBe(true);
    expect(await claimWebhook(id)).toBe(false);
  });

  it("a duplicate delivery records once and replies once", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    const sent: OutMsg[][] = [];
    const [p] = parsePayload(payload([{ id: `wamid.${Date.now()}-a`, from: phone, type: "text", text: { body: "milk 300" } }]));
    await processParsed(p, {}, async (_to, m) => void sent.push(m));
    await processParsed(p, {}, async (_to, m) => void sent.push(m));
    expect(sent).toHaveLength(1);
    expect(await db.transaction.count()).toBe(1);
  });

  it("voice without a transcriber replies politely and records nothing", async () => {
    const { phone, db } = await newBusiness("tea_shop");
    const sent: OutMsg[][] = [];
    const [p] = parsePayload(payload([{ id: `wamid.${Date.now()}-v`, from: phone, type: "audio", audio: { id: "m" } }]));
    await processParsed(p, {}, async (_to, m) => void sent.push(m));
    expect(sent[0][0].text).toMatch(/voice/i);
    expect(await db.transaction.count()).toBe(0);
  });
});

describe("shared contact cards", () => {
  it("become the same words as typing 'name number'", () => {
    const parsed = parsePayload(payload([{ id: "c1", from: "919800000001", type: "contacts", contacts: [{ name: { formatted_name: "Ravi Kumar" }, phones: [{ phone: "+91 98765 43210", wa_id: "919876543210" }] }] }]));
    expect(parsed[0].input.method).toBe("TEXT");
    expect(parsed[0].input.text).toBe("Ravi Kumar 919876543210");
  });
});
