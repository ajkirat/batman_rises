import { rawDb } from "@/lib/db";
import { createBusiness } from "@/lib/engine/ledger";
import { forBusiness } from "@/lib/tenant-db";

export async function dbUp(): Promise<boolean> {
  try {
    await rawDb.$queryRaw`select 1`;
    return true;
  } catch {
    console.warn("Skipping database tests: no Postgres at DATABASE_URL (see README, \"Running the tests\")");
    return false;
  }
}

let n = 0;
export async function newBusiness(type = "tea_shop", language: string | null = null) {
  n++;
  const phone = `9${String(Date.now()).slice(-7)}${String(n).padStart(2, "0")}`.slice(0, 10);
  const { business, owner } = await createBusiness({ name: `Test ${type} ${n}`, type, language, ownerName: "Owner", ownerPhone: phone });
  return { business, owner, phone, db: forBusiness(business.id) };
}
