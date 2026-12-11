import { requireSession } from "@/lib/session";
import { viewFor, rowsFor } from "@/lib/dashboard";
import { byDay, summarize, spendByCategory, salesBySource } from "@/lib/engine/analytics";
import { balances, loadParties } from "@/lib/engine/ledger";
import { gatherInsights, renderInsight } from "@/lib/engine/respond";
import { pct } from "@/lib/money";
import { Bars, Card, DayChart, NOT_PROFIT, PeriodPicker, Stat, inr } from "../ui";

export default async function Overview({ searchParams }: { searchParams: Promise<{ p?: string; from?: string; to?: string }> }) {
  const s = await requireSession();
  const view = await viewFor(s, await searchParams);
  const [rows, prevRows, bal, parties, ins] = await Promise.all([rowsFor(s, view.period), rowsFor(s, view.prev), balances(s.db), loadParties(s.db), gatherInsights(s.db, view.today)]);
  const now = summarize(rows), before = summarize(prevRows);
  const vs = (a: number, b: number) => { const p = pct(b, a); return p === null ? undefined : `${p > 0 ? "+" : ""}${p}% vs previous period`; };
  const unpaid = parties.filter((p) => p.payableMinor > 0).reduce((x, p) => x + p.payableMinor, 0);
  return (
    <>
      <h1 className="mb-1 text-2xl font-bold">Overview</h1>
      <p className="mb-4 text-sm text-slate-500">{view.period.from} to {view.period.to}</p>
      <PeriodPicker view={view} path="/dashboard" />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Sales" value={inr(now.sales)} sub={vs(now.sales, before.sales)} tone="good" />
        <Stat label="Spending" value={inr(now.totalSpend)} sub={vs(now.totalSpend, before.totalSpend)} />
        <Stat label="Net difference (estimate)" value={inr(now.net)} sub="Not profit" tone={now.net < 0 ? "bad" : undefined} />
        <Stat label="Cash in hand (books)" value={inr(bal.cashMinor)} sub={`Bank ${inr(bal.bankMinor)}`} />
        <Stat label="Customers owe you" value={inr(bal.receivableMinor)} />
        <Stat label="You owe suppliers" value={inr(unpaid)} />
        <Stat label="Owner took out" value={inr(rows.filter((r) => r.type === "OWNER_WITHDRAWAL").reduce((x, r) => x + r.amountMinor, 0))} sub="Not counted as spending" />
        <Stat label="Entries" value={String(rows.length)} />
      </div>
      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <div className="md:col-span-2"><Card title="Day by day"><DayChart points={byDay(rows, view.period.from, view.period.to)} /></Card></div>
        <Card title="Where the money went"><Bars items={spendByCategory(rows)} color="#d97706" /></Card>
        <Card title="Where sales came from"><Bars items={salesBySource(rows)} /></Card>
        {ins.length > 0 && <div className="md:col-span-2"><Card title="Worth a look">{ins.slice(0, 4).map((i, k) => <p key={k} className="py-1 text-sm">• {renderInsight(i, "en")}</p>)}</Card></div>}
      </div>
      <p className="mt-4 text-xs text-slate-500">{NOT_PROFIT}</p>
    </>
  );
}
