import { NextResponse } from "next/server";
import { cronAuthorized, maintenance } from "@/lib/cron";

export const runtime = "nodejs";

export async function GET(req: Request) {
  if (!cronAuthorized(req)) return new NextResponse("forbidden", { status: 403 });
  return NextResponse.json(await maintenance());
}
