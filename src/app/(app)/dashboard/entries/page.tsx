import Link from "next/link";
import { requireSession } from "@/lib/session";
import { rowsFor, viewFor } from "@/lib/dashboard";
import { contribution } from "@/lib/engine/analytics";
import { labelFor } from "@/lib/engine/respond";
import { can } from "@/lib/engine/permissions";
import { Act } from "../../engine-ui";
import { PeriodPicker, Stamp, inr } from "../../ui";

const FILTERS: [string, string][] = [["all", "All"], ["spend", "Spending"], ["sales", "Sales"]];

export default async function Entries({ searchParams }: { searchParams: Promise<{ p?: string; from?: string; to?: string; t?: string }> }) {
  const s = await requireSession();
  const sp = await searchParams;
  const view = await viewFor(s, { ...sp, p: sp.p ?? "today" });
  const t = FILTERS.some(([k]) => k === sp.t) ? sp.t! : "all";
  const all = (await rowsFor(s, view.period)).sort((a, b) => b.seq - a.seq);
  const rows = all.filter((r) => { const c = contribution(r); return t === "spend" ? c.purchases + c.opex + c.salary + c.wastage > 0 : t === "sales" ? c.sales > 0 : true; });
  const canFix = can(s.role, "edit") || can(s.role, "reverse.own");
  const extra = t === "all" ? "" : `&t=${t}`;
  return (
    <>
      <h1 className="serif text-2xl font-bold text-[var(--ink)]">Din ki bahi</h1>
      <p className="mb-3 text-sm text-[var(--muted)]">{view.period.from} to {view.period.to} · {rows.length} entries</p>
      <div className="mb-3 flex gap-2">{FILTERS.map(([k, l]) => <Link key={k} href={`/dashboard/entries?p=${view.period.key === "custom" ? "this_month" : view.period.key}&t=${k}`} className={`chip ${t === k ? "on" : ""}`}>{l}</Link>)}</div>
      <PeriodPicker view={view} path="/dashboard/entries" extra={extra} />
      {rows.length === 0 ? (
        <div className="card p-4 text-sm">Nothing here yet. Tap <b>✎ Likho</b> to add your first entry.</div>
      ) : (
        <ul className="card divide-y divide-dashed divide-[var(--rule)]">
          {rows.slice(0, 150).map((r) => {
            const c = contribution(r);
            const isIn = c.sales > 0, isOut = c.purchases + c.opex + c.salary + c.wastage > 0;
            const label = labelFor({ type: r.type, categorySlug: r.categorySlug, categoryName: r.categoryName, partyName: r.partyName, description: r.description, meta: r.meta }, "en");
            return (
              <li key={r.id} className="p-3">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0"><p className="font-semibold">{label}</p><p className="text-xs text-[var(--muted)]">{r.date} · {r.paymentMode.toLowerCase()} · #{r.seq}</p></div>
                  <div className="shrink-0 text-right"><p className={`num font-extrabold ${isIn ? "text-[var(--green)]" : isOut ? "text-[var(--red)]" : "text-[var(--ink)]"}`}>{inr(r.amountMinor)}</p>{r.paymentMode === "CREDIT" && <Stamp tone="red">udhaar</Stamp>}</div>
                </div>
                {canFix && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    <Act id={`a:cat:${r.id}:0`} title="Change category" className="pen o sm">Change category</Act>
                    {r.paymentMode === "CASH" && <Act id={`a:mode:${r.id}:UPI`} title="Paid by UPI" className="pen o sm">Was UPI</Act>}
                    <Act id={`a:undo:${r.id}`} title="Undo entry" className="pen o sm">Undo</Act>
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}
