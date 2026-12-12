import { NextResponse } from "next/server";
import { consumeLoginLink, rateLimit } from "@/lib/auth";
import { startSession } from "@/lib/session";

export const runtime = "nodejs";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// GET never signs anyone in by itself. Chat apps and link scanners fetch links to make previews without running scripts; if GET spent the
// one-time code they would use it up before the person could. So the page below signs in with a POST that a real browser sends by itself
// the moment it opens (no extra tap), and keeps a button only for the rare browser that blocks scripts.
export async function GET(req: Request) {
  const t = new URL(req.url).searchParams.get("t") ?? "";
  const html = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>Namma Paisa</title>
<body style="font-family:system-ui;max-width:22rem;margin:4rem auto;padding:0 1.5rem;background:#fdf4cf;color:#25233f"><h1 style="color:#3730a3">Namma Paisa</h1><p id="m">Opening your dashboard…</p>
<form method="post" id="f"><input type="hidden" name="t" value="${esc(t)}"><noscript><button style="width:100%;padding:.7rem;border:0;border-radius:.5rem;background:#3730a3;color:#fff;font-size:1rem">Open dashboard</button></noscript></form>
<script>document.getElementById("f").submit();setTimeout(function(){document.getElementById("m").innerHTML='<button form="f" style="width:100%;padding:.7rem;border:0;border-radius:.5rem;background:#3730a3;color:#fff;font-size:1rem">Open dashboard</button>'},4000)</script></body>`;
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
