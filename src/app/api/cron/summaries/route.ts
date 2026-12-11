import { NextResponse } from "next/server";
import { cronAuthorized, sendSummaries } from "@/lib/cron";
import { sendMessages } from "@/lib/channels/whatsapp";

export const runtime = "nodejs";
export const maxDuration = 300;

// GET /api/cron/summaries?kind=DAILY|WEEKLY|MONTHLY|UDHAAR   (Authorization: Bearer $CRON_SECRET)
export async function GET(req: Request) {
  if (!cronAuthorized(req)) return new NextResponse("forbidden", { status: 403 });
  const kind = new URL(req.url).searchParams.get("kind")?.toUpperCase();
  if (kind !== "DAILY" && kind !== "WEEKLY" && kind !== "MONTHLY" && kind !== "UDHAAR") return new NextResponse("bad kind", { status: 400 });
  return NextResponse.json(await sendSummaries(kind, (to, m) => sendMessages(to, m)));
}
