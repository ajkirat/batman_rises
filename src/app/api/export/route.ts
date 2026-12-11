import { NextResponse } from "next/server";
import { exportBusinessData } from "@/lib/account";
import { viewFor, rowsFor } from "@/lib/dashboard";
import { can } from "@/lib/engine/permissions";
import { ledgerTable, toCsv, toXlsx } from "@/lib/reports";
import { getSession } from "@/lib/session";
import { audit } from "@/lib/engine/ledger";

export const runtime = "nodejs";

// GET /api/export?format=csv|xlsx|json&p=this_month  (or from/to). Signed-in members with the export permission only.
export async function GET(req: Request) {
  const s = await getSession();
  if (!s) return new NextResponse("unauthorised", { status: 401 });
  if (!can(s.role, "export")) return new NextResponse("forbidden", { status: 403 });
  const q = new URL(req.url).searchParams;
  const format = q.get("format");
  const stamp = new Date().toISOString().slice(0, 10);
  const headers = (type: string, name: string) => ({ "content-type": type, "content-disposition": `attachment; filename="${name}"`, "cache-control": "no-store" });
  await audit(s.db, { id: s.memberId, name: s.name, channel: "dashboard" }, "report.exported", "Business", s.businessId, null, { format });
  if (format === "json") {
    if (s.role !== "OWNER") return new NextResponse("forbidden", { status: 403 });
    return new NextResponse(JSON.stringify(await exportBusinessData(s.businessId), null, 2), { headers: headers("application/json", `namma-paisa-data-${stamp}.json`) });
  }
  const view = await viewFor(s, { p: q.get("p") ?? undefined, from: q.get("from") ?? undefined, to: q.get("to") ?? undefined });
  const rows = await rowsFor(s, view.period);
  if (format === "csv") return new NextResponse(toCsv(ledgerTable(rows)), { headers: headers("text/csv; charset=utf-8", `namma-paisa-${view.period.from}_${view.period.to}.csv`) });
  if (format === "xlsx") return new NextResponse(new Uint8Array(toXlsx(rows, `${s.businessName}: ${view.period.from} to ${view.period.to}`)), { headers: headers("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", `namma-paisa-${view.period.from}_${view.period.to}.xlsx`) });
  return new NextResponse("unknown format", { status: 400 });
}
