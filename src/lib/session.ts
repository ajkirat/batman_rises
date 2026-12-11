import "server-only";
import { SignJWT, jwtVerify } from "jose";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { activeMember } from "./auth";
import type { Role } from "./domain";
import { forBusiness } from "./tenant-db";

const COOKIE = "np_session";
const HOURS = 12;
const key = () => {
  const s = process.env.AUTH_SECRET;
  if (!s || s.length < 32) throw new Error("AUTH_SECRET must be set to a random string of at least 32 characters");
  return new TextEncoder().encode(s);
};

export async function startSession(memberId: string) {
  const jwt = await new SignJWT({}).setProtectedHeader({ alg: "HS256" }).setSubject(memberId).setIssuedAt().setExpirationTime(`${HOURS}h`).sign(key());
  (await cookies()).set(COOKIE, jwt, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", path: "/", maxAge: HOURS * 3600 });
}
export async function endSession() { (await cookies()).delete(COOKIE); }

export type Session = { memberId: string; businessId: string; businessName: string; role: Role; name: string; db: ReturnType<typeof forBusiness> };

/** The signed-in member, re-read from the database every time, so removing someone or changing their role takes effect at once. */
export async function getSession(): Promise<Session | null> {
  const jwt = (await cookies()).get(COOKIE)?.value;
  if (!jwt) return null;
  try {
    const { payload } = await jwtVerify(jwt, key(), { algorithms: ["HS256"] });
    const m = payload.sub ? await activeMember(payload.sub) : null;
    if (!m) return null;
    return { memberId: m.id, businessId: m.businessId, businessName: m.business.name, role: m.role as Role, name: m.name, db: forBusiness(m.businessId) };
  } catch {
    return null;
  }
}
export async function requireSession(): Promise<Session> {
  const s = await getSession();
  if (!s) redirect("/login");
  return s;
}
