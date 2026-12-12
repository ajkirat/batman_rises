import Link from "next/link";
import { requireSession } from "@/lib/session";
import { rowsFor, viewFor } from "@/lib/dashboard";
import { contribution } from "@/lib/engine/analytics";
import { labelFor } from "@/lib/engine/respond";
import { can } from "@/lib/engine/permissions";
import { Act } from "../../engine-ui";
import { PeriodPicker, Stamp, inr } from "../../ui";

const FILTERS: [string, string][] = [["all", "All"], ["spend", "Spending"], ["sales", "Sales"]];
const MODES: Record<string, string> = { CASH: "Cash", UPI: "UPI", CARD: "Card", BANK: "Bank", CREDIT: "On credit", digital: "UPI / digital" };

export default async function Entries({ searchParams }: { searchParams: Promise<{ p?: string; from?: string; to?: string; t?: string; cat?: string; party?: string; mode?: string }> }) {
  const s = await requireSession();
  const sp = await searchParams;
  const view = await viewFor(s, { ...sp, p: sp.p ?? "today" });
  const t = FILTERS.some(([k]) => k === sp.t) || sp.t === "owner" ? sp.t! : "all";
  const all = (await rowsFor(s, view.period)).sort((a, b) => b.seq - a.seq);
  // taps on the dashboard's tiles and bars land here with the thing they were showing: a category, a person, a payment mode
  const catOf = (r: (typeof all)[number]) => (r.type === "EMPLOYEE_SALARY" ? "salary" : r.categorySlug ?? (contribution(r).sales > 0 ? "sales" : "other"));
  const modeOk = (r: (typeof all)[number], m: string) => (m === "digital" ? r.paymentMode !== "CASH" && r.paymentMode !== "CREDIT" : m === "CREDIT" ? r.paymentMode === "CREDIT" || r.type === "CREDIT_GIVEN" : r.paymentMode === m && r.type !== "CREDIT_GIVEN");
  const rows = all.filter((r) => {
    const c = contribution(r);
    if (t === "spend" ? c.purchases + c.opex + c.salary + c.wastage <= 0 : t === "sales" ? c.sales <= 0 : t === "owner" ? r.type !== "OWNER_WITHDRAWAL" : false) return false;
    if (sp.cat && catOf(r) !== sp.cat) return false;
    if (sp.party && r.partyId !== sp.party) return false;
    if (sp.mode && !modeOk(r, sp.mode)) return false;
    return true;
  });
  const first = rows[0];
  const chips: string[] = [];
  if (t === "owner") chips.push("Owner took out");
  if (sp.cat) chips.push(sp.cat === "salary" ? "Salary" : all.find((r) => catOf(r) === sp.cat)?.categoryName ?? sp.cat);
  if (sp.party) chips.push(all.find((r) => r.partyId === sp.party)?.partyName ?? "Person");
  if (sp.mode) chips.push(MODES[sp.mode] ?? sp.mode);
  void first;
  const canFix = can(s.role, "edit") || can(s.role, "reverse.own");
  const extra = `${t === "all" ? "" : `&t=${t}`}${sp.cat ? `&cat=${encodeURIComponent(sp.cat)}` : ""}${sp.party ? `&party=${sp.party}` : ""}${sp.mode ? `&mode=${sp.mode}` : ""}`;
  const clearHref = `/dashboard/entries?${view.period.key === "custom" ? `from=${view.period.from}&to=${view.period.to}` : `p=${view.period.key}`}`;
  return (
    <>
      <h1 className="serif text-2xl font-bold text-[var(--ink)]">Din ki bahi</h1>
      <p className="mb-3 text-sm text-[var(--muted)]">{view.period.from} to {view.period.to} · {rows.length} entries</p>
      {chips.length > 0 && <p className="mb-3 flex flex-wrap items-center gap-2 text-sm">Showing: {chips.map((c) => <span key={c} className="chip on">{c}</span>)}<Link href={clearHref} className="font-bold text-[var(--ink)] underline">Show all ✕</Link></p>}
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
