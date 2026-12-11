import { requireSession } from "@/lib/session";
import { rowsFor, viewFor } from "@/lib/dashboard";
import { contribution, spendByCategory, summarize } from "@/lib/engine/analytics";
import { NOT_PROFIT, inr } from "../../ui";
import { PrintButton } from "./print-button";

// A clean A4 page. "Print" -> "Save as PDF" in any browser produces the PDF; no server-side PDF engine to maintain.
export default async function Print({ searchParams }: { searchParams: Promise<{ p?: string; from?: string; to?: string }> }) {
  const s = await requireSession();
  const view = await viewFor(s, await searchParams);
  const rows = await rowsFor(s, view.period);
  const sum = summarize(rows);
  return (
    <article className="mx-auto max-w-3xl bg-white p-6 text-sm">
      <PrintButton />
      <h1 className="text-xl font-bold">{s.businessName}</h1>
      <p className="text-[var(--muted)]">Accounts report · {view.period.from} to {view.period.to}</p>
      <table className="mt-4 w-full"><tbody>
        {([["Sales", sum.sales], ["Purchases (stock)", sum.purchases], ["Running costs", sum.opex], ["Salaries", sum.salary], ["Total spending", sum.totalSpend], ["Net difference (estimate)", sum.net]] as [string, number][]).map(([l, v]) => <tr key={l} className="border-b"><td className="py-1">{l}</td><td className="text-right tabular-nums">{inr(v)}</td></tr>)}
      </tbody></table>
      <p className="mt-2 text-xs text-[var(--muted)]">{NOT_PROFIT}</p>
      <h2 className="mt-6 font-semibold">Spending by category</h2>
      <table className="w-full"><tbody>{spendByCategory(rows).map((c) => <tr key={c.key} className="border-b"><td className="py-1">{c.label}</td><td className="text-right tabular-nums">{inr(c.amountMinor)}</td></tr>)}</tbody></table>
      <h2 className="mt-6 font-semibold">All entries ({rows.length})</h2>
      <table className="w-full text-xs"><thead><tr className="text-left"><th>No.</th><th>Date</th><th>Entry</th><th className="text-right">Amount</th></tr></thead>
        <tbody>{rows.map((r) => { const c = contribution(r); return <tr key={r.id} className="border-b"><td>{r.seq}</td><td>{r.date}</td><td>{r.categoryName ?? r.type}{r.partyName ? ` · ${r.partyName}` : ""}{c.sales + c.purchases + c.opex + c.salary + c.wastage === 0 ? " (not income or expense)" : ""}</td><td className="text-right tabular-nums">{inr(r.amountMinor)}</td></tr>; })}</tbody></table>
      <p className="mt-6 text-xs text-[var(--muted)]">Generated {new Date().toISOString().slice(0, 10)} by Namma Paisa from recorded entries. Reversed entries are shown by their cancelling pair in the full export.</p>
    </article>
  );
}
