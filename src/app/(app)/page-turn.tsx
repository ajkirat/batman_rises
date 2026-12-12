"use client";
import { usePathname } from "next/navigation";

/** Every dashboard page lives under one route segment, so the framework keeps this mounted between them. Keying on the path makes each click a fresh element, and the page-turn plays again. */
export function PageTurn({ children }: { children: React.ReactNode }) {
  const path = usePathname();
  return <div key={path} className="turn-shadow"><div className="turn-page">{children}</div></div>;
}
