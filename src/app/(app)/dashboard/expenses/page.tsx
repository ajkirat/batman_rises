import { requireSession } from "@/lib/session";
import { rowsFor, viewFor } from "@/lib/dashboard";
import { categoryChanges, contribution, paidToParties, spendByCategory, spendByParty, byPaymentMode } from "@/lib/engine/analytics";
import Link from "next/link";
import { Bars, Card, PeriodPicker, entriesHref as eh, inr } from "../../ui";

export default async function Expenses({ searchParams }: { searchParams: Promise<{ p?: string; from?: string; to?: string }> }) {
  const s = await requireSession();
  const view = await viewFor(s, await searchParams);
  const [rows, prev] = await Promise.all([rowsFor(s, view.period), rowsFor(s, view.prev)]);
  const spend = rows.filter((r) => { const c = contribution(r); return c.purchases + c.opex + c.salary + c.wastage > 0; });
  const changes = categoryChanges(rows, prev).filter((c) => c.deltaMinor !== 0).slice(0, 6);
  return (
    <>
      <h1 className="mb-4 text-2xl font-bold">Expense analytics</h1>
      <PeriodPicker view={view} path="/dashboard/expenses" />
      <div className="grid gap-4 md:grid-cols-2">
        <Card title="By category"><Bars items={spendByCategory(rows)} hrefFor={(i) => eh(view, { t: "spend", cat: i.key })} /></Card>
        <Card title="By supplier"><Bars items={spendByParty(rows)} hrefFor={(i) => eh(view, { t: "spend", party: i.key })} /></Card>
        <Card title="Paid to (suppliers, staff)"><Bars items={paidToParties(rows)} hrefFor={(i) => eh(view, { t: "all", party: i.key })} /></Card>
        <Card title="How you paid"><Bars items={byPaymentMode(rows)} hrefFor={(i) => eh(view, { t: "sales", mode: i.key })} /></Card>
        <div className="md:col-span-2">
          <Card title="Changes from the previous period">
            {changes.length ? (
              <table className="w-full text-sm"><thead><tr className="text-left text-[var(--muted)]"><th>Category</th><th className="text-right">Before</th><th className="text-right">Now</th><th className="text-right">Change</th></tr></thead>
                <tbody>{changes.map((c) => <tr key={c.key} className="border-t"><td className="py-1"><Link href={eh(view, { t: "spend", cat: c.key })} className="font-semibold text-[var(--ink)] underline">{c.label}</Link></td><td className="text-right tabular-nums">{inr(c.beforeMinor)}</td><td className="text-right tabular-nums">{inr(c.nowMinor)}</td><td className="text-right tabular-nums">{c.changePct === null ? "new" : `${c.changePct > 0 ? "+" : ""}${c.changePct}%`}</td></tr>)}</tbody></table>
            ) : <p className="text-sm text-[var(--muted)]">Nothing to compare yet.</p>}
          </Card>
        </div>
        <div className="md:col-span-2">
          <Card title={`Entries (${spend.length})`}>
            <div className="overflow-x-auto"><table className="w-full text-sm"><tbody>
              {spend.slice(0, 100).map((r) => <tr key={r.id} className="border-t"><td className="py-1 pr-3 text-[var(--muted)]"><Link href={`/dashboard/entries?from=${r.date}&to=${r.date}`} className="underline">{r.date}</Link></td><td className="pr-3">{r.description ? `${r.description} · ` : ""}<span className={r.description ? "text-[var(--muted)]" : ""}>{r.categoryName ?? r.type}</span>{r.partyName ? ` · ${r.partyName}` : ""}</td><td className="text-right tabular-nums">{inr(r.amountMinor)}</td></tr>)}
            </tbody></table></div>
          </Card>
        </div>
      </div>
    </>
  );
}
