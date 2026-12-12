import Link from "next/link";
import { formatINR } from "@/lib/money";
import type { DayPoint, Slice } from "@/lib/engine/analytics";
import type { View } from "@/lib/dashboard";

export const inr = formatINR;
export const PERIODS: [string, string][] = [["today", "Today"], ["yesterday", "Yesterday"], ["this_week", "This week"], ["last_7_days", "Last 7 days"], ["this_month", "This month"], ["last_month", "Last month"], ["last_30_days", "Last 30 days"], ["this_year", "This year"]];

export function Card({ title, children, note }: { title?: string; children: React.ReactNode; note?: string }) {
  return (
    <section className="card p-4">
      {title && <h2 className="mb-3 text-xs font-bold uppercase tracking-widest text-[var(--muted)]">{title}</h2>}
      {children}
      {note && <p className="mt-3 text-xs text-[var(--muted)]">{note}</p>}
    </section>
  );
}

/** The period of a view as a query string, so a tap on a tile or bar keeps the dates being looked at. */
export const periodQs = (view: View) => (view.period.key === "custom" ? `from=${view.period.from}&to=${view.period.to}` : `p=${view.period.key}`);
/** Where a tap on a number goes: the entries behind it. */
export const entriesHref = (view: View, f: Record<string, string>) => `/dashboard/entries?${periodQs(view)}&${new URLSearchParams(f).toString()}`;

export function Stat({ label, value, sub, tone, href }: { label: string; value: string; sub?: string; tone?: "good" | "bad"; href?: string }) {
  const Wrap = ({ children }: { children: React.ReactNode }) => (href ? <Link href={href} className="card tap block p-3">{children}</Link> : <div className="card p-3">{children}</div>);
  return (
    <Wrap>
      <p className="text-[11px] font-semibold uppercase tracking-wide text-[var(--muted)]">{label}</p>
      <p className={`num mt-1 text-xl font-extrabold sm:text-2xl ${tone === "bad" ? "text-[var(--red)]" : tone === "good" ? "text-[var(--green)]" : "text-[var(--ink)]"}`}>{value}</p>
      {sub && <p className="mt-1 text-xs text-[var(--muted)]">{sub}</p>}
      {href && <p className="mt-1 text-[11px] font-bold text-[var(--ink)]">See entries ›</p>}
    </Wrap>
  );
}

export function Stamp({ children, tone = "ink" }: { children: React.ReactNode; tone?: "ink" | "red" | "green" }) {
  return <span className="stamp" style={{ color: `var(--${tone === "ink" ? "ink" : tone})` }}>{children}</span>;
}

/** Period chips scroll sideways on a phone; the custom range sits below. */
export function PeriodPicker({ view, path, extra = "" }: { view: View; path: string; extra?: string }) {
  return (
    <div className="no-print mb-4" role="navigation" aria-label="Period">
      <div className="-mx-4 flex gap-2 overflow-x-auto px-4 pb-2">
        {PERIODS.map(([k, l]) => (
          <Link key={k} href={`${path}?p=${k}${extra}`} className={`chip ${view.period.key === k ? "on" : ""}`}>{l}</Link>
        ))}
      </div>
      <details className="mt-1 text-sm">
        <summary className="cursor-pointer py-1 font-semibold text-[var(--ink)]">Pick dates</summary>
        <form action={path} className="mt-2 flex flex-wrap items-center gap-2">
          {extra && <input type="hidden" name="t" value={extra.replace("&t=", "")} />}
          <input type="date" name="from" defaultValue={view.period.from} aria-label="From" />
          <span>to</span>
          <input type="date" name="to" defaultValue={view.period.to} aria-label="To" />
          <button className="pen sm">Go</button>
        </form>
      </details>
    </div>
  );
}

/** Horizontal bars drawn like pen hatching, with the numbers written out so nothing relies on colour alone. */
export function Bars({ items, empty = "Nothing recorded in this period.", hrefFor }: { items: Slice[]; color?: string; empty?: string; hrefFor?: (i: Slice) => string }) {
  if (!items.length) return <p className="text-sm text-[var(--muted)]">{empty}</p>;
  const max = Math.max(...items.map((i) => i.amountMinor), 1);
  return (
    <ul className="space-y-3">
      {items.slice(0, 10).map((i) => {
        const Row = ({ children }: { children: React.ReactNode }) => (hrefFor ? <Link href={hrefFor(i)} className="tap -mx-2 block rounded-md px-2 py-1" aria-label={`${i.label}: see entries`}>{children}</Link> : <>{children}</>);
        return (
        <li key={i.key}><Row>
          <div className="flex justify-between gap-3 text-sm"><span className="truncate">{i.label}</span><span className="num font-bold">{inr(i.amountMinor)}</span></div>
          <div className="mt-1 h-2.5 rounded-sm border border-[var(--ink)]" role="img" aria-label={`${i.label} ${inr(i.amountMinor)}`}><div className="hatch h-full" style={{ width: `${Math.max(3, (i.amountMinor / max) * 100)}%` }} /></div>
        </Row></li>
        );
      })}
    </ul>
  );
}

/** Daily sales (green) and spend (red) in plain SVG, no chart library. */
export function DayChart({ points, hrefFor }: { points: DayPoint[]; hrefFor?: (date: string) => string }) {
  if (!points.some((p) => p.sales || p.spend)) return <p className="text-sm text-[var(--muted)]">No entries in this period yet.</p>;
  const W = 640, H = 180, pad = 24, max = Math.max(...points.flatMap((p) => [p.sales, p.spend]), 1);
  const slot = (W - pad) / points.length, bw = Math.max(2, Math.min(14, slot / 2.6));
  const y = (v: number) => H - pad - (v / max) * (H - pad - 8);
  return (
    <figure>
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full" role="img" aria-label="Daily sales and spending">
        <line x1={pad} x2={W} y1={H - pad} y2={H - pad} stroke="#d6c276" />
        <text x={0} y={12} fontSize="11" fill="#686284">{inr(max)}</text>
        {points.map((p, i) => {
          const x = pad + i * slot + slot / 2;
          const bars = (
            <>
              <title>{`${p.date}: sales ${inr(p.sales)}, spend ${inr(p.spend)}`}</title>
              {hrefFor && <rect x={x - slot / 2} y={0} width={slot} height={H} fill="transparent" />}
              <rect x={x - bw - 1} y={y(p.sales)} width={bw} height={H - pad - y(p.sales)} fill="#2d6a3e" />
              <rect x={x + 1} y={y(p.spend)} width={bw} height={H - pad - y(p.spend)} fill="#b3261e" />
              {(points.length <= 14 || i % Math.ceil(points.length / 10) === 0) && <text x={x} y={H - 8} fontSize="10" textAnchor="middle" fill="#686284">{p.date.slice(8)}</text>}
            </>
          );
          return hrefFor ? <Link key={p.date} href={hrefFor(p.date)} aria-label={`${p.date}: see entries`} className="tap-svg">{bars}</Link> : <g key={p.date}>{bars}</g>;
        })}
      </svg>
      <figcaption className="mt-1 flex flex-wrap gap-4 text-xs text-[var(--muted)]">{hrefFor && <span className="font-bold text-[var(--ink)]">Tap a day to see its entries</span>}<span><i className="mr-1 inline-block h-2 w-2 bg-[var(--green)]" />Sales</span><span><i className="mr-1 inline-block h-2 w-2 bg-[var(--red)]" />Spending</span></figcaption>
    </figure>
  );
}

export const NOT_PROFIT = "Net difference is sales minus spending recorded here. It is an estimate, not profit: it ignores unrecorded entries, stock left over and unpaid bills.";
