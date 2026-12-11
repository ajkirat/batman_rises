import { describe, expect, it } from "vitest";
import { decrypt, encrypt, hashPin, hashToken, normalizePhone, phoneHash, verifyPin, waNumber } from "./crypto";

describe("crypto", () => {
  it("round trips and detects tampering", () => {
    const e = encrypt("9845011122");
    expect(e).not.toContain("9845011122");
    expect(decrypt(e)).toBe("9845011122");
    const parts = e.split(":");
    parts[3] = (parts[3][0] === "A" ? "B" : "A") + parts[3].slice(1);
    expect(decrypt(parts.join(":"))).toBeNull();
    expect(decrypt(null)).toBeNull();
  });
  it("same phone, any format, same hash", () => {
    expect(phoneHash("+91 98450 11122")).toBe(phoneHash("9845011122"));
    expect(phoneHash("919845011122")).toBe(phoneHash("09845011122"));
    expect(phoneHash("9845011122")).not.toBe(phoneHash("9845011123"));
    expect(normalizePhone("+91-98450-11122")).toBe("9845011122");
    expect(waNumber("9845011122")).toBe("919845011122");
  });
  it("PINs", () => {
    const h = hashPin("4821");
    expect(verifyPin("4821", h)).toBe(true);
    expect(verifyPin("4822", h)).toBe(false);
    expect(verifyPin("4821", null)).toBe(false);
    expect(hashPin("4821")).not.toBe(h);
  });
  it("token hash is stable and not the token", () => {
    expect(hashToken("abc")).toBe(hashToken("abc"));
    expect(hashToken("abc")).not.toContain("abc");
  });
});
