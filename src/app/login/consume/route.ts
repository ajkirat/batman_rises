import { NextResponse } from "next/server";
import { consumeLoginLink, rateLimit } from "@/lib/auth";
import { startSession } from "@/lib/session";

export const runtime = "nodejs";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// GET only shows a button. Chat apps and security scanners fetch links to make previews; if GET signed you in, they would spend the
// one-time code before the person could. The code is spent only by the POST that a human triggers.
export async function GET(req: Request) {
  const t = new URL(req.url).searchParams.get("t") ?? "";
  const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Namma Paisa</title>
<body style="font-family:system-ui;max-width:22rem;margin:4rem auto;padding:0 1.5rem"><h1 style="color:#115e59">Namma Paisa</h1><p>Open your dashboard on this device?</p>
<form method="post"><input type="hidden" name="t" value="${esc(t)}"><button style="width:100%;padding:.7rem;border:0;border-radius:.5rem;background:#0f766e;color:#fff;font-size:1rem">Open dashboard</button></form></body>`;
  return new NextResponse(html, { headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "referrer-policy": "no-referrer" } });
}

export async function POST(req: Request) {
  const origin = new URL(req.url).origin;
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ?? "unknown";
  if (!(await rateLimit(`link:${ip}`, 30, 600))) return new NextResponse("Too many attempts", { status: 429 });
  const form = await req.formData();
  const m = await consumeLoginLink(String(form.get("t") ?? ""));
  if (!m) return NextResponse.redirect(new URL("/login?error=1", origin), 303);
  await startSession(m.id);
  return NextResponse.redirect(new URL("/dashboard", origin), 303);
}
