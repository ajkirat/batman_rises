import { redirect } from "next/navigation";
import { deleteBusiness } from "@/lib/account";
import { can } from "@/lib/engine/permissions";
import { addMember, audit } from "@/lib/engine/ledger";
import { rawDb } from "@/lib/db";
import { rateLimit } from "@/lib/auth";
import { endSession, requireSession } from "@/lib/session";
import { Card } from "../../ui";
import { buildSummary } from "@/lib/engine/respond";
import { sendMessages } from "@/lib/channels/whatsapp";
import { decrypt } from "@/lib/crypto";
import { todayIn } from "@/lib/dates";
import type { Lang } from "@/lib/domain";

async function addStaff(form: FormData) {
  "use server";
  const s = await requireSession();
  if (!can(s.role, "members")) redirect("/dashboard/settings?e=denied");
  const role = String(form.get("role"));
  if (!["MANAGER", "ACCOUNTANT", "STAFF"].includes(role)) redirect("/dashboard/settings?e=role");
  const name = String(form.get("name") ?? "").trim().slice(0, 60);
  const phone = String(form.get("phone") ?? "").trim();
  if (!name || phone.replace(/\D/g, "").length < 10) redirect("/dashboard/settings?e=input");
  try { await addMember(s.db, { name, phone, role: role as "MANAGER" }, { id: s.memberId, name: s.name, channel: "dashboard" }); } catch { redirect("/dashboard/settings?e=taken"); }
  redirect("/dashboard/settings?ok=added");
}

async function removeStaff(form: FormData) {
  "use server";
  const s = await requireSession();
  if (!can(s.role, "members")) redirect("/dashboard/settings?e=denied");
  const id = String(form.get("id"));
  if (id === s.memberId) redirect("/dashboard/settings?e=self");
  await s.db.member.updateMany({ where: { id }, data: { active: false } });
  await audit(s.db, { id: s.memberId, name: s.name, channel: "dashboard" }, "member.deactivated", "Member", id, null, null);
  redirect("/dashboard/settings?ok=removed");
}

/** On-demand summary to the signed-in person's own WhatsApp: today, the last 7 days, or last month. */
async function sendSummaryNow(form: FormData) {
  "use server";
  const s = await requireSession();
  if (!can(s.role, "query.full")) redirect("/dashboard/settings?e=denied");
  const kind = String(form.get("kind"));
  if (kind !== "DAILY" && kind !== "WEEKLY" && kind !== "MONTHLY") redirect("/dashboard/settings?e=input");
  if (!(await rateLimit(`sum:${s.memberId}`, 6, 3600))) redirect("/dashboard/settings?e=slow");
  const [biz, me] = await Promise.all([rawDb.business.findUnique({ where: { id: s.businessId }, select: { timezone: true, preferredLanguage: true } }), rawDb.member.findUnique({ where: { id: s.memberId }, select: { phoneEnc: true, lastLanguage: true } })]);
  const phone = decrypt(me?.phoneEnc);
  if (!phone) redirect("/dashboard/settings?e=nosend");
  const lang = ((biz?.preferredLanguage ?? me?.lastLanguage) as Lang | null) ?? "en";
  const text = await buildSummary(s.db, kind as "DAILY", todayIn(biz?.timezone ?? "Asia/Kolkata"), lang);
  let ok = true;
  try { await sendMessages(phone!, [{ text }]); } catch { ok = false; }
  redirect(ok ? "/dashboard/settings?ok=sent" : "/dashboard/settings?e=nosend");
}

async function setLanguage(form: FormData) {
  "use server";
  const s = await requireSession();
  if (!can(s.role, "settings")) redirect("/dashboard/settings?e=denied");
  const v = String(form.get("lang"));
  await s.db.business.update({ where: { id: "" }, data: { preferredLanguage: ["en", "hi", "kn", "te", "ml"].includes(v) ? v : null } });
  redirect("/dashboard/settings?ok=saved");
}

async function destroy(form: FormData) {
  "use server";
  const s = await requireSession();
  if (s.role !== "OWNER") redirect("/dashboard/settings?e=denied");
  if (String(form.get("confirm")).trim() !== s.businessName) redirect("/dashboard/settings?e=confirm");
  if (!(await rateLimit(`del:${s.businessId}`, 3, 3600))) redirect("/dashboard/settings?e=slow");
  await deleteBusiness(s.businessId);
  await endSession();
  redirect("/?deleted=1");
}

const MSG: Record<string, string> = { denied: "Only the owner can do that.", role: "Pick a role.", input: "Enter a name and a 10-digit number.", taken: "That number already belongs to a business.", self: "You cannot remove yourself.", confirm: "The name did not match, nothing was deleted.", slow: "Too many attempts. Try later.", added: "Team member added.", removed: "Team member removed.", saved: "Saved.", sent: "Sent. Check your WhatsApp.", nosend: "I could not send it. WhatsApp only lets me message you if you wrote to me in the last 24 hours. Send me any message on WhatsApp, then try again." };

export default async function Settings({ searchParams }: { searchParams: Promise<{ e?: string; ok?: string }> }) {
  const s = await requireSession();
  const sp = await searchParams;
  const [biz, members] = await Promise.all([rawDb.business.findUnique({ where: { id: s.businessId } }), s.db.member.findMany({ where: { active: true }, orderBy: { createdAt: "asc" } })]);
  const input = "rounded border border-[var(--rule)] px-2 py-1.5 text-sm";
  const note = sp.e ? MSG[sp.e] : sp.ok ? MSG[sp.ok] : null;
  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-bold">Settings</h1>
      {note && <p role="status" className={`rounded p-2 text-sm ${sp.e ? "bg-red-50 text-red-800" : "bg-teal-50 text-teal-900"}`}>{note}</p>}
      {can(s.role, "query.full") && (
        <div id="summary"><Card title="Summary on WhatsApp" note="Sends the same summary the evening job sends, to your own WhatsApp, right now.">
          <form action={sendSummaryNow} className="flex flex-wrap gap-2">
            <button name="kind" value="DAILY" className="pen">Today</button>
            <button name="kind" value="WEEKLY" className="pen o">Last 7 days</button>
            <button name="kind" value="MONTHLY" className="pen o">Last month</button>
          </form>
        </Card></div>
      )}
      <Card title="Language of replies">
        <form action={setLanguage} className="flex gap-2">
          <select name="lang" defaultValue={biz?.preferredLanguage ?? ""} className={input} disabled={!can(s.role, "settings")}>
            <option value="">Same as the language I write in</option>
            <option value="en">English</option><option value="hi">हिन्दी</option><option value="kn">ಕನ್ನಡ</option><option value="te">తెలుగు</option><option value="ml">മലയാളം</option>
          </select>
          {can(s.role, "settings") && <button className="rounded bg-[var(--ink)] px-3 py-1.5 text-sm text-white">Save</button>}
        </form>
      </Card>
      <Card title="Team" note="Staff can record entries and see today's numbers. Accountants and managers see reports. Only the owner records personal money movements.">
        <ul className="divide-y text-sm">
          {members.map((m) => (
            <li key={m.id} className="flex items-center justify-between py-2"><span>{m.name} <span className="text-[var(--muted)]">· {m.role.toLowerCase()}</span></span>
              {can(s.role, "members") && m.id !== s.memberId && <form action={removeStaff}><input type="hidden" name="id" value={m.id} /><button className="text-red-700 underline">Remove</button></form>}
            </li>
          ))}
        </ul>
        {can(s.role, "members") && (
          <form action={addStaff} className="mt-3 flex flex-wrap gap-2">
            <input name="name" placeholder="Name" className={input} required /><input name="phone" placeholder="WhatsApp number" type="tel" className={input} required />
            <select name="role" className={input}><option value="STAFF">Staff</option><option value="ACCOUNTANT">Accountant</option><option value="MANAGER">Manager</option></select>
            <button className="rounded bg-[var(--ink)] px-3 py-1.5 text-sm text-white">Add</button>
          </form>
        )}
      </Card>
      {s.role === "OWNER" && (
        <>
          <Card title="Your data" note="Everything we hold about this business, as one file.">
            <a className="rounded-lg border border-[var(--rule)] bg-white px-4 py-2 text-sm font-medium hover:bg-slate-50" href="/api/export?format=json">Download all my data (JSON)</a>
          </Card>
          <Card title="Delete this business" note="Permanent. Removes every entry, person, document and message for this business. The database keeps only a note that a deletion happened.">
            <form action={destroy} className="flex flex-wrap gap-2">
              <input name="confirm" placeholder={`Type "${s.businessName}" to confirm`} className={`${input} min-w-64`} autoComplete="off" />
              <button className="rounded bg-red-700 px-3 py-1.5 text-sm text-white">Delete everything</button>
            </form>
          </Card>
        </>
      )}
    </div>
  );
}
