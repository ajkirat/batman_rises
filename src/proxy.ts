import { NextResponse, type NextRequest } from "next/server";

// Cheap first gate: the dashboard needs a session cookie to even render. Real authorisation happens server-side in requireSession()
// (the cookie is re-verified and the member re-read from the database on every request).
export function proxy(req: NextRequest) {
  if (req.nextUrl.pathname.startsWith("/dashboard") && !req.cookies.get("np_session")) return NextResponse.redirect(new URL("/login", req.url));
  return NextResponse.next();
}
export const config = { matcher: ["/dashboard/:path*"] };
