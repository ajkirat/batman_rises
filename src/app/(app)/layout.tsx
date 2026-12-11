import Link from "next/link";
import { redirect } from "next/navigation";
import { endSession, requireSession } from "@/lib/session";

async function signOut() {
  "use server";
  await endSession();
  redirect("/login");
}

const LINKS: [string, string][] = [["/dashboard", "Overview"], ["/dashboard/expenses", "Expenses"], ["/dashboard/income", "Income"], ["/dashboard/insights", "Insights"], ["/dashboard/reports", "Reports"], ["/dashboard/settings", "Settings"]];

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const s = await requireSession();
  return (
    <div>
      <nav className="border-b bg-white">
        <div className="mx-auto flex max-w-5xl flex-wrap items-center gap-x-5 gap-y-2 px-4 py-3">
          <span className="font-bold text-teal-800">Namma Paisa</span>
          {LINKS.map(([h, l]) => <Link key={h} href={h} className="text-sm text-slate-700 hover:text-teal-800">{l}</Link>)}
          <span className="ml-auto text-sm text-slate-500">{s.businessName} · {s.name}</span>
          <form action={signOut}><button className="text-sm text-slate-600 underline">Sign out</button></form>
        </div>
      </nav>
      <main className="mx-auto max-w-5xl px-4 py-6">{children}</main>
    </div>
  );
}
