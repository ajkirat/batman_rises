import Link from "next/link";
import { requireSession } from "@/lib/session";
import { viewFor, rowsFor } from "@/lib/dashboard";
import { byDay, summarize, spendByCategory, salesBySource } from "@/lib/engine/analytics";
import { balances, loadParties } from "@/lib/engine/ledger";
import { gatherInsights, renderInsight } from "@/lib/engine/respond";
import { pct } from "@/lib/money";
import { Bars, Card, DayChart, NOT_PROFIT, PeriodPicker, Stat, entriesHref as eh, inr } from "../ui";

export default async function Overview({ searchParams }: { searchParams: Promise<{ p?: string; from?: string; to?: string }> }) {
  const s = await requireSession();
  const view = await viewFor(s, await searchParams);
  const [rows, prevRows, bal, parties, ins] = await Promise.all([rowsFor(s, view.period), rowsFor(s, view.prev), balances(s.db), loadParties(s.db), gatherInsights(s.db, view.today)]);
  const now = summarize(rows), before = summarize(prevRows);
  const vs = (a: number, b: number) => { const p = pct(b, a); return p === null ? undefined : `${p > 0 ? "+" : ""}${p}% vs previous period`; };
  const unpaid = parties.filter((p) => p.payableMinor > 0).reduce((x, p) => x + p.payableMinor, 0);
  return (
    <>
      <h1 className="serif text-2xl font-bold text-[var(--ink)]">Hisaab</h1>
      <p className="mb-3 text-sm text-[var(--muted)]">{view.period.from} to {view.period.to}</p>
      <PeriodPicker view={view} path="/dashboard" />
      <div className="grid grid-cols-2 gap-3">
        <Stat label="Sales" value={inr(now.sales)} sub={vs(now.sales, before.sales)} tone="good" href={eh(view, { t: "sales" })} />
        <Stat label="Spending" value={inr(now.totalSpend)} sub={vs(now.totalSpend, before.totalSpend)} tone="bad" href={eh(view, { t: "spend" })} />
        <div className="col-span-2"><Stat label="Net difference (estimate, not profit)" value={inr(now.net)} tone={now.net < 0 ? "bad" : undefined} href={eh(view, { t: "all" })} /></div>
        <Stat label="Cash in hand (books)" value={inr(bal.cashMinor)} sub={`Bank ${inr(bal.bankMinor)}`} href={eh(view, { mode: "CASH" })} />
        <Link href="/dashboard/udhaar" className="block"><Stat label="Customers owe you" value={inr(bal.receivableMinor)} sub="Tap to open udhaar" /></Link>
        <Link href="/dashboard/udhaar" className="block"><Stat label="You owe suppliers" value={inr(unpaid)} sub="Tap to open udhaar" /></Link>
        <Stat label="Owner took out" value={inr(rows.filter((r) => r.type === "OWNER_WITHDRAWAL").reduce((x, r) => x + r.amountMinor, 0))} sub="Not counted as spending" href={eh(view, { t: "owner" })} />
      </div>
      <div className="mt-4 space-y-4">
        <Card title="Day by day"><DayChart points={byDay(rows, view.period.from, view.period.to)} hrefFor={(d) => `/dashboard/entries?from=${d}&to=${d}`} /></Card>
        <Card title="Kahan gaya paisa (where the money went)"><Bars items={spendByCategory(rows)} hrefFor={(i) => eh(view, { t: "spend", cat: i.key })} /><Link href="/dashboard/expenses" className="mt-3 inline-block text-sm font-bold text-[var(--ink)] underline">Spending analysis</Link></Card>
        <Card title="Where sales came from"><Bars items={salesBySource(rows)} hrefFor={(i) => eh(view, { t: "sales", cat: i.key })} /><Link href="/dashboard/income" className="mt-3 inline-block text-sm font-bold text-[var(--ink)] underline">Sales analysis</Link></Card>
        {ins.length > 0 && <Card title="Worth a look">{ins.slice(0, 4).map((i, k) => <Link key={k} href={i.kind === "unusual" || i.kind === "increase" ? eh(view, { t: "spend", cat: i.cat }) : i.kind === "unpaid_suppliers" ? "/dashboard/udhaar" : eh(view, { t: "sales" })} className="row-rule tap block py-2 text-sm">• {renderInsight(i, "en")} <b className="text-[var(--ink)]">›</b></Link>)}</Card>}
      </div>
      <p className="mt-4 text-xs text-[var(--muted)]">{NOT_PROFIT}</p>
    </>
  );
}
