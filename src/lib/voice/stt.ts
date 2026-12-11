// Speech to text for voice notes. Sarvam's Saaras handles Indian languages and code-mixing; the transcript then goes through the same
// interpreter and validator as typed text, and the person sees "I heard: ..." so a misheard number is caught immediately.
export const sttEnabled = () => !!process.env.SARVAM_API_KEY;

export async function transcribe(audio: Buffer, mime: string): Promise<{ text: string; language: string | null } | null> {
  const key = process.env.SARVAM_API_KEY;
  if (!key) return null;
  try {
    const form = new FormData();
    const ext = mime.includes("ogg") ? "ogg" : mime.includes("mp4") || mime.includes("m4a") ? "m4a" : mime.includes("mpeg") ? "mp3" : "ogg";
    form.append("file", new Blob([new Uint8Array(audio)], { type: mime.split(";")[0] }), `voice.${ext}`);
    form.append("model", process.env.SARVAM_STT_MODEL ?? "saaras:v3");
    form.append("mode", "transcribe");
    const res = await fetch(process.env.SARVAM_STT_URL ?? "https://api.sarvam.ai/speech-to-text", { method: "POST", headers: { "api-subscription-key": key }, body: form, signal: AbortSignal.timeout(30_000) });
    if (!res.ok) { console.error("STT failed:", res.status); return null; }
    const j = (await res.json()) as { transcript?: string; language_code?: string };
    const text = j.transcript?.trim();
    return text ? { text, language: j.language_code?.slice(0, 2) ?? null } : null;
  } catch (e) {
    console.error("STT failed:", (e as Error).message);
    return null;
  }
}
