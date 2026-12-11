import { NextResponse } from "next/server";
import { cronAuthorized, runDaily } from "@/lib/cron";
import { sendMessages } from "@/lib/channels/whatsapp";

export const runtime = "nodejs";
export const maxDuration = 300;

// GET /api/cron/daily  (Vercel Cron sends Authorization: Bearer $CRON_SECRET). Sends whatever summaries are due today, then housekeeping.
export async function GET(req: Request) {
  if (!cronAuthorized(req)) return new NextResponse("forbidden", { status: 403 });
  return NextResponse.json(await runDaily((to, m) => sendMessages(to, m)));
}
