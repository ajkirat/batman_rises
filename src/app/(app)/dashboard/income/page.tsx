import { requireSession } from "@/lib/session";
import { rowsFor, viewFor } from "@/lib/dashboard";
import { byDay, salesByCustomer, salesBySource, summarize } from "@/lib/engine/analytics";
import { loadParties } from "@/lib/engine/ledger";
import { Bars, Card, DayChart, PeriodPicker, Stat, inr } from "../../ui";

export default async function Income({ searchParams }: { searchParams: Promise<{ p?: string; from?: string; to?: string }> }) {
  const s = await requireSession();
  const view = await viewFor(s, await searchParams);
  const [rows, parties] = await Promise.all([rowsFor(s, view.period), loadParties(s.db)]);
  const sum = summarize(rows);
  const owing = parties.filter((p) => p.receivableMinor > 0).sort((a, b) => b.receivableMinor - a.receivableMinor);
  return (
    <>
      <h1 className="mb-4 text-2xl font-bold">Income analytics</h1>
      <PeriodPicker view={view} path="/dashboard/income" />
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Stat label="Sales" value={inr(sum.sales)} tone="good" />
        <Stat label="Cash sales" value={inr(sum.collections.cash)} />
        <Stat label="UPI / digital" value={inr(sum.collections.digital)} />
        <Stat label="On credit" value={inr(sum.collections.credit)} />
      </div>
      <div className="mt-4 grid gap-4 md:grid-cols-2">
        <div className="md:col-span-2"><Card title="Sales by day"><DayChart points={byDay(rows, view.period.from, view.period.to)} /></Card></div>
        <Card title="By source"><Bars items={salesBySource(rows)} /></Card>
        <Card title="By customer"><Bars items={salesByCustomer(rows)} /></Card>
        <div className="md:col-span-2">
          <Card title="Who owes you">
            {owing.length ? <table className="w-full text-sm"><tbody>{owing.map((p) => <tr key={p.id} className="border-t"><td className="py-1">{p.name}</td><td className="text-right tabular-nums">{inr(p.receivableMinor)}</td></tr>)}</tbody></table> : <p className="text-sm text-[var(--muted)]">Nobody owes you anything.</p>}
          </Card>
        </div>
      </div>
    </>
  );
}
