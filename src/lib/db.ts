import "server-only";
import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "@/generated/prisma/client";

const g = globalThis as unknown as { prisma?: PrismaClient };

function create(): PrismaClient {
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw new Error("DATABASE_URL is not set");
  const adapter = new PrismaPg({ connectionString, max: Number(process.env.DB_POOL_MAX ?? 5) });
  // Receipt photos stay out of every query unless it asks for them, so lists and exports never pull megabytes.
  return new PrismaClient({ adapter, omit: { document: { data: true } } });
}

/** The unscoped client. Only for code that is not tenant-bound: webhook de-duplication, phone lookup, onboarding, rate limits. Everything else uses forBusiness(). */
export const rawDb = new Proxy({} as PrismaClient, {
  get(_t, prop) {
    const c = (g.prisma ??= create());
    const v = Reflect.get(c, prop, c);
    return typeof v === "function" ? v.bind(c) : v;
  },
});
