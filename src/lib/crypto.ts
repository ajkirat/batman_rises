import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomInt, scryptSync, timingSafeEqual } from "node:crypto";

// Sensitive values (phone numbers, party contact details, message text) are encrypted with AES-256-GCM. Lookups by phone use an HMAC,
// so the number itself never needs to be searched in plain text. Keys come from ENCRYPTION_KEY (falls back to AUTH_SECRET).

function root(): string {
  const k = process.env.ENCRYPTION_KEY || process.env.AUTH_SECRET;
  if (!k || k.length < 16) {
    if (process.env.NODE_ENV === "production") throw new Error("ENCRYPTION_KEY or AUTH_SECRET must be set (16+ characters)");
    return "namma-paisa-dev-only-key-not-for-production";
  }
  return k;
}
let cached: { root: string; enc: Buffer; mac: Buffer } | null = null;
function keys() {
  const r = root();
  if (!cached || cached.root !== r) cached = { root: r, enc: scryptSync(r, "namma-enc-v1", 32), mac: scryptSync(r, "namma-mac-v1", 32) };
  return cached;
}

export function encrypt(plain: string): string {
  const iv = randomBytes(12);
  const c = createCipheriv("aes-256-gcm", keys().enc, iv);
  const ct = Buffer.concat([c.update(plain, "utf8"), c.final()]);
  return ["v1", iv.toString("base64"), c.getAuthTag().toString("base64"), ct.toString("base64")].join(":");
}

/** Null when missing, tampered with, or encrypted under another key. */
export function decrypt(enc: string | null | undefined): string | null {
  if (!enc) return null;
  const [v, iv, tag, ct] = enc.split(":");
  if (v !== "v1" || !iv || !tag || !ct) return null;
  try {
    const d = createDecipheriv("aes-256-gcm", keys().enc, Buffer.from(iv, "base64"));
    d.setAuthTag(Buffer.from(tag, "base64"));
    return Buffer.concat([d.update(Buffer.from(ct, "base64")), d.final()]).toString("utf8");
  } catch {
    return null;
  }
}

/** Phone numbers are compared as the last 10 digits of an Indian number (91 and 0 prefixes dropped), or all digits otherwise. */
export function normalizePhone(p: string): string {
  const d = p.replace(/\D/g, "");
  return d.length > 10 && d.startsWith("91") ? d.slice(-10) : d.length === 11 && d.startsWith("0") ? d.slice(1) : d;
}
/** Deterministic, keyed hash for looking a phone number up without storing it in the clear. */
export const phoneHash = (p: string): string => createHmac("sha256", keys().mac).update(`phone:${normalizePhone(p)}`).digest("hex");
/** What WhatsApp wants as the destination: country code plus number. */
export const waNumber = (p: string): string => {
  const d = normalizePhone(p);
  return d.length === 10 ? `91${d}` : d;
};

export const sha256 = (data: Buffer | string): string => createHash("sha256").update(data).digest("hex");

/** Slow hash for PINs: scrypt with a per-PIN salt. */
export function hashPin(pin: string): string {
  const salt = randomBytes(16);
  return `s1:${salt.toString("base64")}:${scryptSync(pin, salt, 32).toString("base64")}`;
}
export function verifyPin(pin: string, stored: string | null): boolean {
  if (!stored) return false;
  const [v, salt, hash] = stored.split(":");
  if (v !== "s1" || !salt || !hash) return false;
  const a = scryptSync(pin, Buffer.from(salt, "base64"), 32);
  const b = Buffer.from(hash, "base64");
  return a.length === b.length && timingSafeEqual(a, b);
}

/** A single-use secret for login codes and links. Only its hash is stored. */
export const randomToken = (bytes = 32): string => randomBytes(bytes).toString("base64url");
export const hashToken = (t: string): string => createHmac("sha256", keys().mac).update(`tok:${t}`).digest("hex");
export const randomDigits = (n: number): string => Array.from({ length: n }, () => randomInt(0, 10)).join("");
