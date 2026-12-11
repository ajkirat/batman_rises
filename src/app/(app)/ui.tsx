import Link from "next/link";
import { formatINR } from "@/lib/money";
import type { DayPoint, Slice } from "@/lib/engine/analytics";
import type { View } from "@/lib/dashboard";

export const inr = formatINR;
export const PERIODS: [string, string][] = [["today", "Today"], ["yesterday", "Yesterday"], ["this_week", "This week"], ["last_7_days", "Last 7 days"], ["this_month", "This month"], ["last_month", "Last month"], ["last_30_days", "Last 30 days"], ["this_year", "This year"]];

export function Card({ title, children, note }: { title?: string; children: React.ReactNode; note?: string }) {
  return (
    <section className="card rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      {title && <h2 className="mb-3 text-sm font-semibold text-slate-600">{title}</h2>}
      {children}
      {note && <p className="mt-3 text-xs text-slate-500">{note}</p>}
    </section>
  );
}

export function Stat({ label, value, sub, tone }: { label: string; value: string; sub?: string; tone?: "good" | "bad" }) {
  return (
    <div className="card rounded-xl border border-slate-200 bg-white p-4 shadow-sm">
      <p className="text-xs font-medium uppercase tracking-wide text-slate-500">{label}</p>
      <p className={`mt-1 text-2xl font-bold ${tone === "bad" ? "text-red-700" : tone === "good" ? "text-teal-800" : ""}`}>{value}</p>
      {sub && <p className="mt-1 text-xs text-slate-500">{sub}</p>}
    </div>
  );
}

export function PeriodPicker({ view, path }: { view: View; path: string }) {
  return (
    <div className="no-print mb-4 flex flex-wrap gap-2" role="navigation" aria-label="Period">
      {PERIODS.map(([k, l]) => (
        <Link key={k} href={`${path}?p=${k}`} className={`rounded-full border px-3 py-1 text-sm ${view.period.key === k ? "border-teal-700 bg-teal-700 text-white" : "border-slate-300 bg-white hover:bg-slate-50"}`}>{l}</Link>
      ))}
      <form action={path} className="flex items-center gap-1 text-sm">
        <input type="date" name="from" defaultValue={view.period.from} className="rounded border border-slate-300 px-2 py-1" aria-label="From" />
        <span>–</span>
        <input type="date" name="to" defaultValue={view.period.to} className="rounded border border-slate-300 px-2 py-1" aria-label="To" />
        <button className="rounded border border-slate-300 bg-white px-2 py-1 hover:bg-slate-50">Go</button>
      </form>
    </div>
  );
}

/** Horizontal bars with the numbers written out, so the chart never relies on colour alone. */
export function Bars({ items, color = "#0f766e", empty = "Nothing recorded in this period." }: { items: Slice[]; color?: string; empty?: string }) {
  if (!items.length) return <p className="text-sm text-slate-500">{empty}</p>;
  const max = Math.max(...items.map((i) => i.amountMinor), 1);
  return (
    <ul className="space-y-2">
      {items.slice(0, 10).map((i) => (
        <li key={i.key}>
          <div className="flex justify-between text-sm"><span className="truncate pr-2">{i.label}</span><span className="tabular-nums">{inr(i.amountMinor)}</span></div>
          <div className="mt-1 h-2 rounded bg-slate-100" role="img" aria-label={`${i.label} ${inr(i.amountMinor)}`}><div className="h-2 rounded" style={{ width: `${Math.max(2, (i.amountMinor / max) * 100)}%`, background: color }} /></div>
        </li>
      ))}
    </ul>
  );
}

/** Daily sales (teal) and spend (amber), grouped bars in plain SVG, no chart library. */
export function DayChart({ points }: { points: DayPoint[] }) {
  if (!points.some((p) => p.sales || p.spend)) return <p className="text-sm text-slate-500">No entries in this period yet.</p>;
  const W = 640, H = 180, pad = 24, max = Math.max(...points.flatMap((p) => [p.sales, p.spend]), 1);
  const slot = (W - pad) / points.length, bw = Math.max(2, Math.min(14, slot / 2.6));
  const y = (v: number) => H - pad - (v / max) * (H - pad - 8);
  return (
    <figure>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Daily sales and spending">
        <line x1={pad} x2={W} y1={H - pad} y2={H - pad} stroke="#cbd5e1" />
        <text x={0} y={12} fontSize="10" fill="#64748b">{inr(max)}</text>
        {points.map((p, i) => {
          const x = pad + i * slot + slot / 2;
          return (
            <g key={p.date}>
              <title>{`${p.date}: sales ${inr(p.sales)}, spend ${inr(p.spend)}`}</title>
              <rect x={x - bw - 1} y={y(p.sales)} width={bw} height={H - pad - y(p.sales)} fill="#0f766e" />
              <rect x={x + 1} y={y(p.spend)} width={bw} height={H - pad - y(p.spend)} fill="#d97706" />
              {(points.length <= 14 || i % Math.ceil(points.length / 10) === 0) && <text x={x} y={H - 8} fontSize="9" textAnchor="middle" fill="#64748b">{p.date.slice(8)}</text>}
            </g>
          );
        })}
      </svg>
      <figcaption className="mt-1 flex gap-4 text-xs text-slate-600"><span><i className="mr-1 inline-block h-2 w-2 bg-teal-700" />Sales</span><span><i className="mr-1 inline-block h-2 w-2 bg-amber-600" />Spending</span></figcaption>
    </figure>
  );
}

export const NOT_PROFIT = "Net difference is sales minus spending recorded here. It is an estimate, not profit: it ignores unrecorded entries, stock left over and unpaid bills.";
