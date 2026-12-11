import { NextResponse, after } from "next/server";
import { processParsed } from "@/lib/channels/process";
import { issueLoginLink } from "@/lib/auth";
import type { Deps } from "@/lib/engine/conversation";
import { parsePayload, verifyHandshake, verifySignature } from "@/lib/channels/whatsapp";

export const runtime = "nodejs";

const deps: Deps = { dashboardUrl: async (m) => (process.env.APP_URL ? issueLoginLink(m.id, process.env.APP_URL) : null) };

export function GET(req: Request) {
  const challenge = verifyHandshake(new URL(req.url).searchParams);
  return challenge === null ? new NextResponse("forbidden", { status: 403 }) : new NextResponse(challenge, { status: 200 });
}

export async function POST(req: Request) {
  // The signature is over the exact bytes Meta sent, so read the raw body first and parse it afterwards.
  const raw = await req.text();
  if (raw.length > 1_000_000 || !verifySignature(raw, req.headers.get("x-hub-signature-256"))) return new NextResponse("forbidden", { status: 403 });
  let body: unknown;
  try { body = JSON.parse(raw); } catch { return new NextResponse("bad request", { status: 400 }); }
  const messages = parsePayload(body);
  // Answer Meta immediately; the work continues after the response so Meta does not retry slow replies.
  after(async () => { for (const m of messages) await processParsed(m, deps); });
  return NextResponse.json({ ok: true });
}
