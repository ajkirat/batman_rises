import { requireSession } from "@/lib/session";
import { todayIn } from "@/lib/dates";
import { gatherInsights, renderInsight } from "@/lib/engine/respond";
import Link from "next/link";
import { Card } from "../../ui";
import { rawDb } from "@/lib/db";

export default async function Insights() {
  const s = await requireSession();
  const tz = (await rawDb.business.findUnique({ where: { id: s.businessId }, select: { timezone: true } }))?.timezone ?? "Asia/Kolkata";
  const ins = await gatherInsights(s.db, todayIn(tz));
  return (
    <>
      <h1 className="mb-4 text-2xl font-bold">Insights</h1>
      <Card title="Things I noticed" note="These compare the last 7 days with the 7 before. They only say what the entries show; if entries are missing, they can be wrong.">
        {ins.length ? <ul className="space-y-2">{ins.map((i, k) => <li key={k} className="text-sm"><Link href={i.kind === "unusual" || i.kind === "increase" ? `/dashboard/entries?p=last_7_days&t=spend&cat=${i.cat}` : i.kind === "unpaid_suppliers" ? "/dashboard/udhaar" : "/dashboard/entries?p=last_7_days&t=sales"} className="tap -mx-2 block rounded-md px-2 py-2">• {renderInsight(i, "en")} <b className="text-[var(--ink)]">›</b></Link></li>)}</ul> : <p className="text-sm text-[var(--muted)]">Nothing unusual. Keep recording, and I will point things out as they appear.</p>}
      </Card>
    </>
  );
}
