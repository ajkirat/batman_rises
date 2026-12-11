import "server-only";
import { rawDb } from "./db";
import { decrypt } from "./crypto";
import { forBusiness } from "./tenant-db";

/** Everything we hold about a business, as plain JSON the owner can keep. Phone numbers are decrypted for the owner; hashes and PIN data are not included. */
export async function exportBusinessData(businessId: string) {
  const db = forBusiness(businessId);
  const [business, members, categories, parties, txns, cashCounts, audit] = await Promise.all([
    rawDb.business.findUnique({ where: { id: businessId } }),
    db.member.findMany(),
    db.category.findMany(),
    db.party.findMany(),
    db.transaction.findMany({ include: { postings: true }, orderBy: { seq: "asc" } }),
    db.cashCount.findMany(),
    db.auditLog.findMany({ orderBy: { at: "asc" } }),
  ]);
  return {
    exportedAt: new Date().toISOString(),
    business,
    members: members.map((m) => ({ id: m.id, name: m.name, role: m.role, phone: decrypt(m.phoneEnc), active: m.active })),
    categories, parties: parties.map((p) => ({ ...p, phoneEnc: undefined })), transactions: txns, cashCounts, auditLog: audit,
  };
}

/** Permanent deletion of the business and everything under it. The database blocks deleting ledger rows except through this path. */
export async function deleteBusiness(businessId: string): Promise<void> {
  const members = await rawDb.member.findMany({ where: { businessId }, select: { id: true } });
  await rawDb.$transaction(async (tx) => {
    await tx.$executeRaw`select set_config('namma.allow_destructive', 'on', true)`;
    await tx.loginCode.deleteMany({ where: { memberId: { in: members.map((m) => m.id) } } });
    await tx.business.delete({ where: { id: businessId } });
    await tx.deletionLog.create({ data: { businessId } }); // proof that deletion happened, with no business data
  });
}
