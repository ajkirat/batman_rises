import { createHash } from "node:crypto";

/**
 * Make a photo easy to read and to compare: apply the camera's rotation, shrink to at most 1600px, re-encode as JPEG. WhatsApp photos
 * are often sideways or very large. If the image tool is unavailable the original bytes are used unchanged.
 */
export async function normalizeBill(input: Buffer, mime: string): Promise<{ bytes: Buffer; mime: string; sha256: string }> {
  const type = mime.split(";")[0].toLowerCase();
  if (type !== "application/pdf") {
    try {
      const sharp = (await import("sharp")).default;
      const bytes = await sharp(input).rotate().resize({ width: 1600, height: 1600, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer();
      return { bytes, mime: "image/jpeg", sha256: createHash("sha256").update(bytes).digest("hex") };
    } catch (e) {
      console.error("Bill image normalisation skipped:", (e as Error).message);
    }
  }
  return { bytes: input, mime: type, sha256: createHash("sha256").update(input).digest("hex") };
}
