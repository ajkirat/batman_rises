import Link from "next/link";
import { redirect } from "next/navigation";
import { endSession, requireSession } from "@/lib/session";
import { can } from "@/lib/engine/permissions";
import { Act } from "../../engine-ui";

async function signOut() {
  "use server";
  await endSession();
  redirect("/login");
}

export default async function More() {
  const s = await requireSession();
  const full = can(s.role, "query.full");
  const row = "row-rule flex min-h-[52px] w-full items-center justify-between gap-3 px-4 py-3 text-left font-semibold";
  const arrow = <span className="text-[var(--muted)]">›</span>;
  return (
    <>
      <h1 className="serif text-2xl font-bold text-[var(--ink)]">Suchi</h1>
      <p className="mb-3 text-sm text-[var(--muted)]">Everything you can do on WhatsApp, and more, is here.</p>
      <div className="card overflow-hidden">
        {full && <Link href="/dashboard/reports" className={row}>Reports &amp; downloads {arrow}</Link>}
        {full && <Link href="/dashboard/insights" className={row}>Things I noticed {arrow}</Link>}
        {full && <Act id="a:budgets" title="Budgets" className={row}>Budgets <span className="text-[var(--muted)]">›</span></Act>}
        {full && <Act id="a:recs" title="Monthly repeats" className={row}>Monthly repeats (rent etc.) <span className="text-[var(--muted)]">›</span></Act>}
        {can(s.role, "members") && <Act id="a:team" title="My team" className={row}>My team: add, change, remove <span className="text-[var(--muted)]">›</span></Act>}
        <Act id="a:undolast" title="Undo last entry" className={row}>Undo my last entry <span className="text-[var(--muted)]">›</span></Act>
        <Act id="a:lang" title="Language" className={row}>Bhasha / Language <span className="text-[var(--muted)]">›</span></Act>
        {full && <Link href="/dashboard/settings#summary" className={row}>Send me a summary on WhatsApp {arrow}</Link>}
        <Link href="/dashboard/settings" className={row}>Settings &amp; my data {arrow}</Link>
      </div>
      <form action={signOut} className="mt-4"><button className="pen o w-full">Sign out</button></form>
    </>
  );
}
