import { requestCode, submitCode } from "./actions";
import { Lockup } from "../logo";
import { SubmitButton } from "./submit";

export default async function Login({ searchParams }: { searchParams: Promise<{ step?: string; phone?: string; error?: string }> }) {
  const sp = await searchParams;
  const input = "mt-1 w-full rounded-lg border border-[var(--rule)] px-3 py-2";
  const btn = "mt-4 w-full rounded-lg bg-[var(--ink)] px-4 py-2 font-semibold text-white disabled:opacity-60";
  return (
    <main className="mx-auto max-w-sm px-6 py-16">
      <Lockup size={64} />
      <h1 className="mt-8 text-2xl font-bold text-[var(--ink)]">Sign in</h1>
      {sp.step === "code" ? (
        <form action={submitCode} className="mt-6">
          <p className="text-sm text-[var(--muted)]">If this number is registered, we sent a 6-digit code on WhatsApp. It can take a minute. Please wait before asking for another one. Still nothing? Send "dashboard" to Namma Paisa on WhatsApp and it will reply with a sign-in link.</p>
          <input type="hidden" name="phone" value={sp.phone ?? ""} />
          <label className="mt-4 block text-sm font-medium">Code<input name="code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} className={input} required /></label>
          {sp.error && <p role="alert" className="mt-2 text-sm text-red-700">That code did not work. Check it, or request a new one.</p>}
          <SubmitButton className={btn} busy="Signing in…">Sign in</SubmitButton>
        </form>
      ) : (
        <form action={requestCode} className="mt-6">
          <label className="block text-sm font-medium">WhatsApp number<input name="phone" type="tel" inputMode="tel" autoComplete="tel" placeholder="98765 43210" className={input} required /></label>
          <SubmitButton className={btn} busy="Sending…">Send me a code</SubmitButton>
          <p className="mt-3 text-xs text-[var(--muted)]">You can also send &quot;dashboard&quot; to Namma Paisa on WhatsApp for a sign-in link.</p>
        </form>
      )}
    </main>
  );
}
