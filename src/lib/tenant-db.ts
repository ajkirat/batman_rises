import "server-only";
import { rawDb } from "./db";
import type { PrismaClient } from "@/generated/prisma/client";

// An empty-string businessId in a create or where is a placeholder meaning "this tenant"; any other value that is not this tenant is refused.
/**
 * Tenant isolation. Application code never touches a business's rows through the raw client: it asks for forBusiness(id), a client that
 * adds `businessId = id` to every read, update and delete and stamps it on every create. Handing a query another business's id, or
 * omitting it, is not possible through this client, so one tenant can never see or change another's data.
 */
const TENANT_MODELS = new Set(["Member", "Category", "Party", "Transaction", "Posting", "Document", "PendingAction", "Message", "AuditLog", "ScheduledSend", "CashCount", "Budget", "BudgetAlert", "Recurring"]);

export class TenantViolation extends Error {}

type Args = { where?: Record<string, unknown>; data?: unknown; create?: Record<string, unknown>; [k: string]: unknown };

export function scopeArgs(model: string, operation: string, args: Args, businessId: string): Args {
  const a: Args = { ...args };
  const isBusiness = model === "Business";
  const key = isBusiness ? "id" : "businessId";
  const withWhere = () => {
    const w = a.where ?? {};
    if (key in w && w[key] !== "" && w[key] !== businessId && typeof w[key] !== "object") throw new TenantViolation(`Query for ${model} names another business`);
    a.where = { ...w, [key]: businessId };
  };
  const stamp = (row: unknown) => {
    const r = { ...(row as Record<string, unknown>) };
    if (r.businessId !== undefined && r.businessId !== "" && r.businessId !== businessId) throw new TenantViolation(`Write to ${model} names another business`);
    r.businessId = businessId;
    return r;
  };
  switch (operation) {
    case "findFirst": case "findFirstOrThrow": case "findMany": case "findUnique": case "findUniqueOrThrow":
    case "count": case "aggregate": case "groupBy": case "updateMany": case "deleteMany": case "update": case "delete":
      withWhere();
      break;
    case "create":
      if (!isBusiness) a.data = stamp(a.data);
      break;
    case "createMany":
      if (!isBusiness) a.data = Array.isArray(a.data) ? a.data.map(stamp) : stamp(a.data);
      break;
    case "upsert":
      withWhere();
      if (!isBusiness) a.create = stamp(a.create);
      break;
    default:
      throw new TenantViolation(`Operation ${operation} is not allowed on a tenant client`);
  }
  return a;
}

export function forBusiness(businessId: string, client: PrismaClient = rawDb) {
  if (!businessId) throw new TenantViolation("forBusiness needs a business id");
  return client.$extends({
    name: "tenant-scope",
    client: { $businessId: businessId },
    query: {
      $allModels: {
        $allOperations({ model, operation, args, query }) {
          if (!TENANT_MODELS.has(model) && model !== "Business") return query(args);
          return query(scopeArgs(model, operation, args as Args, businessId));
        },
      },
    },
  });
}
export type TenantDb = ReturnType<typeof forBusiness>;
