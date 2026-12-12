"use server";
import { redirect } from "next/navigation";
import { discardOtp, issueOtp, rateLimit, verifyOtp } from "@/lib/auth";
import { sendMessages } from "@/lib/channels/whatsapp";
import { phoneHash, waNumber } from "@/lib/crypto";
import { startSession } from "@/lib/session";

/** Always answers the same way, whether or not the number is registered, so the form cannot be used to find out who is a customer. */
export async function requestCode(form: FormData) {
  const phone = String(form.get("phone") ?? "").trim();
  if (phone.replace(/\D/g, "").length >= 10 && (await rateLimit(`otp:${phoneHash(phone)}`, 5, 3600))) {
    const otp = await issueOtp(phone);
    if (otp) await sendMessages(waNumber(phone), [{ text: `Namma Paisa sign-in code: ${otp.code}\nValid for 10 minutes. Do not share it with anyone.` }]).catch(async (e) => {
      console.error("otp send failed:", e.message);
      await discardOtp(otp.memberId); // not delivered: do not make them wait a minute for nothing
    });
  }
  redirect(`/login?step=code&phone=${encodeURIComponent(phone)}`);
}

export async function submitCode(form: FormData) {
  const phone = String(form.get("phone") ?? "").trim();
  const code = String(form.get("code") ?? "").trim();
  if (!(await rateLimit(`otpv:${phoneHash(phone)}`, 10, 600))) redirect(`/login?step=code&phone=${encodeURIComponent(phone)}&error=1`);
  const m = await verifyOtp(phone, code);
  if (!m) redirect(`/login?step=code&phone=${encodeURIComponent(phone)}&error=1`);
  await startSession(m.id);
  redirect("/dashboard");
}
