import { requireSession } from "@/lib/session";
import { rowsFor, viewFor } from "@/lib/dashboard";
import { summarize } from "@/lib/engine/analytics";
import Link from "next/link";
import { Card, NOT_PROFIT, PeriodPicker, entriesHref as eh, inr } from "../../ui";

export default async function Reports({ searchParams }: { searchParams: Promise<{ p?: string; from?: string; to?: string }> }) {
  const s = await requireSession();
  const sp = await searchParams;
  const view = await viewFor(s, sp);
  const sum = summarize(await rowsFor(s, view.period));
  const qs = sp.from && sp.to ? `from=${view.period.from}&to=${view.period.to}` : `p=${view.period.key === "custom" ? "this_month" : view.period.key}`;
  const btn = "rounded-lg border border-[var(--rule)] bg-white px-4 py-2 text-sm font-medium hover:bg-slate-50";
  return (
    <>
      <h1 className="mb-4 text-2xl font-bold">Reports</h1>
      <PeriodPicker view={view} path="/dashboard/reports" />
      <Card title={`${view.period.from} to ${view.period.to}`} note={NOT_PROFIT}>
        <table className="w-full max-w-md text-sm"><tbody>
          <tr><td className="py-1"><Link href={eh(view, { t: "sales" })} className="font-semibold text-[var(--ink)] underline">Sales</Link></td><td className="text-right tabular-nums">{inr(sum.sales)}</td></tr>
          <tr><td className="py-1"><Link href={eh(view, { t: "spend" })} className="font-semibold text-[var(--ink)] underline">Purchases (stock)</Link></td><td className="text-right tabular-nums">{inr(sum.purchases)}</td></tr>
          <tr><td className="py-1"><Link href={eh(view, { t: "spend" })} className="font-semibold text-[var(--ink)] underline">Running costs</Link></td><td className="text-right tabular-nums">{inr(sum.opex)}</td></tr>
          <tr><td className="py-1"><Link href={eh(view, { t: "spend", cat: "salary" })} className="font-semibold text-[var(--ink)] underline">Salaries</Link></td><td className="text-right tabular-nums">{inr(sum.salary)}</td></tr>
          <tr className="border-t font-semibold"><td className="py-1"><Link href={eh(view, { t: "spend" })} className="text-[var(--ink)] underline">Total spending</Link></td><td className="text-right tabular-nums">{inr(sum.totalSpend)}</td></tr>
          <tr className="font-semibold"><td className="py-1">Net difference (estimate)</td><td className="text-right tabular-nums">{inr(sum.net)}</td></tr>
        </tbody></table>
        <div className="no-print mt-5 flex flex-wrap gap-3">
          <a className={btn} href={`/api/export?format=xlsx&${qs}`}>Download Excel</a>
          <a className={btn} href={`/api/export?format=csv&${qs}`}>Download CSV</a>
          <a className={btn} href={`/dashboard/print?${qs}`} target="_blank">Printable report (save as PDF)</a>
        </div>
      </Card>
    </>
  );
}
