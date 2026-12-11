import { requireSession } from "@/lib/session";
import { todayIn } from "@/lib/dates";
import { rawDb } from "@/lib/db";
import { loadParties } from "@/lib/engine/ledger";
import { udhaarBook } from "@/lib/engine/udhaar";
import { can } from "@/lib/engine/permissions";
import { Act } from "../../engine-ui";
import { Stamp, inr } from "../../ui";

export default async function Udhaar() {
  const s = await requireSession();
  if (!can(s.role, "query.full")) return <div className="card p-4 text-sm">Only the owner, managers and accountants can see udhaar.</div>;
  const tz = (await rawDb.business.findUnique({ where: { id: s.businessId }, select: { timezone: true } }))?.timezone ?? "Asia/Kolkata";
  const [parties, book] = await Promise.all([loadParties(s.db), udhaarBook(s.db, todayIn(tz))]);
  const age = new Map(book.map((b) => [b.id, b.ageDays]));
  const open = parties.map((p) => ({ ...p, net: p.receivableMinor - p.payableMinor })).filter((p) => p.net !== 0).sort((a, b) => Math.abs(b.net) - Math.abs(a.net));
  const owed = open.filter((p) => p.net > 0), owe = open.filter((p) => p.net < 0);
  const totalOwed = owed.reduce((x, p) => x + p.net, 0), totalOwe = owe.reduce((x, p) => x - p.net, 0);
  return (
    <>
      <h1 className="serif text-2xl font-bold text-[var(--ink)]">Udhaar khata</h1>
      <div className="mt-3 grid grid-cols-2 gap-3">
        <div className="card p-3"><p className="text-[11px] font-semibold uppercase text-[var(--muted)]">Aapko milna hai</p><p className="num text-xl font-extrabold text-[var(--red)]">{inr(totalOwed)}</p></div>
        <div className="card p-3"><p className="text-[11px] font-semibold uppercase text-[var(--muted)]">Aapko dena hai</p><p className="num text-xl font-extrabold text-[var(--ink)]">{inr(totalOwe)}</p></div>
      </div>
      <div className="my-3 flex flex-wrap gap-2">
        <Act id="a:newudhaar" title="New udhaar" className="pen">＋ New udhaar</Act>
        {owed.length > 0 && <Act id="a:remindall" title="Remind all overdue" className="pen o">Remind all overdue</Act>}
      </div>
      {open.length === 0 && <div className="card p-4 text-sm">No one owes you, and you owe no one. Say &quot;Ramesh ko 500 udhaar diya&quot; to start.</div>}
      <ul className="space-y-3">
        {open.map((p) => (
          <li key={p.id} className="card p-3">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0"><p className="font-bold">{p.name}</p><p className="text-xs text-[var(--muted)]">{p.net > 0 ? "owes you" : "you owe"}{age.get(p.id) ? ` · ${age.get(p.id)} days` : ""}</p></div>
              <div className="text-right"><p className={`num text-lg font-extrabold ${p.net > 0 ? "text-[var(--red)]" : "text-[var(--ink)]"}`}>{inr(Math.abs(p.net))}</p>{p.net > 0 && (age.get(p.id) ?? 0) >= 15 && <Stamp tone="red">overdue</Stamp>}</div>
            </div>
            <div className="mt-3 flex flex-wrap gap-2">
              {p.net > 0 ? (
                <><Act id={`a:remind:${p.id}`} title={`Remind ${p.name}`} className="pen red sm">Yaad dilao</Act><Act id={`a:gotpay:${p.id}`} title={`Payment from ${p.name}`} className="pen o sm">Paisa mila</Act></>
              ) : (
                <Act id={`a:ipaid:${p.id}`} title={`Paid ${p.name}`} className="pen sm">Maine diya</Act>
              )}
              <Act id={`a:party:${p.id}`} title={p.name} className="pen o sm">Statement</Act>
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
