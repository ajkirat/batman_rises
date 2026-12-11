"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";

const TABS: [string, string, (p: string) => boolean][] = [
  ["/dashboard", "Hisaab", (p) => p === "/dashboard"],
  ["/dashboard/entries", "Entries", (p) => p.startsWith("/dashboard/entries") || p.startsWith("/dashboard/add")],
  ["/dashboard/udhaar", "Udhaar", (p) => p.startsWith("/dashboard/udhaar")],
  ["/dashboard/more", "Aur", (p) => /^\/dashboard\/(more|reports|insights|settings|expenses|income|print)/.test(p)],
];

export function TabBar() {
  const p = usePathname();
  const onAdd = p.startsWith("/dashboard/add");
  return (
    <>
      {!onAdd && <Link href="/dashboard/add" className="fab no-print" aria-label="Add an entry or ask a question">✎ Likho</Link>}
      <nav className="tabs no-print fixed inset-x-0 bottom-0 z-30" aria-label="Main">
        <div className="mx-auto flex max-w-2xl gap-1 px-2">
          {TABS.map(([h, l, on]) => <Link key={h} href={h} className={on(p) ? "act" : ""} aria-current={on(p) ? "page" : undefined}>{l}</Link>)}
        </div>
      </nav>
    </>
  );
}
